import type { Crew } from "@shared/types";
import type { CrewSide } from "./crewside";
import type { Emit } from "./emit";

/** The states of a crewmate whose report is for the First mate now: it waits, or its Task was given back. */
const waits = new Set(["stuck", "paused", "blocked"]);

/** The reports that wait for the developer: the First mate can do nothing about its cost limit and a spending cap. */
const forDeveloper = new Set(["limit", "spend"]);

/** atWork says whether a report can come: a crewmate works, is stuck or is Queued and starts by itself, or the runner is at the steps after the last Task of a plan. */
function atWork({ crewmates, finished, questions, queued, limit }: Crew): boolean {
  if (!finished) return false;
  if (limit?.auto_resume || queued && [...queued.crewmates, ...queued.questions].some((c) => c.wait?.reason === "room")) return true;
  if (questions?.some((q) => q.state === "working")) return true;
  if (crewmates.some((c) => c.state === "working" || c.state === "stuck")) return true;
  // One that waits for a resume rests, also at a step after its last Task.
  const open = (plan: string) => !finished.some((f) => f.short_id === plan) && !limit?.waiting.some((id) => id.startsWith(`${plan}/`));
  return crewmates.some((c) => open(c.short_id) && c.report && crewmates.every((o) => o.short_id !== c.short_id || o.state === "completed"));
}

export interface CrewReaderOptions {
  /** Whether a client with the focus shows dir. */
  watched: (dir: string) => boolean;
  /** The reports of stuck crewmates that the First mate did not help: they wait for the developer. */
  left?: (dir: string) => Promise<string[]>;
  /** Wakes the First mate. */
  wake: (dir: string) => void;
  /** How long, in ms, it rests without the focus while nobody is at work. */
  idle: number;
  now: () => number;
}

/** What is known of the crewmates of an open repository. */
interface Known {
  /** What the window was told last. */
  last: string;
  running: boolean;
  /** When it opened, which wakes the First mate for all that was there. */
  opened: number;
  /** The reports and finished plans that it woke for. */
  told: Set<string>;
  /** Whether a report can come, and when it asked last. */
  busy: boolean;
  askedAt: number;
}

/**
 * CrewReader looks at the crewmates of the open repositories and sends the crew
 * event when they changed (#322). It is apart from WorkReader, because the
 * last activity of a crewmate changes all the time. When a crewmate got stuck
 * or needs a decision, or the runner finished a plan, it wakes the First mate
 * (#325), once for each report and plan, also when that turn fails, and so for
 * a question that was answered or got stuck (#326).
 */
export class CrewReader {
  private readonly known = new Map<string, Known>();

  constructor(
    private readonly crew: Pick<CrewSide, "status">,
    private readonly emit: Emit,
    private readonly options: CrewReaderOptions,
  ) {}

  /** open is called when dir opens. */
  open(dir: string): void {
    this.known.set(dir, { last: "", running: false, opened: this.options.now(), told: new Set(), busy: false, askedAt: 0 });
  }

  close(dir: string): void {
    this.known.delete(dir);
  }

  /** tell sends the event also without a change: a client that shows dir now knows nothing of it. */
  async tell(dir: string): Promise<void> {
    const known = this.known.get(dir);
    if (known) known.last = "";
    await this.look(dir);
  }

  /** again looks at once: a turn of the First mate ended. */
  async again(dir: string): Promise<void> {
    await this.look(dir);
  }

  /**
   * check reads this clone alone. A failure is not reported: the window keeps
   * what it shows, and the next check tries again.
   */
  async check(dir: string): Promise<void> {
    if (this.options.watched(dir)) await this.look(dir);
  }

  /** checkAway is check without the focus, less often while nobody is at work. */
  async checkAway(dir: string): Promise<void> {
    const known = this.known.get(dir);
    if (!known || this.options.watched(dir) || !known.busy && this.options.now() - known.askedAt < this.options.idle) return;
    await this.look(dir);
  }

  private async look(dir: string): Promise<void> {
    const known = this.known.get(dir);
    if (!known || known.running) return;
    known.running = true;
    known.askedAt = this.options.now();
    try {
      const crew = await this.crew.status(dir);
      const left = (await this.options.left?.(dir).catch(() => [])) ?? [];
      const all = `${JSON.stringify(crew)}${left.join()}`;
      if (this.known.get(dir) !== known || all === known.last) return;
      for (const c of crew.crewmates) if (c.state === "stuck" && c.report && left.includes(c.report.id)) c.unhelped = true;
      known.last = all;
      known.busy = atWork(crew);
      this.emit("crew", { repository: dir, crewmates: crew.crewmates, questions: crew.questions, queued: crew.queued, limit: crew.limit });
      if (this.news(crew, known)) this.options.wake(dir);
    } catch {
      // tried again
    } finally {
      known.running = false;
    }
  }

  /** news says whether something came since dir opened that the First mate was not woken for. */
  private news({ crewmates, finished, questions }: Crew, { opened, told }: Known): boolean {
    // The session of a working one goes on for a moment after its report, and
    // no wake is told of it before that ended. So what counts is when the
    // crewmate came to rest, its last activity, not when it reported.
    const reports = crewmates.flatMap((c) => (waits.has(c.state) && c.report && c.report.kind !== "done" && !forDeveloper.has(c.report.kind) ? [{ key: c.report.id, at: c.last_activity }] : []));
    const answers = (questions ?? []).flatMap((q) => ((q.state === "answered" || q.state === "stuck") && q.report ? [{ key: q.report.id, at: q.last_activity }] : []));
    const plans = (finished ?? []).map((f) => ({ key: f.short_id, at: f.at }));
    // What was kept of the old BeforeCode has its times in whole seconds.
    const fresh = [...reports, ...answers, ...plans].filter((x) => (x.at === null || Date.parse(x.at) + 999 >= opened) && !told.has(x.key));
    for (const x of fresh) told.add(x.key);
    return fresh.length > 0;
  }
}
