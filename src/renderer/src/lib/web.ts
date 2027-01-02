// The bridge of the page in the browser of a paired device: the calls and
// events of the window over HTTP (ADR 0130, 0132).
import { callNames, eventNames, type Answer, type Bridge, type CallName, type EventName } from "@shared/api";
import { isExternal } from "@shared/links";
import { targetOf, type PushState, type Subscription, type Target } from "@shared/notification";

/**
 * Link is where the connection is: "starting" before the app answered for the
 * first time, "pair" when it does not know this device, "open", "lost", or "old"
 * when the app was updated and does not answer this page any more.
 */
export type Link = "starting" | "pair" | "open" | "lost" | "old";

/** The times of the connection, in ms. */
export const times = {
  /** How long a gap is not worth a word: most end at once. */
  grace: 3_000,
  /** After a refusal it tries again. A connection that was lost the browser opens again by itself. */
  again: 2_000,
  /** The app says every 25 s that it is there. Without a word for so long the connection is dead, also when the browser does not know. */
  silent: 60_000,
  /** A page that was away for so long may have missed something: a phone stops it. */
  away: 10_000,
  /** How long the first answer may take before it asks again: without Tailscale on the phone nothing refuses it. */
  first: 10_000,
  /** How often a page in front says so. The app takes its word for 50 s, because a phone may stop a page before it says anything. */
  front: 20_000,
  /** How long a call may take. */
  call: 120_000,
};

export const noConnection = "there is no connection to the app";
const unknown = "the connection was lost before the app answered; look whether it arrived before you do it again";
const tooOld = "BeforeCode was updated, and did not do this; load the page again";
const notHere = "this is done in BeforeCode on the computer";

/** What only reads may be said to have failed. Of all else nobody knows whether it was done. */
const reads = new Set<CallName>(["Repositories", "Prepare", "Plans", "Plan", "PlanChecks", "Inbox", "Work", "CrewLog", "CrewReports", "Answering", "AnswerSoFar", "FirstmateLog", "FirstmateSoFar", "FirstmateDecisions", "RepositoryURL"]);
/** What the page shows. It is said again when the connection is back, so nothing is lost. */
const says = new Set<CallName>(["OpenRepository", "FollowRepository", "ShowPlan", "SetFocused"]);

/** The repository that was on the screen is kept here: each device has its own. */
const shownKey = "repository";
/** The page that was loaded again for being old is kept here, for this tab. */
const reloadedKey = "reloaded";

/** said is what the app wrote into the head of the page, "" for nothing. */
const said = (name: string) => document.querySelector<HTMLMetaElement>(`meta[name="${name}"]`)?.content ?? "";

export class Web {
  private state: Link = "starting";
  private readonly changed = new Set<() => void>();
  private readonly listeners = new Map<EventName, Set<(data: never) => void>>();
  private readonly backs = new Set<() => void>();
  private source: EventSource | null = null;
  /** Whether the app was there since this device is paired. */
  private been = false;
  private heardAt = 0;
  private hiddenAt: number | null = null;
  /** Whether the page said that it is in front. */
  private front = false;
  /** What a notification that was touched is about, until it is open. */
  private target: Target | null = null;
  private grace: ReturnType<typeof setTimeout> | undefined;
  private retry: ReturnType<typeof setTimeout> | undefined;

  /** What the computer of the app is called in the tailnet. */
  readonly computer = said("apple-mobile-web-app-title");
  /** Which page this is. The app answers only its own. */
  private readonly page = said("beforecode-page");
  /** unsaved says whether something that was typed is kept out of sight. */
  unsaved: () => boolean = () => false;

  constructor(private readonly reload: () => void = () => location.reload()) {}

  readonly getState = (): Link => this.state;
  /** opened says whether there is something to show, also while the connection is lost. */
  readonly opened = (): boolean => this.been;

  readonly subscribe = (listener: () => void): (() => void) => {
    this.changed.add(listener);
    return () => void this.changed.delete(listener);
  };

  readonly wanted = (): Target | null => this.target;

  /** want has the page open what a notification is about, as soon as it can, or with null nothing any more. */
  readonly want = (target: Target | null): void => {
    if (target === this.target) return;
    this.target = target;
    for (const listener of this.changed) listener();
  };

  /** onBack calls listener when the connection was interrupted and is there again. */
  readonly onBack = (listener: () => void): (() => void) => {
    this.backs.add(listener);
    return () => void this.backs.delete(listener);
  };

  private set(state: Link): void {
    if (state === this.state) return;
    this.state = state;
    for (const listener of this.changed) listener();
  }

  /** start connects, and again whenever that is lost. The result ends it. */
  start(): () => void {
    const watch = setInterval(() => {
      if (this.source && Date.now() - this.heardAt > times.silent) this.connect();
    }, times.silent / 6);
    const turned = () => {
      if (document.visibilityState === "hidden") return void (this.hiddenAt ??= Date.now());
      const away = this.hiddenAt === null ? 0 : Date.now() - this.hiddenAt;
      this.hiddenAt = null;
      if (away >= times.away || this.state === "lost") this.now();
    };
    const front = setInterval(() => {
      if (this.front && document.visibilityState !== "hidden") void this.call("SetFocused", [true]);
    }, times.front);
    // The service worker says which notification was touched while the page was open.
    const worker = navigator.serviceWorker as ServiceWorkerContainer | undefined;
    const touched = ({ data }: MessageEvent<{ open?: unknown } | null>) => typeof data?.open === "string" && this.want(targetOf(data.open));
    worker?.addEventListener("message", touched);
    worker?.startMessages();
    const online = () => this.state !== "open" && this.now();
    document.addEventListener("visibilitychange", turned);
    window.addEventListener("pageshow", turned);
    window.addEventListener("online", online);
    void this.ask();
    return () => {
      clearInterval(watch);
      clearInterval(front);
      worker?.removeEventListener("message", touched);
      document.removeEventListener("visibilitychange", turned);
      window.removeEventListener("pageshow", turned);
      window.removeEventListener("online", online);
      this.end();
    };
  }

  /** now connects at once, unless the device has to be paired first, or the page is old. */
  private now(): void {
    if (this.state !== "pair" && this.state !== "old") this.connect();
  }

  private end(): void {
    clearTimeout(this.grace);
    clearTimeout(this.retry);
    this.grace = this.retry = undefined;
    this.source?.close();
    this.source = null;
  }

  /** ask finds out whether the app knows this device: a stream that is refused does not say why. */
  private async ask(): Promise<void> {
    this.lost(); // after the grace, when no answer comes
    const answer = await this.post("/call/Repositories", [], times.first);
    if (answer?.status === 401) return this.unpaired();
    if (answer?.status === 412) return this.old();
    if (answer?.ok) return this.connect();
    this.later();
  }

  private later(): void {
    clearTimeout(this.retry);
    this.retry = setTimeout(() => void this.ask(), times.again);
  }

  private unpaired(): void {
    this.end();
    this.been = false;
    this.set("pair");
  }

  private old(): void {
    this.end();
    this.set("old");
  }

  /** loaded says whether this page was loaded again already and is still old, such as one that the phone kept. */
  readonly loaded = (): boolean => sessionStorage.getItem(reloadedKey) === this.page;

  readonly loadAgain = (): void => {
    sessionStorage.setItem(reloadedKey, this.page);
    this.reload();
  };

  private connect(): void {
    clearTimeout(this.retry);
    this.source?.close();
    this.heardAt = Date.now();
    const source = new EventSource(this.page ? `/events?page=${this.page}` : "/events");
    this.source = source;
    source.onopen = () => this.opens();
    source.onerror = () => {
      if (source !== this.source) return;
      this.lost();
      // Else the browser tries again by itself.
      if (source.readyState === EventSource.CLOSED) this.later();
    };
    source.addEventListener("beat", () => (this.heardAt = Date.now()));
    for (const name of eventNames) {
      source.addEventListener(name, (event) => {
        this.heardAt = Date.now();
        const data = JSON.parse((event as MessageEvent<string>).data) as never;
        for (const listener of this.listeners.get(name) ?? []) listener(data);
      });
    }
  }

  private opens(): void {
    clearTimeout(this.grace);
    this.grace = undefined;
    this.heardAt = Date.now();
    const back = this.been;
    this.been = true;
    this.set("open");
    if (back) for (const listener of this.backs) listener();
  }

  private lost(): void {
    if (this.state === "lost" || this.state === "pair" || this.state === "old") return;
    this.grace ??= setTimeout(() => {
      this.grace = undefined;
      this.set("lost");
    }, times.grace);
  }

  /** pair pairs this device with the code of the app. It rejects with the reason. */
  readonly pair = async (code: string, name: string): Promise<void> => {
    const answer = await this.post("/pair", { code, name });
    if (!answer) throw new Error(noConnection);
    if (answer.status === 412) return this.old();
    if (!answer.ok) throw new Error(answer.error);
    this.set("starting");
    await this.ask();
  };

  /** notifications are those of this device. Each says how it is now, and rejects with the reason. */
  readonly notifications = {
    state: (endpoint: string) => this.push("state", { endpoint }),
    on: (to: Subscription) => this.push("on", to),
    off: () => this.push("off", null),
  };

  private async push(what: string, body: unknown): Promise<PushState> {
    const answer = await this.post(`/push/${what}`, body);
    if (answer?.status === 401) this.unpaired();
    if (answer?.status === 412) this.old();
    if (!answer?.ok) throw new Error(answer?.error ?? noConnection);
    return answer.value as PushState;
  }

  /** post is the answer of the app, or null when none came. */
  private async post(path: string, body: unknown, limit = times.call, keepalive = false): Promise<(Answer<unknown> & { status: number }) | null> {
    try {
      const response = await fetch(path, { method: "POST", headers: this.page ? { "BeforeCode-Page": this.page } : {}, body: JSON.stringify(body), keepalive, signal: AbortSignal.timeout(limit) });
      // An answer that is none of the app is one of Tailscale, which did not reach it.
      const answer = (await response.json()) as Answer<unknown>;
      return typeof answer?.ok === "boolean" ? { ...answer, status: response.status } : null;
    } catch {
      return null;
    }
  }

  private async call(name: CallName, args: unknown[]): Promise<Answer<unknown>> {
    if (name === "SetFocused") this.front = args[0] === true;
    // That it is not in front any more is the last word of a page before the phone stops it.
    const answer = await this.post(`/call/${name}`, args, times.call, name === "SetFocused" && !this.front);
    if (answer?.status === 401) this.unpaired();
    if (answer?.status === 412) {
      this.old();
      if (!says.has(name)) return { ok: false, error: tooOld };
    }
    if (says.has(name) && !answer?.ok) return { ok: true, value: undefined };
    return answer ?? { ok: false, error: reads.has(name) ? noConnection : unknown };
  }

  /** The calls that the browser does itself, or that a device may not make. */
  private readonly own: Partial<Record<CallName, (...args: never[]) => unknown>> = {
    LastRepository: async () => {
      const answer = await this.call("Repositories", []);
      if (!answer.ok) throw new Error(answer.error);
      const dirs = answer.value as string[];
      const shown = localStorage.getItem(shownKey) ?? "";
      return dirs.includes(shown) ? shown : (dirs[0] ?? "");
    },
    RememberRepository: (dir: string) => {
      localStorage.setItem(shownKey, dir);
      return [];
    },
    OpenURL: (url: string) => {
      if (!isExternal(url)) return;
      const opened = window.open(url, "_blank");
      if (!opened) throw new Error(`the browser did not open ${url}`);
      opened.opener = null;
    },
    CopyText: (text: string) => navigator.clipboard.writeText(text),
    ...Object.fromEntries((["ChooseRepository", "CloseRepository", "Quit", "PhoneAccess", "TurnOnPhone", "TurnOffPhone", "NewDeviceCode", "RevokeDevice"] as const).map((name) => [name, () => Promise.reject(new Error(notHere))])),
  };

  /** bridge takes the place of what the preload script gives the window. */
  readonly bridge = {
    calls: Object.fromEntries(
      callNames.map((name) => {
        const own = this.own[name] as ((...args: unknown[]) => unknown) | undefined;
        if (!own) return [name, (...args: unknown[]) => this.call(name, args)];
        return [
          name,
          async (...args: unknown[]): Promise<Answer<unknown>> => {
            try {
              return { ok: true, value: await own(...args) };
            } catch (e) {
              return { ok: false, error: e instanceof Error ? e.message : String(e) };
            }
          },
        ];
      }),
    ),
    on: (name: EventName, listener: (data: never) => void) => {
      const all = this.listeners.get(name) ?? new Set();
      this.listeners.set(name, all);
      all.add(listener);
      return () => void all.delete(listener);
    },
  } as unknown as Bridge;
}
