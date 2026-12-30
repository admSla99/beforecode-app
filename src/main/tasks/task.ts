// What surrounds the work on a Task: the Claim before it, and the Handoff and the
// merge after it (ADR 0013, 0036 and 0039 of admSla99/BeforeCode).
import { folderOf } from "../agent/role";
import { tasksOf } from "../plans/actions";
import { readConfig } from "../plans/config";
import type { PlanReader } from "../plans/reader";
import { syncPlans } from "../plans/sync";
import type { Handover, PlanWriter } from "../plans/writer";
import { evidence, evidenceOf } from "./evidence";
import { left, merge, planBranch, remove, worktreeFor, type Merged, type Worktree } from "./worktree";

/** Taken is a Task that this clone holds. */
export interface Taken {
  dir: string;
  /** The ULID and the Short ID of the plan. */
  plan: string;
  shortID: string;
  task: string;
  /** What the Task says. */
  text: string;
  /** The ULID of the Claim. */
  claim: string;
  worktree: Worktree;
  /** Where the clone keeps its Evidence. */
  evidence: string;
}

/** Report is what the agent says about its work when it is done. */
export interface Report {
  note: string;
  unchecked?: string[];
  notDone?: string[];
  /** Why no check was run. */
  noChecks?: string;
  agent?: string;
  model?: string;
  /** Only checks after this ULID count, such as the last conflict; the Claim without one. */
  since?: string;
}

/** What became of a Task whose agent is done. "left" says what is missing first. */
export type Finished = Merged | { to: "left"; why: string };

export class Tasks {
  constructor(
    private readonly reader: PlanReader,
    private readonly writer: PlanWriter,
  ) {}

  /** share syncs the plans, unless the clone is in local mode. */
  private async share(dir: string): Promise<void> {
    const root = await this.reader.top(dir);
    if ((await readConfig(root)).remote !== null) await syncPlans(root);
  }

  /**
   * take claims a Task and makes its worktree. A Claim of another clone may have
   * come first, which only the sync shows: then that one holds the Task.
   */
  async take(dir: string, id: string, task: string, agent = ""): Promise<Taken> {
    await this.share(dir);
    const claim = await this.writer.claim(dir, id, task, agent);
    try {
      await this.share(dir);
    } catch (e) {
      throw new Error(`${task} of ${id} is claimed in this clone but not shared: ${(e as Error).message}`);
    }
    return this.held(dir, id, task, claim);
  }

  /** held is the Task that this clone took with the Claim, such as before the app was closed. */
  async held(dir: string, id: string, task: string, claim: string): Promise<Taken> {
    const clone = await this.reader.read(dir);
    const plan = this.reader.resolve(clone, id);
    const shortID = this.reader.shortID(clone, plan);
    const found = tasksOf(plan.status, plan.plan).find((one) => one.id === task);
    if (found?.claim !== claim) throw new Error(`${task} of ${shortID} went to ${found?.holder.email || "nobody"}, whose Claim came first`);
    if (found.state !== "claimed") throw new Error(`${task} of ${shortID} is ${found.state}, not held any more`);
    const { remote } = await readConfig(await this.reader.root(dir, clone));
    const worktree = await worktreeFor(dir, shortID, task, await planBranch(dir, this.reader, clone, plan, remote));
    return { dir, plan: plan.id, shortID, task, text: found.text, claim, worktree, evidence: evidenceOf(await folderOf(dir), shortID, task) };
  }

  /**
   * finish merges what the Task has committed into the branch of the plan and
   * completes it. With something left to do, or a conflict, the Task stays held
   * and nothing is merged. When a checkout holds the branch, the Task is
   * completed and its worktree waits for mergeLate.
   */
  async finish(taken: Taken, { agent, model, ...report }: Report): Promise<Finished> {
    const { dir, plan, task, worktree } = taken;
    const why = await this.missing(taken, report);
    if (why) return { to: "left", why };
    const recorded = await evidence(taken.evidence, taken.claim, report);
    const merged = await this.merge(taken);
    if (merged.to === "conflict") return merged;
    await this.writer.handoff(dir, plan, task, { note: report.note, done: true, agent, model, evidence: async () => recorded });
    await this.share(dir);
    if (merged.to === "merged") await remove(dir, worktree);
    return merged;
  }

  /** missing says what the report lacks before the Task can be finished, "" when nothing. What would be refused after the merge is refused before it. */
  async missing({ worktree, evidence: dir, claim }: Taken, { note, since = claim, ...said }: Report): Promise<string> {
    const why = await left(worktree);
    if (why) return why;
    if (!note.trim()) return "no note that says what was done";
    const { checks, no_checks } = await evidence(dir, since, said);
    if (no_checks || checks.some((check) => check.result !== "unchecked")) return "";
    return `no check was run${since === claim ? "" : " since the conflict"}, and no reason given why there is none`;
  }

  /** mergeLate merges a completed Task whose merge had to wait. */
  async mergeLate(taken: Taken): Promise<Merged> {
    const merged = await this.merge(taken);
    if (merged.to === "merged") await remove(taken.dir, taken.worktree);
    return merged;
  }

  private merge({ dir, shortID, task, text, worktree }: Taken): Promise<Merged> {
    return merge(dir, worktree, `Merge ${task} of ${shortID}: ${text.split("\n", 1)[0]}`);
  }

  /** release gives the Task back, Paused, with what the next one has to know. Its worktree and branch stay. */
  async release({ dir, plan, task }: Pick<Taken, "dir" | "plan" | "task">, about: Omit<Handover, "done" | "evidence">): Promise<void> {
    await this.writer.handoff(dir, plan, task, { ...about, done: false });
    await this.share(dir);
  }
}
