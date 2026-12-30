// How many Crewmates the computer carries (ADR 0061 and 0062 of
// admSla99/BeforeCode). It reads the whole computer, and there is no other limit.
import { cpus, freemem, totalmem } from "node:os";
import { setTimeout as sleep } from "node:timers/promises";

/** What one Crewmate needs: logical processors, and memory in bytes. */
const needs = { processors: 0.5, memory: 2 * 2 ** 30 };
/** The share of the idle processors that Crewmates may take. */
const usable = 0.8;
/** The least memory that stays free, in bytes; a larger computer keeps a tenth of what it has. */
const reserve = 512 * 2 ** 20;
/** How long after its start a Crewmate shows in a reading, and how long a reading says something, in ms. */
const settled = 10_000;

/** Reading is what of the computer was free in one second. */
export interface Reading {
  /** The logical processors that had nothing to do, on average. */
  idle: number;
  /** The memory in bytes. */
  available: number;
  installed: number;
}

/** readComputer watches the computer for one second. */
export async function readComputer(): Promise<Reading> {
  const times = () => cpus().reduce((all, { times: t }) => ({ idle: all.idle + t.idle, total: all.total + t.idle + t.user + t.nice + t.sys + t.irq }), { idle: 0, total: 0 });
  const before = times();
  await sleep(1_000);
  const after = times();
  const share = (after.idle - before.idle) / (after.total - before.total);
  if (!(share >= 0 && share <= 1)) throw new Error("the times of the processors do not add up");
  return { idle: share * cpus().length, available: freemem(), installed: totalmem() };
}

/** fits is how many more Crewmates the computer carries by the reading. */
export function fits({ idle, available, installed }: Reading): number {
  // The small addition keeps an exact fit from being lost to rounding.
  const byProcessors = Math.floor((idle * usable) / needs.processors + 1e-9);
  return Math.max(0, Math.min(byProcessors, Math.floor((available - Math.max(reserve, installed / 10)) / needs.memory)));
}

export interface RoomOptions {
  read?: () => Promise<Reading>;
  /** Is called when one that waited got room: it has to ask again. */
  onRoom: () => void;
  /** How long to wait between two readings, in ms. */
  every?: number;
  now?: () => number;
}

/** One that works, or got room and has not asked for it again yet. */
interface Working {
  group: string;
  at: number;
  begun: boolean;
}

/**
 * Room says who may start, in the whole app. Those that wait stand in a line:
 * the questions first, because the developer waits for the answer. Then the group, such as a plan, with the fewest at work is next, and in it the one
 * that waits longest.
 */
export class Room {
  private readonly working = new Map<string, Working>();
  private readonly line = new Map<string, { group: string; first: boolean }>();
  /** null before the first reading, and while the last one failed. */
  private reading: { began: number; at: number; fits: number } | null = null;
  private watching = false;
  private readonly now: () => number;

  constructor(private readonly options: RoomOptions) {
    this.now = options.now ?? Date.now;
  }

  /** ask says whether the Crewmate may start. One that may not waits in the line, with first before those without. */
  ask(id: string, group: string, first = false): boolean {
    if (!this.working.has(id)) this.line.set(id, { group, first });
    if (this.grant(id)) this.options.onRoom();
    const found = this.working.get(id);
    if (found) found.begun = true;
    else void this.watch();
    return !!found;
  }

  /** leave gives the room of one back that has ended. */
  leave(id: string): void {
    this.working.delete(id);
    if (this.grant()) this.options.onRoom();
  }

  /** keep takes those of the group out of the line that do not wait any more. */
  keep(group: string, waiting: ReadonlySet<string>): void {
    for (const [id, one] of this.line) if (one.group === group && !waiting.has(id)) this.line.delete(id);
    for (const [id, one] of this.working) if (one.group === group && !one.begun && !waiting.has(id)) this.working.delete(id);
  }

  /** grant gives room to those that are next, and says whether that is one that did not ask now. */
  private grant(asks = ""): boolean {
    let others = false;
    while (this.line.size && this.mayStart()) {
      const before = ({ group, first }: { group: string; first: boolean }) => (first ? -1 : [...this.working.values()].filter((one) => one.group === group).length);
      const [id, { group }] = [...this.line].reduce((best, one) => (before(one[1]) < before(best[1]) ? one : best));
      this.line.delete(id);
      this.working.set(id, { group, at: this.now(), begun: false });
      others ||= id !== asks;
    }
    return others;
  }

  private mayStart(): boolean {
    if (!this.working.size) return true; // else a busy or a small computer would never do anything
    const { reading } = this;
    if (!reading || this.now() - reading.at > settled) return false;
    // One that just started is not in the reading, so it counts with all it needs.
    return reading.fits > [...this.working.values()].filter((one) => one.at + settled > reading.began).length;
  }

  /** watch reads the computer again and again while somebody waits. */
  private async watch(): Promise<void> {
    if (this.watching) return;
    this.watching = true;
    while (this.line.size) {
      const began = this.now();
      this.reading = await (this.options.read ?? readComputer)().then((read) => ({ began, at: this.now(), fits: fits(read) }), () => null);
      if (this.grant()) this.options.onRoom();
      if (this.line.size) await sleep(this.options.every ?? 2_000, undefined, { ref: false });
    }
    this.watching = false;
  }
}
