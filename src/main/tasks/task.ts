// What surrounds the work on a Task: the Claim before it, and the Handoff and the
// merge after it (ADR 0013, 0036 and 0039 of admSla99/BeforeCode).
import { folderOf } from "../agent/role";
import { Lock } from "../loop";
import { tasksOf } from "../plans/actions";
import { readConfig } from "../plans/config";
import { git, isAncestor, line } from "../plans/git";
import type { PlanReader } from "../plans/reader";
import { syncPlans } from "../plans/sync";
import type { Handover, PlanWriter } from "../plans/writer";
import { evidence, evidenceOf } from "./evidence";
import { checkTree, defaultStart, fetchPull, holder, left, merge, planBranch, remove, removeCheckTree, worktreeFor, worktreesOfPlan, type Merged, type PullHead, type Worktree } from "./worktree";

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

/** Work is what a merge has to know of a Task. */
export type Work = Pick<Taken, "dir" | "shortID" | "task" | "text" | "worktree">;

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
  /** This was tried before, and the app ended meanwhile: the merge may be done. */
  again?: boolean;
}

/** What became of a Task whose agent is done. "left" says what is missing first. */
export type Finished = Merged | { to: "left"; why: string };

export class Tasks {
  /** What the Tasks of one clone do in its git, one after another, by the folder of the clone. */
  private readonly locks = new Map<string, Lock>();

  constructor(
    private readonly reader: PlanReader,
    private readonly writer: PlanWriter,
  ) {}

  /** share syncs the plans, unless the clone is in local mode. */
  async share(dir: string): Promise<void> {
    const root = await this.reader.top(dir);
    if ((await readConfig(root)).remote !== null) await syncPlans(root);
  }

  /**
   * take claims a Task and makes its worktree. A Claim of another clone may have
   * come first, which only the sync shows: then that one holds the Task. claimed
   * is a Claim of this clone that the app had no time to share.
   */
  async take(dir: string, id: string, task: string, agent = "", claimed = ""): Promise<Taken> {
    await this.share(dir);
    const claim = claimed || (await this.writer.claim(dir, id, task, agent));
    try {
      await this.share(dir);
    } catch (e) {
      throw new Error(`${task} of ${id} is claimed in this clone but not shared: ${(e as Error).message}`);
    }
    return this.held(dir, id, task, claim);
  }

  /** alone runs work when no other Task works in the git of the clone. A sync, which may wait for the network, is not part of it and holds no merge up. */
  private async alone<T>(dir: string, work: () => Promise<T>): Promise<T> {
    const folder = await folderOf(dir);
    const lock = this.locks.get(folder) ?? new Lock();
    this.locks.set(folder, lock);
    return lock.run(work);
  }

  /** mine reads the Task, and fails unless the Claim holds it. */
  private async mine(dir: string, id: string, task: string, claim: string) {
    const clone = await this.reader.read(dir);
    const plan = this.reader.resolve(clone, id);
    const shortID = this.reader.shortID(clone, plan);
    const found = tasksOf(plan.status, plan.plan).find((one) => one.id === task);
    if (found?.claim !== claim) throw new Error(`${task} of ${shortID} went to ${found?.holder.email || "nobody"}, whose Claim came first`);
    if (found.state !== "claimed") throw new Error(`${task} of ${shortID} is ${found.state}, not held any more`);
    return { clone, plan, shortID, text: found.text };
  }

  /** held is the Task that this clone took with the Claim, such as before the app was closed. */
  async held(dir: string, id: string, task: string, claim: string): Promise<Taken> {
    const { clone, plan, shortID, text } = await this.mine(dir, id, task, claim);
    const { remote } = await readConfig(await this.reader.root(dir, clone));
    const worktree = await this.alone(dir, async () => worktreeFor(dir, shortID, task, await planBranch(dir, this.reader, clone, plan, remote)));
    return { dir, plan: plan.id, shortID, task, text, claim, worktree, evidence: evidenceOf(await folderOf(dir), shortID, task) };
  }

  /**
   * finish merges what the Task has committed into the branch of the plan and
   * completes it. With something left to do, or a conflict, the Task stays held
   * and nothing is merged. When a checkout holds the branch, the Task is
   * completed and its worktree waits for mergeLate.
   */
  async finish(taken: Taken, { agent, model, ...report }: Report): Promise<Finished> {
    const { dir, plan, task, claim } = taken;
    const finished = await this.alone(dir, async (): Promise<Finished> => {
      const why = await this.missing(taken, report);
      if (why) return { to: "left", why };
      // Work of a Task that somebody else holds is not merged.
      await this.mine(dir, plan, task, claim);
      const recorded = await evidence(taken.evidence, claim, report);
      const merged = await this.merge(taken);
      if (merged.to === "conflict") return merged;
      await this.writer.handoff(dir, plan, task, { note: report.note, done: true, agent, model, evidence: async () => recorded });
      if (merged.to === "merged") await this.tidy(taken);
      return merged;
    });
    if (finished.to === "merged" || finished.to === "held") await this.share(dir);
    return finished;
  }

  /** missing says what the report lacks before the Task can be finished, "" when nothing. What would be refused after the merge is refused before it. */
  async missing({ worktree, evidence: dir, claim }: Taken, { note, since = claim, again = false, ...said }: Report): Promise<string> {
    const why = await left(worktree, again);
    if (why) return why;
    if (!note.trim()) return "no note that says what was done";
    const { checks, no_checks } = await evidence(dir, since, said);
    if (no_checks || checks.some((check) => check.result !== "unchecked")) return "";
    return `no check was run${since === claim ? "" : " since the conflict"}, and no reason given why there is none`;
  }

  /**
   * mergeLate merges a completed Task whose merge had to wait, or whose worktree
   * is still there because the app ended.
   */
  mergeLate(taken: Work): Promise<Merged> {
    return this.alone(taken.dir, async () => {
      const merged = await this.merge(taken);
      if (merged.to === "merged") await this.tidy(taken);
      return merged;
    });
  }

  /** branchOf is the branch of the plan and its commit. */
  async branchOf(dir: string, id: string): Promise<{ branch: string; head: string }> {
    const clone = await this.reader.read(dir);
    const { remote } = await readConfig(await this.reader.root(dir, clone));
    const branch = await this.alone(dir, () => planBranch(dir, this.reader, clone, this.reader.resolve(clone, id), remote));
    return { branch, head: await line(dir, ["rev-parse", "--verify", `refs/heads/${branch}^{commit}`]) };
  }

  /**
   * reviewTree is the worktree of the Change review and its fixes, with the
   * branch of the plan in it, and what the change is compared with. Changes
   * that a fix left there stay.
   */
  async reviewTree(dir: string, id: string): Promise<{ worktree: Worktree; head: string; base: string }> {
    const clone = await this.reader.read(dir);
    const shortID = this.reader.shortID(clone, this.reader.resolve(clone, id));
    const { branch, head } = await this.branchOf(dir, id);
    const worktree = await this.alone(dir, async () => {
      const made = await worktreeFor(dir, shortID, "review", branch);
      // One from before, that has nothing of its own, comes up to the branch.
      if (await isAncestor(made.path, "HEAD", head)) await git(made.path, ["merge", "--quiet", "--ff-only", head]);
      return made;
    });
    return { worktree, head, base: await line(dir, ["merge-base", await defaultStart(dir), head]) };
  }

  /** mergeReview merges the fixes of a review into the branch of the plan. */
  mergeReview(dir: string, worktree: Worktree, message: string): Promise<Merged> {
    return this.alone(dir, async () => {
      const merged = await merge(dir, worktree, message);
      if (merged.to === "merged") await this.tidy({ dir, worktree });
      return merged;
    });
  }

  /** dropReview removes the worktree of a review that has nothing of its own. */
  dropReview(dir: string, worktree: Worktree): Promise<void> {
    return this.alone(dir, async () => {
      if (await isAncestor(dir, `refs/heads/${worktree.branch}`, `refs/heads/${worktree.planBranch}`)) await this.tidy({ dir, worktree });
    });
  }

  /** pullTree is a worktree with the head of a pull request as GitHub has it, and what it is compared with. No branch of the clone is read or moved. */
  async pullTree(dir: string, shortID: string, pull: PullHead): Promise<{ path: string; head: string; base: string }> {
    const { remote } = await readConfig(await this.reader.top(dir));
    if (remote === null) throw new Error("the plans of this clone are in local mode, so it has no pull requests");
    const base = await fetchPull(dir, remote, pull);
    return { path: await this.alone(dir, () => checkTree(dir, shortID, pull.head)), head: pull.head, base };
  }

  /** dropPullTree removes it. One that a program has open goes with the next check. */
  dropPullTree(dir: string, shortID: string): Promise<void> {
    return this.alone(dir, () => removeCheckTree(dir, shortID).catch(() => {}));
  }

  /** heldBy is the checkout that has the branch, "" when none has. */
  heldBy(dir: string, branch: string): Promise<string> {
    return holder(dir, branch);
  }

  /** worktrees are those of the plan that are still there, by their Task. */
  worktrees(dir: string, shortID: string): Promise<Map<string, Worktree>> {
    return this.alone(dir, () => worktreesOfPlan(dir, shortID));
  }

  /**
   * tidy removes the worktree of a merged Task. One that a program has open, or
   * that has changes nobody committed, stays: the work is merged, and mergeLate
   * tries again.
   */
  private async tidy({ dir, worktree }: Pick<Work, "dir" | "worktree">): Promise<void> {
    await remove(dir, worktree).catch(() => {});
  }

  private merge({ dir, shortID, task, text, worktree }: Work): Promise<Merged> {
    return merge(dir, worktree, `Merge ${task} of ${shortID}: ${text.split("\n", 1)[0]}`);
  }

  /** release gives the Task back, Paused, with what the next one has to know. Its worktree and branch stay. */
  async release({ dir, plan, task }: Pick<Taken, "dir" | "plan" | "task">, about: Omit<Handover, "done" | "evidence">): Promise<void> {
    await this.writer.handoff(dir, plan, task, { ...about, done: false });
    await this.share(dir);
  }
}
