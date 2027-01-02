import type { FirstmateEvent, SoFar } from "@shared/types";
import type { Emit } from "../emit";

const closing = "the app is closing; the First mate takes no more messages";

/** How many messages of a repository soFar has: as many as a client keeps. */
const kept = 20;

interface Job {
  id: number;
  at: string;
  dir: string;
  message: string;
  wake: boolean;
}

export const firstLine = (text: string) => text.trim().split("\n", 1)[0];

/**
 * RunTurn answers a message of the developer, or with null what is new, and
 * returns the reply, or null when nothing started a turn.
 */
export type RunTurn = (dir: string, message: string | null, signal: AbortSignal) => Promise<string | null>;

/** Line is the turns of the First mate of one clone. */
interface Line {
  queue: Job[];
  /** The turn that runs; turn names it, "" for a wake that shows nothing yet. */
  running: { stop: AbortController; done: Promise<void>; turn: string } | null;
  draining: boolean;
}

/**
 * Firstmate has a queue of turns for each clone: the First mate goes on with
 * one session there, so its messages and wakes run one at a time, in the order
 * they came. Those of two clones run beside each other (ADR 0127). A clone is
 * named by what its worktrees share; the events name the folder that was open.
 */
export class Firstmate {
  private readonly lines = new Map<string, Line>();
  /** The IDs count over all clones. */
  private lastID = 0;
  private closed = false;
  /** Numbers the events of all clones. */
  private seq = 0;
  /** The last event of each message and wake that a client shows, by the folder. */
  private readonly told = new Map<string, FirstmateEvent[]>();

  /**
   * wakeAfter is how long, in ms, a wake runs before the window shows the
   * working mark for it: most wakes end at once, because nothing is new, and a
   * mark that flashed after every sync would say the First mate is busy when
   * it is not.
   */
  constructor(
    private readonly emit: Emit,
    private readonly wakeAfter: number,
    private readonly turn: RunTurn,
  ) {}

  /**
   * send queues a message of the developer for the First mate of dir and
   * returns its ID at once; the window follows it through events.
   */
  send(dir: string, message: string, clone = dir): number {
    if (!message.trim()) throw new Error("give the First mate a message");
    return this.enqueue(clone, dir, message, false);
  }

  /**
   * wake queues a wake unless one is already waiting for its turn
   * in the queue: that one will see whatever changed.
   */
  wake(dir: string, clone = dir): void {
    if (this.closed || this.lines.get(clone)?.queue.some((job) => job.wake && job.dir === dir)) return;
    this.enqueue(clone, dir, "", true);
  }

  private enqueue(clone: string, dir: string, message: string, wake: boolean): number {
    if (this.closed) throw new Error(closing);
    const job = { id: ++this.lastID, at: new Date().toISOString(), dir, message, wake };
    const line = this.lines.get(clone) ?? { queue: [], running: null, draining: false };
    this.lines.set(clone, line);
    line.queue.push(job);
    // The developer's message shows at once; a wake shows nothing until it
    // has something to say.
    if (!wake) this.report(job, { kind: "queued" });
    if (!line.draining) void this.drain(line);
    return job.id;
  }

  private report(job: Job, event: Partial<FirstmateEvent> & Pick<FirstmateEvent, "kind">): void {
    const told: FirstmateEvent = { seq: ++this.seq, id: job.id, at: job.at, repository: job.dir, wake: job.wake, message: job.message, reply: "", error: "", ...event };
    const before = this.told.get(job.dir) ?? [];
    const at = before.findIndex(({ id }) => id === job.id);
    const now = at < 0 ? [...before, told] : before.with(at, told);
    this.told.set(job.dir, now.filter(({ kind }) => kind !== "idle").slice(-kept));
    this.emit("firstmate", told);
  }

  /** soFar is for a client that did not hear the events of dir. */
  soFar(dir: string): SoFar<FirstmateEvent> {
    return { seq: this.seq, events: this.told.get(dir) ?? [] };
  }

  /** drain runs the queue of a clone until it is empty. */
  private async drain(line: Line): Promise<void> {
    line.draining = true;
    let job: Job | undefined;
    while ((job = line.queue.shift())) {
      const stop = new AbortController();
      const running = { stop, done: Promise.resolve(), turn: "" };
      line.running = running;
      running.done = this.run(job, stop.signal, (turn) => (running.turn = turn));
      await running.done;
      line.running = null;
    }
    line.draining = false;
  }

  private async run(job: Job, signal: AbortSignal, name: (turn: string) => void): Promise<void> {
    job.at = new Date().toISOString();
    // shown says that "started" went out.
    let shown = false;
    const start = () => {
      shown = true;
      name(job.wake ? "the First mate's turn after a change" : `the First mate's turn on "${firstLine(job.message)}"`);
      this.report(job, { kind: "started" });
    };
    let timer: NodeJS.Timeout | undefined;
    if (job.wake) timer = setTimeout(start, this.wakeAfter);
    else start();

    let reply: string | null = null;
    let failure: unknown;
    try {
      // A turn has no time limit: the developer may stop it, and closing the
      // window does.
      reply = await this.turn(job.dir, job.wake ? null : job.message, signal);
    } catch (e) {
      failure = e;
    }
    clearTimeout(timer);

    if (signal.aborted) {
      if (shown) this.report(job, { kind: "stopped" });
      return;
    }
    if (failure) return this.report(job, { kind: "failed", error: firstLine(failure instanceof Error ? failure.message : String(failure)) });
    if (reply !== null) this.report(job, { kind: "answered", reply });
    else if (!job.wake) this.report(job, { kind: "failed", error: "the First mate gave no reply" });
    else if (shown) this.report(job, { kind: "idle" });
  }

  /** turns names what close would end: the turns that show, and the messages that wait. */
  turns(): string[] {
    const lines = [...this.lines.values()];
    const turns = lines.flatMap(({ running }) => (running?.turn ? [running.turn] : []));
    const waiting = lines.flatMap(({ queue }) => queue).filter((job) => !job.wake).length;
    if (waiting) turns.push(`${waiting} message${waiting > 1 ? "s" : ""} waiting for the First mate`);
    return turns;
  }

  /** stop stops the turn that runs in the clone, if one does, and waits for its end. A message that waits there goes next. */
  async stop(clone: string): Promise<void> {
    const running = this.lines.get(clone)?.running;
    running?.stop.abort();
    await running?.done;
  }

  /**
   * close is stop for closing the window, in all clones: it also drops the
   * messages that wait and refuses new ones.
   */
  async close(): Promise<void> {
    this.closed = true;
    for (const line of this.lines.values()) {
      const dropped = new Set(line.queue.splice(0).map(({ id }) => id));
      for (const [dir, told] of this.told) this.told.set(dir, told.filter(({ id }) => !dropped.has(id)));
    }
    await Promise.all([...this.lines.keys()].map((clone) => this.stop(clone)));
  }

  /** reopen takes messages again, after a close for a restart that did not come. */
  reopen(): void {
    this.closed = false;
  }
}
