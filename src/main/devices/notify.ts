// Tells the paired devices that turned it on what is new for the developer
// (ADR 0137). It looks when something may have changed, and keeps what it told,
// so that each thing is told once, also after a restart.
import type { EventName, Events } from "@shared/api";
import { namesOf } from "@shared/names";
import { linkOf, type Notice, type PushState } from "@shared/notification";
import { onlyOwner, readKept, writeKept } from "../kept";
import { Lock } from "../loop";
import type { Thing } from "../things";
import type { Devices } from "./devices";
import { isKey, isSubscription, newKey, Push, type PushKey } from "./push";

export interface NotifierOptions {
  /** The file with the key and with what was told. */
  file: string;
  devices: () => Promise<Devices>;
  /** What waits for the developer in a repository. */
  waiting: (dir: string) => Promise<Thing[]>;
  /** Whether a client that is in front shows the repository. */
  watched: (dir: string) => boolean;
  /** Whether the page of a device is in front. */
  front: (device: string) => boolean;
  repositories: () => string[];
  /** Reaches the push services; no test uses the real one. */
  request?: typeof fetch;
  now?: () => number;
  /** When it tries again what did not get through, in ms. */
  tries?: number[];
}

interface Kept {
  key: PushKey;
  /** What was told of each repository, or was there when the first device turned it on. */
  told: Record<string, string[]>;
}

/** How often it looks without a word that something changed, in ms: a pull request opens on GitHub. */
const every = 60_000;
/** How long a brief thing has to wait before it is told, and a thing has to be gone before it can be new again, in ms. */
export const steady = 90_000;

const strings = (value: unknown): value is string[] => Array.isArray(value) && value.every((one) => typeof one === "string");

export class Notifier {
  private known: Promise<Kept> | null = null;
  private push: Push | null = null;
  private readonly writing = new Lock();
  /** Since when a brief thing waits, or a told one is gone, by the repository and its key. */
  private readonly since = new Map<string, number>();
  private readonly lookedAt = new Map<string, number>();
  /** The repositories that it reads now, and whether to read once more after it. */
  private readonly looking = new Map<string, boolean>();
  /** The device that a message to the First mate came from. */
  private readonly messages = new Map<number, string>();
  /** What it does now beside the events. */
  private readonly running = new Set<Promise<unknown>>();
  private readonly later = new Set<NodeJS.Timeout>();
  private readonly now: () => number;

  constructor(private readonly options: NotifierOptions) {
    this.now = options.now ?? Date.now;
  }

  /** kept reads the file once. With another key all subscriptions are worth nothing, so a broken file turns it off everywhere. */
  private kept(): Promise<Kept> {
    return (this.known ??= (async () => {
      const { key, told } = (await readKept<Partial<Record<keyof Kept, unknown>>>(this.options.file)) ?? {};
      const whole = !!told && typeof told === "object" ? Object.entries(told).filter((one): one is [string, string[]] => strings(one[1])) : [];
      const kept: Kept = isKey(key) ? { key, told: Object.fromEntries(whole) } : { key: newKey(), told: {} };
      this.push = new Push(kept.key, this.options.request, this.now);
      return kept;
    })());
  }

  private async save(): Promise<void> {
    const kept = await this.kept();
    await this.writing.run(() => writeKept(this.options.file, kept, onlyOwner));
  }

  /** state is how it is for the device whose browser has this subscription, "" for none. */
  async state(device: string, endpoint: string): Promise<PushState> {
    const { key } = await this.kept();
    const on = (await this.options.devices()).subscriptions(key.public).some((one) => one.device === device && one.to.endpoint === endpoint);
    return { key: key.public, on };
  }

  /** turnOn tells the device from now on. What waits already is not new. */
  async turnOn(device: string, to: unknown): Promise<void> {
    if (!isSubscription(to)) throw new Error("BeforeCode does not know the push service of this browser");
    const kept = await this.kept();
    const devices = await this.options.devices();
    if (!devices.subscriptions(kept.key.public).length) kept.told = {};
    await this.save(); // the key first: a subscription without it is lost
    const { endpoint, p256dh, auth } = to;
    await devices.subscribe(device, { endpoint, p256dh, auth, key: kept.key.public });
    for (const dir of this.options.repositories()) this.look(dir);
  }

  async turnOff(device: string): Promise<void> {
    await (await this.options.devices()).subscribe(device, null);
  }

  /** sent is called when a device sent the First mate a message. */
  sent(device: string, message: number): void {
    this.messages.set(message, device);
  }

  /** hear takes an event of the app. */
  hear<K extends EventName>(name: K, data: Events[K]): void {
    const { repository } = data;
    if (name === "sync") {
      if ((data as Events["sync"]).changed || this.now() - (this.lookedAt.get(repository) ?? -every) >= every) this.look(repository);
    } else if (name === "work") this.look(repository);
    else if (name === "firstmate") this.reply(data as Events["firstmate"]);
    else if (name === "repositories") this.beside(this.drop((data as Events["repositories"]).repositories));
  }

  /** stop ends what would be tried later, and waits for what is written. */
  async stop(): Promise<void> {
    for (const timer of this.later) clearTimeout(timer);
    this.later.clear();
    this.messages.clear();
    await this.writing.run(async () => {});
  }

  /** idle waits for what it does now, but not for what it tries again later. */
  async idle(): Promise<void> {
    while (this.running.size) await Promise.all(this.running);
  }

  private beside(work: Promise<unknown>): void {
    const settled = work.catch(() => {}).finally(() => this.running.delete(settled));
    this.running.add(settled);
  }

  private reply({ id, kind, repository }: Events["firstmate"]): void {
    if (kind === "queued" || kind === "started") return;
    this.look(repository); // it may have written to the plans
    const device = this.messages.get(id);
    this.messages.delete(id);
    if (device === undefined || kind !== "answered" || this.options.front(device)) return;
    this.beside(this.tell([device], repository, { kind: "Reply of the First mate", plan: "", card: true }));
  }

  /** drop forgets a repository that went out of the list: added again, what waits there is not new. */
  private async drop(dirs: string[]): Promise<void> {
    const kept = await this.kept();
    const gone = Object.keys(kept.told).filter((dir) => !dirs.includes(dir));
    if (!gone.length) return;
    for (const dir of gone) delete kept.told[dir];
    await this.save().catch(() => {});
  }

  private look(dir: string): void {
    if (this.looking.has(dir)) return void this.looking.set(dir, true);
    this.looking.set(dir, false);
    // After a failure the next look tries again.
    const ended = () => {
      const again = this.looking.get(dir);
      this.looking.delete(dir);
      if (again) this.look(dir);
    };
    this.beside(this.read(dir).then(ended, ended));
  }

  private async read(dir: string): Promise<void> {
    const kept = await this.kept();
    const devices = await this.options.devices();
    const subscribed = () => devices.subscriptions(kept.key.public).map((one) => one.device);
    if (!subscribed().length) return;
    this.lookedAt.set(dir, this.now());
    const things = await this.options.waiting(dir);
    if (!this.options.repositories().includes(dir) || !subscribed().length) return;

    const before = kept.told[dir];
    this.restart(dir, things);
    const seen = !before || this.options.watched(dir);
    // A brief one that nobody sees has to stay a while.
    const fresh = things.filter(({ key, brief }) => !before?.includes(key) && (!brief || seen || this.lasts(`new ${dir} ${key}`)));
    const keys = [...(before ?? []).filter((key) => !this.gone(dir, key, things)), ...fresh.map((one) => one.key)];
    if (before && keys.join("\n") === before.join("\n")) return;
    kept.told[dir] = keys;
    // Before it is told: an app that ends in between tells it never, and not twice.
    await this.save();
    if (seen) return;
    // Several Questions of one plan are one notification.
    for (const one of new Map(fresh.map((thing) => [`${thing.kind} ${thing.plan}`, thing])).values()) this.beside(this.tell(subscribed(), dir, one));
  }

  /** restart has the time of a brief thing that went begin anew. */
  private restart(dir: string, things: Thing[]): void {
    const start = `new ${dir} `;
    for (const name of this.since.keys()) if (name.startsWith(start) && !things.some(({ key }) => name === start + key)) this.since.delete(name);
  }

  /** gone says whether a told thing does not wait any more. A plan is between two phases for a moment, and after a start of the app. */
  private gone(dir: string, key: string, things: Thing[]): boolean {
    const name = `gone ${dir} ${key}`;
    if (!things.some((one) => one.key === key)) return this.lasts(name);
    this.since.delete(name);
    return false;
  }

  /** lasts says whether it is so for long enough. */
  private lasts(name: string): boolean {
    const since = this.since.get(name);
    if (since === undefined) this.since.set(name, this.now());
    if (since === undefined || this.now() - since < steady) return false;
    this.since.delete(name);
    return true;
  }

  /** tell has the kind, the name of the repository and the Short ID, and nothing else of a plan. */
  private async tell(devices: string[], dir: string, { kind, plan, card }: Pick<Thing, "kind" | "plan" | "card">): Promise<void> {
    const dirs = this.options.repositories();
    const repository = namesOf(dirs)[dirs.indexOf(dir)];
    if (!repository) return;
    const open = linkOf({ repository, plan: card ? "" : plan });
    const notice: Notice = { title: kind, body: [repository, plan].filter(Boolean).join(" · "), open, tag: [kind, repository, plan].join(" ") };
    await Promise.all(devices.map((device) => this.send(device, dir, notice, this.options.tries ?? [10_000, 60_000, 600_000])));
  }

  private async send(device: string, dir: string, notice: Notice, tries: number[]): Promise<void> {
    const { key } = await this.kept();
    const devices = await this.options.devices();
    // It may have been revoked, or the developer came back.
    const to = devices.subscriptions(key.public).find((one) => one.device === device)?.to;
    if (!to || this.options.watched(dir)) return;
    const sent = await this.push!.send(to, notice);
    if (sent === "gone") return devices.forget(to.endpoint).catch(() => {});
    if (sent !== "again" || !tries.length) return;
    const timer = setTimeout(() => {
      this.later.delete(timer);
      this.beside(this.send(device, dir, notice, tries.slice(1)));
    }, tries[0]);
    timer.unref();
    this.later.add(timer);
  }
}
