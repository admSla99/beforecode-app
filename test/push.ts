import { createDecipheriv, createECDH, hkdfSync, randomBytes } from "node:crypto";
import type { Notice, Subscription } from "../src/shared/notification";

// A browser that subscribed, and the push service in front of it. Nothing leaves the computer.

/** pushed is a browser with its own keys; read decrypts what came for it, as RFC 8291 says. */
export function pushed(endpoint: string) {
  const own = createECDH("prime256v1");
  own.generateKeys();
  const auth = randomBytes(16);
  const to: Subscription = { endpoint, p256dh: own.getPublicKey("base64url"), auth: auth.toString("base64url") };
  const read = (body: Uint8Array): string => {
    const all = Buffer.from(body);
    const [salt, from, sealed] = [all.subarray(0, 16), all.subarray(21, 86), all.subarray(86)];
    const derive = (secret: Uint8Array, salted: Uint8Array, info: Buffer, length: number) => Buffer.from(hkdfSync("sha256", secret, salted, info, length));
    const secret = derive(own.computeSecret(from), auth, Buffer.concat([Buffer.from("WebPush: info\0"), own.getPublicKey(), from]), 32);
    const cipher = createDecipheriv("aes-128-gcm", derive(secret, salt, Buffer.from("Content-Encoding: aes128gcm\0"), 16), derive(secret, salt, Buffer.from("Content-Encoding: nonce\0"), 12));
    cipher.setAuthTag(sealed.subarray(-16));
    return Buffer.concat([cipher.update(sealed.subarray(0, -16)), cipher.final()]).subarray(0, -1).toString();
  };
  return { to, read };
}

/** PushService takes the place of fetch. status is what it answers, 0 for nothing. */
export class PushService {
  status = 201;
  readonly asked: { url: string; init: RequestInit & { headers: Record<string, string>; body: Uint8Array<ArrayBuffer> } }[] = [];
  readonly request = (async (url: string, init: never) => {
    this.asked.push({ url, init });
    if (!this.status) throw new TypeError(`fetch failed: ${url}`);
    return new Response(null, { status: this.status });
  }) as unknown as typeof fetch;

  /** told is what came for this browser. */
  told({ to, read }: ReturnType<typeof pushed>): Notice[] {
    return this.asked.filter(({ url }) => url === to.endpoint).map(({ init }) => JSON.parse(read(init.body)) as Notice);
  }
}
