// The bridge of the page in the browser of a paired device: the calls and
// events of the window over HTTP (ADR 0130, 0132).
import { callNames, eventNames, type Answer, type Bridge, type CallName, type EventName } from "@shared/api";
import { isExternal } from "@shared/links";

/**
 * Link is where the connection is: "starting" before the app answered for the
 * first time, "pair" when it does not know this device, "open", or "lost".
 */
export type Link = "starting" | "pair" | "open" | "lost";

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
  /** How long a call may take. */
  call: 120_000,
};

const noConnection = "there is no connection to the app";
const unknown = "the connection was lost before the app answered; look whether it arrived before you do it again";
const notHere = "this is done in BeforeCode on the computer";

/** What only reads may be said to have failed. Of all else nobody knows whether it was done. */
const reads = new Set<CallName>(["Repositories", "Prepare", "Plans", "Plan", "PlanChecks", "Inbox", "Work", "CrewLog", "CrewReports", "Answering", "AnswerSoFar", "FirstmateLog", "FirstmateSoFar", "FirstmateDecisions", "RepositoryURL"]);
/** What the page shows. It is said again when the connection is back, so nothing is lost. */
const says = new Set<CallName>(["OpenRepository", "FollowRepository", "ShowPlan", "SetFocused"]);

/** The repository that was on the screen is kept here: each device has its own. */
const shownKey = "repository";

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
  private grace: ReturnType<typeof setTimeout> | undefined;
  private retry: ReturnType<typeof setTimeout> | undefined;

  readonly getState = (): Link => this.state;
  /** opened says whether there is something to show, also while the connection is lost. */
  readonly opened = (): boolean => this.been;

  readonly subscribe = (listener: () => void): (() => void) => {
    this.changed.add(listener);
    return () => void this.changed.delete(listener);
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
      if (this.state !== "pair" && this.source && Date.now() - this.heardAt > times.silent) this.connect();
    }, times.silent / 6);
    const turned = () => {
      if (document.visibilityState === "hidden") return void (this.hiddenAt ??= Date.now());
      const away = this.hiddenAt === null ? 0 : Date.now() - this.hiddenAt;
      this.hiddenAt = null;
      if (away >= times.away || this.state === "lost") this.now();
    };
    const online = () => this.state !== "open" && this.now();
    document.addEventListener("visibilitychange", turned);
    window.addEventListener("pageshow", turned);
    window.addEventListener("online", online);
    void this.ask();
    return () => {
      clearInterval(watch);
      document.removeEventListener("visibilitychange", turned);
      window.removeEventListener("pageshow", turned);
      window.removeEventListener("online", online);
      this.end();
    };
  }

  /** now connects at once, unless the device has to be paired first. */
  private now(): void {
    if (this.state !== "pair") this.connect();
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
    const answer = await this.post("/call/Repositories", []);
    if (answer?.status === 401) return this.unpaired();
    if (answer?.ok) return this.connect();
    this.lost();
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

  private connect(): void {
    clearTimeout(this.retry);
    this.source?.close();
    this.heardAt = Date.now();
    const source = new EventSource("/events");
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
    if (this.state === "lost" || this.state === "pair") return;
    this.grace ??= setTimeout(() => {
      this.grace = undefined;
      this.set("lost");
    }, times.grace);
  }

  /** pair pairs this device with the code of the app. It rejects with the reason. */
  readonly pair = async (code: string, name: string): Promise<void> => {
    const answer = await this.post("/pair", { code, name });
    if (!answer) throw new Error(noConnection);
    if (!answer.ok) throw new Error(answer.error);
    this.set("starting");
    await this.ask();
  };

  /** post is the answer of the app, or null when none came. */
  private async post(path: string, body: unknown): Promise<(Answer<unknown> & { status: number }) | null> {
    try {
      const response = await fetch(path, { method: "POST", body: JSON.stringify(body), signal: AbortSignal.timeout(times.call) });
      // An answer that is none of the app is one of Tailscale, which did not reach it.
      const answer = (await response.json()) as Answer<unknown>;
      return typeof answer?.ok === "boolean" ? { ...answer, status: response.status } : null;
    } catch {
      return null;
    }
  }

  private async call(name: CallName, args: unknown[]): Promise<Answer<unknown>> {
    const answer = await this.post(`/call/${name}`, args);
    if (answer?.status === 401) this.unpaired();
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
