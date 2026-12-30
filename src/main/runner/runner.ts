// The Runner works the Tasks of the approved plans that somebody started: a
// Crewmate for each Task that can go on, in all these plans at once (ADR 0109,
// and ADR 0037 and 0062 of admSla99/BeforeCode). What it knows is on the Plans
// ref, in the worktrees and in small files of the clone. It looks at all of it
// again after each change, so that it goes on the same way after a restart.
import { readdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { folderOf } from "../agent/role";
import type { Crew, Speaker } from "../crewmate/crewmate";
import { readKept, writeKept } from "../kept";
import { every, Lock } from "../loop";
import type { PlanReader } from "../plans/reader";
import { isFinal } from "../plans/state";
import { ids } from "../plans/ulid";
import type { Tasks } from "../tasks/task";
import { hasWork, mayStart, tasksAhead, type Next } from "./next";

/** What the clone keeps of a plan while it is worked on. */
interface Kept {
  /** The ULID of the plan. */
  plan: string;
  /** A ULID of when a person started it last, after every Event of the plan then. */
  started: string;
}

interface Run extends Kept {
  shortID: string;
  /** The Tasks at work: what ends the session of each, and when it has ended. */
  working: Map<string, { stop: AbortController; ended: Promise<void> }>;
  /** The Tasks that failed, how often, and when each is tried again, in ms. */
  failed: Map<string, { error: string; times: number; again: number }>;
  /** Why the other Tasks do not go on. */
  waits: Map<string, string>;
}

/** A clone with plans that are worked on. */
interface Clone {
  dir: string;
  runs: Map<string, Run>;
  /** Looks at the clone, one at a time. */
  looking: Lock;
  /** A look waits already; it sees what the next one would. */
  asked: Promise<void> | null;
  ticking: AbortController | null;
}

/** Doing is what goes on with one plan. */
export interface Doing {
  shortID: string;
  working: string[];
  /** Why other Tasks wait, by their ID. One that only waits for a Task is not among them. */
  waits: Record<string, string>;
}

export interface RunnerOptions {
  reader: PlanReader;
  tasks: Tasks;
  crew: Pick<Crew, "work" | "giveBack" | "state" | "say" | "stop" | "told">;
  /** There is a First mate, who may help a Crewmate that waits once, before its Task is given back. Then leave has to be called for one that got no help. */
  help?: boolean;
  /** Hears which clones have plans that are worked on, whenever that changes, so that the next start of the app resumes them. */
  remember?: (dirs: string[]) => void;
  /** How often it looks at the clones without a sign of a change, in ms: a checkout may have let go of a branch. */
  tick?: number;
  /** How long a Task that failed waits before it is tried again, in ms; each time twice as long, up to the last. */
  retry?: { first: number; last: number };
}

export class Runner {
  /** By the folder of the clone, which its worktrees share. */
  private readonly clones = new Map<string, Clone>();
  /** The Crewmates at work and the looks that run. */
  private readonly busy = new Set<Promise<void>>();
  private closed = false;

  constructor(private readonly options: RunnerOptions) {}

  /** start works the plan until all its Tasks are merged. Started again, it also takes up the Tasks that Crewmates gave back. */
  async start(dir: string, id: string): Promise<void> {
    if (this.closed) throw new Error("the app is closing");
    const { reader } = this.options;
    const read = await reader.read(dir);
    const plan = reader.resolve(read, id);
    const shortID = reader.shortID(read, plan);
    if (!hasWork(plan.status.state)) throw new Error(`${shortID} is ${plan.status.state}; only an approved or in-progress plan is worked on`);
    const clone = await this.clone(dir);
    const kept: Kept = { plan: plan.id, started: ids(Date.now(), plan.events.at(-1)?.id)() };
    await clone.looking.run(async () => {
      await writeKept(await this.file(dir, shortID), kept);
      const known = clone.runs.get(shortID);
      if (known) Object.assign(known, kept).failed.clear();
      else clone.runs.set(shortID, { ...kept, shortID, working: new Map(), failed: new Map(), waits: new Map() });
    });
    this.changed();
    await this.look(dir);
  }

  /** resume goes on with the plans of the clone that were worked on when the app ended. */
  async resume(dir: string): Promise<void> {
    if (this.closed) return;
    const clone = await this.clone(dir);
    await clone.looking.run(async () => {
      const crew = join(await folderOf(dir), "crew");
      for (const shortID of await readdir(crew).catch(() => [])) {
        const kept = clone.runs.has(shortID) ? null : await readKept<Kept>(await this.file(dir, shortID));
        if (kept) clone.runs.set(shortID, { ...kept, shortID, working: new Map(), failed: new Map(), waits: new Map() });
      }
    });
    if (!clone.runs.size) return;
    this.changed();
    await this.look(dir);
  }

  /** look sees what can go on in the clone after something changed, such as an answer that came. */
  async look(dir: string): Promise<void> {
    if (this.closed || !this.clones.size) return;
    const looking = this.lookNow(dir);
    const settled = looking.catch(() => {}).finally(() => this.busy.delete(settled));
    this.busy.add(settled);
    await looking;
  }

  private async lookNow(dir: string): Promise<void> {
    const clone = this.clones.get(await folderOf(dir));
    if (!clone?.runs.size || this.closed) return;
    clone.ticking ??= this.tick(clone);
    clone.asked ??= clone.looking.run(async () => {
      clone.asked = null;
      for (const run of [...clone.runs.values()]) {
        if (this.closed) return;
        await this.lookAt(clone, run).catch((e: Error) => run.waits.set("", e.message));
      }
      if (clone.runs.size) return;
      clone.ticking?.abort();
      clone.ticking = null;
      this.changed();
    });
    await clone.asked;
  }

  /**
   * say says something to a Crewmate of a plan that is worked on. It starts one
   * that is stopped or waits, or whose Task was given back, and returns what
   * becomes of the words: "working" reads them when its command ends.
   */
  async say(dir: string, id: string, task: string, text: string, by: Speaker): Promise<"working" | "starting"> {
    const { crew } = this.options;
    const { run, shortID, ahead } = await this.find(dir, id);
    const found = ahead.find((one) => one.id === task);
    if (!found) throw new Error(`${task} is not a Task of ${shortID}`);
    if (found.waits === "question") throw new Error(`${task} of ${shortID} is Blocked: it waits for the answer to its Question, which belongs in the plan`);
    if (found.state === "open") throw new Error(`${task} of ${shortID} has no Crewmate yet`);
    if (found.state === "claimed" && !run.working.has(task) && (await crew.state(dir, run.plan, task)) === "no") throw new Error(`${found.holder} holds ${task} of ${shortID}, not this app`);
    const working = run.working.has(task);
    await crew.say(dir, run.plan, task, text, by);
    run.failed.delete(task);
    await this.look(dir);
    return working ? "working" : "starting";
  }

  /** stop ends the turn of a Crewmate. Its Claim, session and worktree stay, and only words start it again. */
  async stop(dir: string, id: string, task: string, by: Speaker): Promise<void> {
    const { run } = await this.find(dir, id);
    await this.options.crew.stop(dir, run.plan, task, by);
    run.working.get(task)?.stop.abort();
    await run.working.get(task)?.ended;
    await this.look(dir);
  }

  /** leave gives back the Task of a Crewmate that waits and got no help from the First mate. One that goes on again is left alone. */
  async leave(dir: string, id: string, task: string): Promise<void> {
    const { clone, run } = await this.find(dir, id);
    await clone.looking.run(async () => {
      if (!this.closed && !run.working.has(task) && ["waits", "helped"].includes(await this.options.crew.state(dir, run.plan, task))) this.work(clone, run, task, true);
    });
    await run.working.get(task)?.ended;
  }

  /** find is the run of a plan, with its Tasks as they are now. */
  private async find(dir: string, id: string) {
    const { reader } = this.options;
    const read = await reader.read(dir);
    const plan = reader.resolve(read, id);
    const shortID = reader.shortID(read, plan);
    const clone = this.clones.get(await folderOf(dir));
    const run = clone?.runs.get(shortID);
    if (!clone || !run) throw new Error(`the app does not work on ${shortID}`);
    return { clone, run, shortID, ahead: tasksAhead(plan.status, plan.plan, await reader.handoffs(dir, plan), await reader.messages(dir, read, plan), run.started) };
  }

  /** doing is what goes on in the clone. */
  async doing(dir: string): Promise<Doing[]> {
    const clone = this.clones.get(await folderOf(dir));
    return [...(clone?.runs.values() ?? [])].map(({ shortID, working, waits }) => ({ shortID, working: [...working.keys()], waits: Object.fromEntries(waits) }));
  }

  /** works says whether the plan with this ULID is worked on here. */
  works(plan: string): boolean {
    return [...this.clones.values()].some((clone) => [...clone.runs.values()].some((run) => run.plan === plan));
  }

  /** close ends the sessions and waits for what they still write. Their Tasks stay held, and the next start of the app resumes them. */
  async close(): Promise<void> {
    this.closed = true;
    for (const clone of this.clones.values()) {
      clone.ticking?.abort();
      clone.ticking = null;
    }
    // A look that runs may still start a session, which is then in the list.
    await Promise.all([...this.clones.values()].map((clone) => clone.looking.run(async () => {})));
    for (const clone of this.clones.values()) for (const run of clone.runs.values()) for (const { stop } of run.working.values()) stop.abort();
    await Promise.all(this.busy);
  }

  /** reopen goes on after a close, when the app does not end after all. */
  async reopen(): Promise<void> {
    this.closed = false;
    await Promise.all([...this.clones.values()].map((clone) => this.look(clone.dir)));
  }

  private async clone(dir: string): Promise<Clone> {
    const folder = await folderOf(dir);
    const clone = this.clones.get(folder) ?? { dir, runs: new Map(), looking: new Lock(), asked: null, ticking: null };
    this.clones.set(folder, clone);
    return clone;
  }

  private async file(dir: string, shortID: string): Promise<string> {
    return join(await folderOf(dir), "crew", shortID, "plan.json");
  }

  private changed(): void {
    this.options.remember?.([...this.clones.values()].filter((clone) => clone.runs.size).map((clone) => clone.dir));
  }

  private tick(clone: Clone): AbortController {
    const stop = new AbortController();
    void every(this.options.tick ?? 15_000, stop.signal, () => this.look(clone.dir).catch(() => {}));
    return stop;
  }

  /** lookAt starts what can go on in one plan, and ends the run when nothing is left. */
  private async lookAt(clone: Clone, run: Run): Promise<void> {
    const { reader, crew } = this.options;
    const { dir } = clone;
    const read = await reader.read(dir);
    const plan = read.plans.get(run.plan);
    const state = plan?.status.state ?? "closed";
    if (!plan || !hasWork(state)) {
      // A session may end what it does, unless nothing of it can be kept.
      if (isFinal(state)) for (const { stop } of run.working.values()) stop.abort();
      if (!run.working.size) await this.end(clone, run);
      return;
    }
    const paused = [...plan.status.tasks.values()].some((task) => task.state === "paused");
    const [handoffs, messages] = paused ? [await reader.handoffs(dir, plan), await reader.messages(dir, read, plan)] : [[], []];
    const ahead = tasksAhead(plan.status, plan.plan, handoffs, messages, run.started);

    const waits = new Map<string, string>();
    const merged = await this.mergeLate(dir, run, ahead, waits);
    if (ahead.length && ahead.every((task) => merged.has(task.id)) && !run.working.size) return this.end(clone, run);
    for (const task of ahead) {
      if (run.working.has(task.id) || task.state === "completed") continue;
      const holds = task.state === "claimed" ? await crew.state(dir, plan.id, task.id) : "no";
      const failed = run.failed.get(task.id);
      const told = task.waits === "person" && (await crew.told(dir, plan.id, task.id));
      if (task.waits && !told) waits.set(task.id, task.waits === "question" ? "its Question to the plan author is open" : "its Crewmate gave it back; start the plan again to go on");
      else if (task.state === "claimed" && holds === "no") waits.set(task.id, `${task.holder} holds it, not this app`);
      else if (failed && Date.now() < failed.again) waits.set(task.id, failed.error);
      else if (holds === "stopped") waits.set(task.id, "it is stopped; only words start it again");
      else if (holds === "waits" && this.options.help) waits.set(task.id, "it cannot go on and waits for the First mate");
      else if (holds !== "no" || mayStart({ ...task, waits: "" }, merged)) this.work(clone, run, task.id, holds === "waits" || holds === "helped");
    }
    run.waits = waits;
  }

  /** mergeLate merges the completed Tasks whose work is not in the branch of the plan yet, and returns the Tasks whose work is. */
  private async mergeLate(dir: string, run: Run, ahead: Next[], waits: Map<string, string>): Promise<Set<string>> {
    const { tasks } = this.options;
    const merged = new Set<string>();
    const worktrees = await tasks.worktrees(dir, run.shortID);
    for (const { id, text, state } of ahead) {
      if (state !== "completed" || run.working.has(id)) continue;
      const worktree = worktrees.get(id);
      const after = worktree ? await tasks.mergeLate({ dir, shortID: run.shortID, task: id, text, worktree }) : { to: "merged" as const };
      if (after.to === "merged") merged.add(id);
      else if (after.to === "held") waits.set(id, `its merge waits: ${after.by} has the branch of the plan checked out`);
      else waits.set(id, `it conflicts with the branch of the plan in ${after.files.join(", ")}; merge that branch in ${worktree!.path} and commit`);
    }
    return merged;
  }

  /** work has a Crewmate do the Task, then looks what can go on after it. givesBack has it give the Task back instead, for one that waits and gets no more help. */
  private work(clone: Clone, run: Run, task: string, givesBack: boolean): void {
    const { crew } = this.options;
    const { dir } = clone;
    const stop = new AbortController();
    const does = async () => {
      try {
        if (givesBack) await crew.giveBack(dir, run.plan, task);
        else await crew.work(dir, run.plan, task, stop.signal);
        run.failed.delete(task);
      } catch (e) {
        const { first, last } = this.options.retry ?? { first: 30_000, last: 15 * 60_000 };
        const times = (run.failed.get(task)?.times ?? 0) + 1;
        run.failed.set(task, { error: (e as Error).message, times, again: Date.now() + Math.min(last, first * 2 ** (times - 1)) });
      }
      run.working.delete(task);
    };
    const doing: Promise<void> = does().finally(() => {
      this.busy.delete(doing);
      void this.look(dir).catch(() => {});
    });
    this.busy.add(doing);
    run.working.set(task, { stop, ended: doing });
  }

  private async end(clone: Clone, run: Run): Promise<void> {
    await rm(await this.file(clone.dir, run.shortID), { force: true });
    clone.runs.delete(run.shortID);
  }
}
