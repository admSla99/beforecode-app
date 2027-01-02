import type { Work } from "@shared/types";
import type { CrewSide } from "./crewside";
import type { Emit } from "./emit";
import { Lock } from "./loop";
import type { Overview } from "./overview";

/** What is known of the work of a repository. */
interface Known {
  /** One read at a time. A slow repository holds up no other. */
  lock: Lock;
  /** The last answer that left GitHub out, null when the next one must count as a change. */
  local: string | null;
  /** Whether a plan waited for its merge in the last full answer, and when that was asked for. */
  merging: boolean;
  readAt: number;
}

/**
 * WorkReader reads the work of the repositories: when the window asks, and
 * when the loop beside the sync loop sees that it changed.
 */
export class WorkReader {
  /** Numbers the answers of all repositories, from the time of the start on: a client takes none that is older than what it shows, also after the app started again. */
  private seq = Date.now();
  private readonly known = new Map<string, Known>();

  /**
   * mergeInterval is how often, in ms, the loop asks GitHub while a plan waits
   * for its merge, which changes nothing in the clone. watched says whether
   * a client with the focus shows dir.
   */
  constructor(
    private readonly overview: Pick<Overview, "work">,
    private readonly crew: Pick<CrewSide, "work" | "changes">,
    private readonly left: (dir: string) => Promise<string[]>,
    private readonly emit: Emit,
    private readonly mergeInterval: number,
    private readonly watched: (dir: string) => boolean,
    private readonly now: () => number = Date.now,
  ) {}

  /** read reads all of it, which may ask GitHub for pull requests. */
  read(dir: string): Promise<Work> {
    const known = this.of(dir);
    return known.lock.run(async () => {
      // The clone is read first, so that a change after this answer differs
      // from what the loop compares with. A failure shows in the full read.
      known.local = await this.readLocal(dir).catch(() => null);
      return this.readFull(dir, known);
    });
  }

  /** look is read for the app itself: the loop goes on as if nobody had asked, so that the clients hear of a change all the same. */
  async look(dir: string): Promise<Work> {
    return this.crew.work(dir, { ...(await this.overview.work(dir)), repository: dir, seq: 0 }, await this.left(dir).catch(() => []));
  }

  /**
   * check reads the clone alone, which starts no gh, and only when the answer
   * differs from the last one, or a merge may have happened on GitHub, asks
   * for everything and reports it. A failure is not reported: the window keeps
   * what it shows, and the next check tries again.
   */
  check(dir: string): Promise<void> {
    return this.compare(dir, true);
  }

  private compare(dir: string, watched: boolean): Promise<void> {
    const known = this.of(dir);
    return known.lock.run(async () => {
      if (this.watched(dir) !== watched) return;
      try {
        const local = await this.readLocal(dir);
        const mergeDue = watched && known.merging && this.now() - known.readAt >= this.mergeInterval;
        if (local === known.local && !mergeDue) return;
        known.local = local;
        this.emit("work", await this.readFull(dir, known));
      } catch {
        // tried again
      }
    });
  }

  /**
   * checkAway is check for a repository that no client with the focus shows:
   * its place in the list follows the clone too. It asks GitHub for a change
   * alone, never because a merge may have happened.
   */
  checkAway(dir: string): Promise<void> {
    return this.compare(dir, false);
  }

  private of(dir: string): Known {
    const known = this.known.get(dir) ?? { lock: new Lock(), local: null, merging: false, readAt: 0 };
    this.known.set(dir, known);
    return known;
  }

  private async readLocal(dir: string): Promise<string> {
    return JSON.stringify(await this.overview.work(dir, true)) + (await this.crew.changes(dir));
  }

  /** readFull reads the work with the pull requests, adds what the Runner does, and numbers the answer. */
  private async readFull(dir: string, known: Known): Promise<Work> {
    const seq = ++this.seq;
    known.readAt = this.now();
    try {
      const work = await this.crew.work(dir, { ...(await this.overview.work(dir)), repository: dir, seq }, await this.left(dir).catch(() => []));
      known.merging = work.plans.some((plan) => plan.phase?.name === "merge");
      return { ...work, repository: dir, seq };
    } catch (e) {
      known.local = null; // the loop asks again
      throw e;
    }
  }
}
