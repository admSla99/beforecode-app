// Web Push (RFC 8030): a notification encrypted for one browser (RFC 8291), and
// signed with the key of the app (RFC 8292). Only node:crypto (ADR 0137).
import { createCipheriv, createECDH, createPrivateKey, generateKeyPairSync, hkdfSync, randomBytes, sign, type JsonWebKey } from "node:crypto";
import type { Notice, Subscription } from "@shared/notification";

/**
 * The push services of Chrome, Safari and Firefox. The address comes from the
 * device and the app sends requests to it, so it may be nothing else, above all
 * nothing in the local network. Chrome has the second one in its Beta.
 */
const services = [/^fcm\.googleapis\.com$/, /^jmt17\.google\.com$/, /^([a-z0-9-]+\.)+push\.apple\.com$/, /^([a-z0-9-]+\.)+push\.services\.mozilla\.com$/];

/** How long a service keeps a notification for a phone that is off, in s. */
const keptFor = 24 * 60 * 60;
/** How long a signature holds, in s, and for how long it is used: Apple wants no new one within an hour. */
const signedFor = 12 * 60 * 60;
const usedFor = 6 * 60 * 60;

/** The key of the app, which a subscription is bound to. */
export interface PushKey {
  public: string;
  private: JsonWebKey;
}

export function newKey(): PushKey {
  const { privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const jwk = privateKey.export({ format: "jwk" });
  const point = Buffer.concat([Buffer.from([4]), Buffer.from(jwk.x!, "base64url"), Buffer.from(jwk.y!, "base64url")]);
  return { public: point.toString("base64url"), private: jwk };
}

export function isKey(value: unknown): value is PushKey {
  const key = value as PushKey | null;
  try {
    return typeof key?.public === "string" && createPrivateKey({ key: key.private, format: "jwk" }).asymmetricKeyType === "ec";
  } catch {
    return false;
  }
}

/** isSubscription says whether a device may be told there: the address is that of a push service, and the keys are keys. */
export function isSubscription(value: unknown): value is Subscription {
  const { endpoint, p256dh, auth } = (value ?? {}) as Partial<Record<keyof Subscription, unknown>>;
  if (typeof endpoint !== "string" || typeof p256dh !== "string" || typeof auth !== "string") return false;
  if (endpoint.length > 2048 || !URL.canParse(endpoint) || p256dh.length > 100 || Buffer.from(auth, "base64url").length !== 16) return false;
  const url = new URL(endpoint);
  if (url.protocol !== "https:" || url.port || url.username || url.password || !services.some((host) => host.test(url.hostname))) return false;
  try {
    const own = createECDH("prime256v1");
    own.generateKeys();
    own.computeSecret(Buffer.from(p256dh, "base64url")); // fails for what is no point of the curve
    return true;
  } catch {
    return false;
  }
}

/** encrypt is the body for the browser of the subscription. Only a test gives own and salt, which are new each time. */
export function encrypt(text: string, { p256dh, auth }: Subscription, own?: string, salt = randomBytes(16)): Buffer {
  const sender = createECDH("prime256v1");
  if (own) sender.setPrivateKey(own, "base64url");
  else sender.generateKeys();
  const [from, to] = [sender.getPublicKey(), Buffer.from(p256dh, "base64url")];
  const derive = (secret: Buffer, with_: Buffer, info: Buffer, length: number) => Buffer.from(hkdfSync("sha256", secret, with_, info, length));
  const secret = derive(sender.computeSecret(to), Buffer.from(auth, "base64url"), Buffer.concat([Buffer.from("WebPush: info\0"), to, from]), 32);
  const cipher = createCipheriv("aes-128-gcm", derive(secret, salt, Buffer.from("Content-Encoding: aes128gcm\0"), 16), derive(secret, salt, Buffer.from("Content-Encoding: nonce\0"), 12));
  const size = Buffer.alloc(4);
  size.writeUInt32BE(4096);
  // The 2 ends the last record, which is the only one.
  return Buffer.concat([salt, size, Buffer.from([from.length]), from, cipher.update(text, "utf8"), cipher.update(Buffer.from([2])), cipher.final(), cipher.getAuthTag()]);
}

/** What became of a notification: "gone" says that the service does not know the subscription any more, "again" that a later try may work. */
export type Sent = "sent" | "gone" | "again" | "refused";

export class Push {
  private readonly signed = new Map<string, { at: number; token: string }>();

  constructor(
    readonly key: PushKey,
    private readonly request: typeof fetch = fetch,
    private readonly now: () => number = Date.now,
  ) {}

  /** send hands a notification to the push service. It never throws, and no error has the address, which is a secret. */
  async send(to: Subscription, notice: Notice): Promise<Sent> {
    if (!isSubscription(to)) return "gone";
    const { status } = await this.request(to.endpoint, {
      method: "POST",
      headers: {
        Authorization: `vapid t=${this.sign(new URL(to.endpoint).origin)}, k=${this.key.public}`,
        "Content-Encoding": "aes128gcm",
        "Content-Type": "application/octet-stream",
        TTL: String(keptFor),
        Urgency: "high",
      },
      body: new Uint8Array(encrypt(JSON.stringify(notice), to)),
      redirect: "manual", // it would lead away from the services above
      signal: AbortSignal.timeout(30_000),
    }).then(
      async (response) => (await response.body?.cancel().catch(() => {}), response),
      () => ({ status: 0 }),
    );
    if (status >= 200 && status < 300) return "sent";
    if (status === 404 || status === 410) return "gone";
    if (status === 0 || status === 429 || status >= 500) return "again";
    console.error(`the push service refused a notification with the status ${status}`);
    return "refused";
  }

  /** sign says to the service that the app sends it. It names the project, and nobody's address. */
  private sign(audience: string): string {
    const at = Math.floor(this.now() / 1000);
    const known = this.signed.get(audience);
    if (known && at >= known.at && at - known.at < usedFor) return known.token;
    const part = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
    const text = `${part({ typ: "JWT", alg: "ES256" })}.${part({ aud: audience, exp: at + signedFor, sub: "https://github.com/admSla99/beforecode-app" })}`;
    const key = createPrivateKey({ key: this.key.private, format: "jwk" });
    const token = `${text}.${sign("sha256", Buffer.from(text), { key, dsaEncoding: "ieee-p1363" }).toString("base64url")}`;
    this.signed.set(audience, { at, token });
    return token;
  }
}
