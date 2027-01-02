// The devices that the developer paired, and the code that pairs one (ADR 0130).
import { createHash, randomBytes, randomInt, randomUUID, timingSafeEqual } from "node:crypto";
import { readKept, writeKept } from "../kept";
import { Lock } from "../loop";

/** Device is what the developer sees of a paired device. */
export interface Device {
  id: string;
  name: string;
  /** The Tailscale login that paired it. Another one cannot use its secret. */
  login: string;
  /** When it was paired and last seen, in ms. */
  pairedAt: number;
  seenAt: number;
}

/** What the file has: a hash of the secret, never the secret. */
interface Kept extends Device {
  hash: string;
}

interface Code {
  hash: string;
  until: number;
  /** The wrong tries that are left. */
  tries: number;
}

/** How long a code works, in ms, and how many wrong tries end it. */
export const codeTime = 5 * 60_000;
const codeTries = 5;
/** How often the file is written only because a device was seen. */
const seenEvery = 60_000;

/** Letters and digits that nobody mixes up; 8 of them are 40 bits. */
const letters = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

const hashOf = (text: string) => createHash("sha256").update(text).digest("hex");
const same = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

const isKept = (value: unknown): value is Kept => {
  const one = value as Kept | null;
  return !!one && [one.id, one.name, one.login].every((v) => typeof v === "string") && /^[0-9a-f]{64}$/.test(one.hash) && Number.isFinite(one.pairedAt) && Number.isFinite(one.seenAt);
};

const shown = ({ id, name, login, pairedAt, seenAt }: Kept): Device => ({ id, name, login, pairedAt, seenAt });

export class Devices {
  private devices: Kept[] = [];
  private code: Code | null = null;
  private readonly writing = new Lock();
  private writtenAt = 0;

  private constructor(private readonly file: string, private readonly now: () => number) {}

  /** read reads the paired devices. A file that cannot be read has none: they pair again. */
  static async read(file: string, now: () => number = Date.now): Promise<Devices> {
    const devices = new Devices(file, now);
    const kept = await readKept<unknown>(file);
    if (Array.isArray(kept)) devices.devices = kept.filter(isKept);
    return devices;
  }

  list(): Device[] {
    return this.devices.map(shown);
  }

  has(id: string): boolean {
    return this.devices.some((device) => device.id === id);
  }

  /** newCode is a code for one device. The one before it ends. */
  newCode(): { code: string; until: number } {
    const code = Array.from({ length: 8 }, () => letters[randomInt(letters.length)]).join("");
    const until = this.now() + codeTime;
    this.code = { hash: hashOf(code), until, tries: codeTries };
    return { code, until };
  }

  /** pair is the secret of a new device, or null when the code is not the one that is open. */
  async pair(typed: string, name: string, login: string): Promise<string | null> {
    const { code } = this;
    if (!code) return null;
    if (this.now() >= code.until) return (this.code = null);
    if (!same(hashOf(typed.toUpperCase().replace(/[\s-]/g, "")), code.hash)) {
      if (--code.tries <= 0) this.code = null;
      return null;
    }
    this.code = null; // before anything waits, so that it works once
    const secret = randomBytes(32).toString("base64url");
    const now = this.now();
    const plain = name.replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, 60);
    const device: Kept = { id: randomUUID(), name: plain || "Device", login, hash: hashOf(secret), pairedAt: now, seenAt: now };
    this.devices = [...this.devices, device];
    await this.write();
    return secret;
  }

  /** known is the device with this secret, when the login is the one that paired it. */
  known(secret: string, login: string): Device | null {
    const hash = hashOf(secret);
    const device = this.devices.find((one) => same(one.hash, hash) && one.login === login);
    if (!device) return null;
    device.seenAt = this.now();
    // Without the file it is only said to be seen earlier.
    if (device.seenAt >= this.writtenAt + seenEvery) void this.write().catch(() => {});
    return shown(device);
  }

  /** revoke takes a device away: at once here, and for the next start when it returns. */
  async revoke(id: string): Promise<void> {
    this.devices = this.devices.filter((device) => device.id !== id);
    await this.write();
  }

  /** idle waits for the writes that run. */
  idle(): Promise<void> {
    return this.writing.run(async () => {});
  }

  private write(): Promise<void> {
    this.writtenAt = this.now();
    return this.writing.run(() => writeKept(this.file, this.devices));
  }
}
