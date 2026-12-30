// The Change review: once every Task of a plan is merged, somebody who never saw
// the work reads the whole change, and what they find is fixed (ADR 0114, and
// ADR 0040 of admSla99/BeforeCode). Where it stands follows from the reviews in
// the plan and the branch of the plan, so it goes on the same way after a restart.
import { join } from "node:path";
import { z } from "zod";
import { folderOf } from "../agent/role";
import { define, harness, type Tool } from "../agent/tools";
import type { Session } from "../gate/gate";
import { readKept } from "../kept";
import { readConfig } from "../plans/config";
import { git, isAncestor } from "../plans/git";
import { blockingOf, fixRounds, nextRound, type ChangeReview, type ReviewFinding } from "../plans/review";
import { ids } from "../plans/ulid";
import type { PlanWriter } from "../plans/writer";
import { evidence, evidenceOf } from "../tasks/evidence";
import type { Tasks } from "../tasks/task";
import { left, type Worktree } from "../tasks/worktree";
import * as prompts from "./prompts";
import { begin, checkTool, crewFolder, Worker, type AtLimit, type KeptWorker, type Live, type WorkerOptions } from "./worker";

interface Kept extends KeptWorker {
  /** The review whose findings the session fixes, "" for the session of a reviewer. */
  fixes: string;
  /** The session reported that its fixes are committed, or the app ended while they were merged. */
  fixed: boolean;
  /** Why a person has to look, since that ULID. */
  report: { id: string; text: string } | null;
}

/** Standing is what comes next: "go" for a session or a merge, or why it waits for a person. */
export type Standing = { to: "go" } | { to: "passed" } | { to: "waits"; why: string };
export type Reviewed = Standing | { to: "stopped" } | AtLimit;

export interface ReviewOptions extends WorkerOptions {
  writer: PlanWriter;
  tasks: Tasks;
}

/** How many lines of a change one call reads. */
const page = 1_500;

export class Reviews extends Worker<Kept> {
  constructor(private readonly options: ReviewOptions) {
    super(options);
  }

  /** stands says what comes next. started is a ULID of when a person started the plan last. */
  async stands(dir: string, id: string, started: string): Promise<Standing> {
    const at = await this.at(dir, id, started);
    if (at.passed) return { to: "passed" };
    const file = await this.file(dir, at.shortID);
    const kept = await readKept<Kept>(file);
    if (kept?.report && kept.report.id > started) return { to: "waits", why: kept.report.text };
    if (at.failed) return { to: "waits", why: `the Change review ended without a verdict: ${at.failed}` };
    if (at.open && !at.mayFix) return { to: "waits", why: `the Change review still finds this after ${fixRounds} rounds of fixes:\n${prompts.findingLines(blockingOf(at.open.findings))}` };
    const holder = kept?.fixed ? await this.options.tasks.heldBy(dir, at.branch) : "";
    return holder ? { to: "waits", why: `the fixes of the Change review wait: ${holder} has the branch of the plan checked out` } : { to: "go" };
  }

  /** work reviews and fixes until the review passes or waits, or signal is aborted. */
  async work(dir: string, id: string, started: string, signal: AbortSignal, answers?: () => void): Promise<Reviewed> {
    const { shortID } = await this.at(dir, id, started);
    const file = await this.file(dir, shortID);
    const kept = (await readKept<Kept>(file)) ?? { ...begin(""), fixes: "", fixed: false, report: null };
    // A person started the plan again since.
    if (kept.report && kept.report.id < started) [kept.report, kept.sentBack] = [null, false];
    return this.during(file, kept, answers, async (live) => {
      for (;;) {
        if (signal.aborted) return { to: "stopped" };
        const standing = await this.stands(dir, id, started);
        if (standing.to !== "go") return standing;
        const at = await this.at(dir, id, started);
        const ended = at.open ? await this.fix(dir, id, at.open, live, signal) : await this.review(dir, id, live, signal);
        if (ended) return ended;
      }
    });
  }

  /** at reads where the review stands: whether it passed the branch as it is, or the review whose findings are open. */
  private async at(dir: string, id: string, started: string) {
    const { reader } = this.options;
    const clone = await reader.read(dir);
    const plan = reader.resolve(clone, id);
    const { branch, head } = await this.options.tasks.branchOf(dir, plan.id);
    const reviews = await reader.reviews(dir, plan);
    const newest = reviews.at(-1);
    const judged = reviews.findLast((one) => one.verdict !== "failed");
    const here = judged?.head === head;
    // Since a person started the plan again the fixes begin anew.
    const rounds = reviews.slice(reviews.findLastIndex((one) => one.verdict === "pass") + 1).filter((one) => one.verdict === "blocking" && one.id > started).length;
    return {
      plan,
      shortID: reader.shortID(clone, plan),
      branch,
      head,
      reviews,
      passed: here && judged!.verdict === "pass",
      open: here && judged!.verdict === "blocking" ? judged! : null,
      mayFix: rounds <= fixRounds,
      failed: newest?.verdict === "failed" && newest.id > started ? newest.summary : "",
    };
  }

  /** begins makes the next session one for this work, unless it is already. */
  private async begins({ kept, save }: Live<Kept>, fixes: string, model: string): Promise<void> {
    if (kept.model === model && kept.fixes === fixes && kept.session) return;
    Object.assign(kept, begin(model), { fixes, fixed: false, report: null });
    await save();
  }

  /** ended handles what a turn ended with beside a report. It returns null when the turn counts. */
  private async over(dir: string, live: Live<Kept>, ended: { error: string; stopped: boolean } & Parameters<Worker<Kept>["refused"]>[2], reported: boolean, signal: AbortSignal): Promise<Reviewed | null> {
    if (signal.aborted) return { to: "stopped" };
    if (reported) return null;
    const limit = await this.refused(dir, live, ended);
    if (limit) return limit;
    if (live.kept.stopped) {
      // There is no Crewmate to talk to: the plan is started again.
      const { why } = live.kept;
      [live.kept.stopped, live.kept.why] = ["", ""];
      return this.waits(live, why);
    }
    // The Runner tries again after a while.
    if (ended.error) throw new Error(`the Change review did not go on: ${ended.error}`);
    return null;
  }

  private async waits({ kept, save }: Live<Kept>, why: string): Promise<Standing> {
    kept.report = { id: ids(Date.now())(), text: why };
    await save();
    return { to: "waits", why };
  }

  /** review has the change read once and keeps the round. */
  private async review(dir: string, id: string, live: Live<Kept>, signal: AbortSignal): Promise<Reviewed | null> {
    const { reader, writer, tasks } = this.options;
    const { strongest } = await readConfig(await reader.top(dir));
    await this.begins(live, "", strongest);
    const { worktree, head, base } = await tasks.reviewTree(dir, id);
    const { plan, shortID, reviews } = await this.at(dir, id, "");
    const before = reviews.findLast((one) => one.verdict !== "failed" && one.verdict === "blocking");
    const round = nextRound(reviews);
    const { checks } = await evidence(evidenceOf(await folderOf(dir), shortID, "review"), before?.id ?? "Z");
    let verdict: { summary: string; findings: ReviewFinding[] } | null = null;
    const turn = async (begins: string) =>
      this.turn(live, "", {
        dir,
        gate: await this.gate(dir, shortID, worktree, "review"),
        role: "review",
        usage: { plan: shortID },
        reads: true,
        instructions: prompts.reviewer,
        tools: reviewTools(worktree.path, base, head, round > 1 ? before : undefined, (one) => (verdict = one)),
        begins,
        whole: async (prompt) => [prompts.aboutChange(await reader.plan(dir, id), await reader.handoffs(dir, plan), round > 1 ? before : undefined, round, checks), prompt].filter(Boolean).join("\n\n"),
        forget: () => {},
        signal,
      });
    let ended = await turn(live.kept.session ? prompts.goOnReview : "");
    const over = await this.over(dir, live, ended, !!verdict, signal);
    if (over) return over;
    if (!verdict) {
      ended = await turn(prompts.sendBackReview);
      const again = await this.over(dir, live, ended, !!verdict, signal);
      if (again) return again;
    }
    const said = verdict as { summary: string; findings: ReviewFinding[] } | null;
    await writer.review(dir, id, {
      agent: harness,
      model: strongest,
      round,
      head,
      base,
      planBlob: plan.planBlob,
      ...(said ? { ...said, verdict: blockingOf(said.findings).length ? "blocking" : "pass" } : { verdict: "failed", summary: "the reviewer gave no verdict", findings: [] }),
    });
    // The next round is read by somebody new.
    live.kept.session = "";
    await live.save();
    await tasks.dropReview(dir, worktree);
    await tasks.share(dir);
    return null;
  }

  /** fix has the blocking findings fixed and merges that. */
  private async fix(dir: string, id: string, open: ChangeReview, live: Live<Kept>, signal: AbortSignal): Promise<Reviewed | null> {
    const { reader, tasks } = this.options;
    const { model } = await readConfig(await reader.top(dir));
    const { kept, save } = live;
    const goesOn = kept.fixes === open.id;
    if (!goesOn || kept.model !== model) Object.assign(kept, begin(model), { fixes: open.id, fixed: false, report: null });
    await save();
    const { worktree } = await tasks.reviewTree(dir, id);
    const { shortID } = await this.at(dir, id, "");
    let begins = kept.session ? prompts.goOnFix : "";
    while (!kept.fixed) {
      let stuck = "";
      let reported = false;
      const gate = await this.gate(dir, shortID, worktree, "review-fix");
      const ended = await this.turn(live, "", {
        dir,
        gate,
        role: "review-fix",
        usage: { plan: shortID },
        instructions: prompts.fixer,
        tools: [
          checkTool(gate, evidenceOf(gate.folder, shortID, "review"), open.id, signal),
          define("report_fixed", "Every blocking finding is fixed, the checks pass and all is committed: the app merges it. With something missing it says what, and nothing is reported.", {}, async () => {
            const why = await left(worktree);
            if (why) throw new Error(`nothing was reported: ${why}`);
            reported = true;
            return "Reported. End your turn now.";
          }),
          define("report_stuck", "You cannot fix a finding, or it is wrong. Say which and why.", { text: z.string().min(1) }, async ({ text }) => {
            stuck = text;
            return "Reported. End your turn now.";
          }),
        ],
        begins,
        whole: async (prompt) => [prompts.aboutFix(await reader.plan(dir, id), open, worktree), prompt].filter(Boolean).join("\n\n"),
        forget: () => {},
        signal,
      });
      if (reported && !stuck) {
        // Also when it was stopped, so that what it reported is not lost.
        kept.fixed = true;
        await save();
      }
      const over = await this.over(dir, live, ended, reported || !!stuck, signal);
      if (over) return over;
      if (stuck) return this.waits(live, `the fixes of the Change review are stuck: ${stuck}`);
      if (reported) break;
      if (kept.sentBack) return this.waits(live, "the fixes of the Change review ended without a report");
      kept.sentBack = true;
      await save();
      begins = prompts.sendBackFix;
    }
    const merged = await tasks.mergeReview(dir, worktree, `Merge the fixes of round ${open.round} of the Change review of ${shortID}`);
    if (merged.to === "held") return null; // stands says so
    if (merged.to === "conflict") return this.waits(live, `the fixes of the Change review conflict with ${worktree.planBranch} in ${merged.files.join(", ")}; merge that branch in ${worktree.path} and commit`);
    Object.assign(kept, { ...begin(""), fixes: "", fixed: false });
    await save();
    return null;
  }

  private async gate(dir: string, shortID: string, worktree: Worktree, role: string): Promise<Session> {
    return { mark: `${shortID}/${role}`, root: worktree.path, folder: await folderOf(dir), ours: true };
  }

  private async file(dir: string, shortID: string): Promise<string> {
    return join(await crewFolder(dir), shortID, "review.json");
  }
}

/** changeTool reads the change from base to head in the worktree. before is the round of a review whose findings were answered since. */
export const changeTool = (dir: string, base: string, head: string, before?: ChangeReview): Tool =>
  define(
    "read_change",
    `Read the change. files lists the files with how much of each changed, commits the commits, diff the whole change or that of one path.${before ? " since is what changed after the round before, commit by commit and as a diff." : ""} One call returns at most ${page} lines; from goes on.`,
    { what: z.enum(before ? ["files", "commits", "diff", "since"] : ["files", "commits", "diff"]), path: z.string().default("").describe("One file or directory, for diff and since"), from: z.number().int().min(1).default(1).describe("The first line to return") },
    async ({ what, path, from }) => {
      const only = path ? ["--", path] : [];
      const read = async (...args: string[]) => (await git(dir, ["-c", "core.quotepath=off", ...args])).toString().trimEnd();
      let text: string;
      if (what === "files") text = await read("diff", "--stat=200", base, head);
      else if (what === "commits") text = await read("log", "--stat=200", `${base}..${head}`);
      else if (what === "diff") text = await read("diff", base, head, ...only);
      // A person may have rewritten the branch since.
      else if (!(await isAncestor(dir, before!.head, head))) text = await read("range-diff", base, before!.head, head);
      else text = await read("log", "-p", "--reverse", `${before!.head}..${head}`, ...only);
      const lines = text.split("\n");
      const part = lines.slice(from - 1, from - 1 + page).join("\n") || "Nothing.";
      return lines.length > from - 1 + page ? `${part}\n… line ${from - 1 + page} of ${lines.length}: go on with from ${from + page}` : part;
    },
    true,
  );

function reviewTools(dir: string, base: string, head: string, before: ChangeReview | undefined, verdict: (one: { summary: string; findings: ReviewFinding[] }) => void): Tool[] {
  return [
    changeTool(dir, base, head, before),
    define(
      "report_review",
      "Your verdict, as the last call. It is blocking when a finding is, and passes else.",
      {
        summary: z.string().min(1).describe("Two or three sentences"),
        findings: z.array(z.object({ severity: z.enum(["blocking", "advice"]), file: z.string().default(""), line: z.number().int().min(0).default(0), text: z.string().min(1).describe("What is wrong and why") })),
      },
      async ({ summary, findings }) => {
        if (!summary.trim() || findings.some((one) => !one.text.trim())) throw new Error("the summary and each finding need a text");
        verdict({ summary, findings });
        return "Reported. End your turn now.";
      },
    ),
  ];
}
