// What follows the Change review: the branch of the plan is pushed, its pull
// request opened, and checked against the plan (ADR 0115, and ADR 0021 and 0035
// of admSla99/BeforeCode). GitHub says what is done already, so nothing is done twice.
import { join } from "node:path";
import { z } from "zod";
import { folderOf } from "../agent/role";
import type { Ended } from "../agent/session";
import { define, harness, type Tool } from "../agent/tools";
import { gh, type Gh } from "../github";
import { readKept } from "../kept";
import { matching, statuses, type NewPlanCheck } from "../plans/check";
import { readConfig } from "../plans/config";
import { git, GitError } from "../plans/git";
import { ids } from "../plans/ulid";
import type { PlanWriter } from "../plans/writer";
import type { Tasks } from "../tasks/task";
import * as prompts from "./prompts";
import { changeTool, type Reviewed, type Standing } from "./review";
import { begin, crewFolder, Worker, type AtLimit, type KeptWorker, type Live, type WorkerOptions } from "./worker";

/** How long a push may take, in ms. */
const pushTime = 10 * 60_000;

interface Kept extends KeptWorker {
  /** What the session is about: the pull request, or the check of its head. "" before the first. */
  about: string;
  /** What the pull request says, until it is open. */
  text: { title: string; body: string } | null;
  /** A person started the plan again after they had closed a pull request: a new one may be opened. */
  anew: boolean;
  report: { id: string; text: string } | null;
}

/** Where a session reads the change. Without drop its worktree is not the session's to remove. */
interface Place {
  open: () => Promise<{ path: string; base: string; head: string }>;
  drop?: () => Promise<void>;
  /** It may have the work of a stranger. */
  foreign?: boolean;
}

interface PullRequest {
  number: number;
  state: "OPEN" | "CLOSED" | "MERGED";
  headRefOid: string;
}

export interface DeliveryOptions extends WorkerOptions {
  writer: PlanWriter;
  tasks: Tasks;
  /** Runs gh; a test gives its own. */
  gh?: Gh;
}

export class Delivery extends Worker<Kept> {
  constructor(private readonly options: DeliveryOptions) {
    super(options);
  }

  /** stands says whether it waits for a person. started is a ULID of when one started the plan last. */
  async stands(dir: string, id: string, started: string): Promise<Standing> {
    const kept = await readKept<Kept>((await this.find(dir, id)).file);
    return kept?.report && kept.report.id > started ? { to: "waits", why: kept.report.text } : { to: "go" };
  }

  /** work pushes, opens and checks, or signal is aborted. It passes when nothing is left to do. */
  async work(dir: string, id: string, started: string, signal: AbortSignal, answers?: () => void): Promise<Reviewed> {
    const { file } = await this.find(dir, id);
    const kept = (await readKept<Kept>(file)) ?? { ...begin(""), about: "", text: null, anew: false, report: null };
    if (kept.report && kept.report.id < started) Object.assign(kept, { report: null, sentBack: false, anew: true });
    return this.during(file, kept, answers, async (live) => {
      const { top, config } = await this.settings(dir);
      const { remote, planCheck } = config;
      if (remote === null) return { to: "passed" };
      const { branch, head } = await this.options.tasks.branchOf(dir, id);
      const refused = await this.push(top, remote, branch, signal);
      if (refused) return this.waits(live, refused);
      const open = await this.open(dir, id, branch, head, live, signal);
      if (typeof open !== "number") return open;
      if (planCheck) {
        const over = await this.check(dir, id, open, head, live, signal);
        if (over) return over;
      }
      return { to: "passed" };
    });
  }

  /**
   * checkPull has the pull request checked because a person asked for it, and
   * fails with the reason when there is no result (ADR 0126). It reads the head
   * that GitHub names now, which the clone need not have. The caller syncs.
   */
  async checkPull(dir: string, id: string, pr: number, signal: AbortSignal, answers?: () => void): Promise<{ to: "checked" | "stopped" } | AtLimit> {
    const { tasks, gh: run = gh } = this.options;
    const { shortID } = await this.find(dir, id);
    const { state, headRefOid: head, baseRefName: base } = JSON.parse(await run(dir, ["pr", "view", String(pr), "--json", "state,headRefOid,baseRefName"])) as PullRequest & { baseRefName: string };
    if (state !== "OPEN") throw new Error(`pull request #${pr} is not open any more`);
    const file = join(await crewFolder(dir), shortID, "check.json");
    const fresh = (): Kept => ({ ...begin(""), about: "", text: null, anew: false, report: null });
    return this.during(file, (await readKept<Kept>(file)) ?? fresh(), answers, async (live) => {
      try {
        const over = await this.check(dir, id, pr, head, live, signal, { open: () => tasks.pullTree(dir, shortID, { number: pr, head, base }), foreign: true });
        if (over?.to === "waits") throw new Error(over.why);
        return over?.to === "limit" || over?.to === "stopped" ? over : { to: "checked" };
      } catch (e) {
        // A person starts it again, and then from the beginning.
        Object.assign(live.kept, fresh());
        await live.save();
        throw e;
      } finally {
        await tasks.dropPullTree(dir, shortID);
      }
    });
  }

  /** push sends the branch, and never forces it. It returns why a person has to look, "" when it is there. */
  private async push(dir: string, remote: string, branch: string, signal: AbortSignal): Promise<string> {
    signal.throwIfAborted();
    try {
      await git(dir, ["push", "--porcelain", remote, `refs/heads/${branch}:refs/heads/${branch}`], undefined, pushTime);
      return "";
    } catch (e) {
      if (e instanceof GitError && /^!\t\S+\t\[(rejected|remote rejected)\]/m.test(e.stdout)) return `${remote} did not take ${branch}: ${/^!\t\S+\t(.*)$/m.exec(e.stdout)![1]}; bring both together, then start the plan again`;
      throw e;
    }
  }

  /** open returns the number of the pull request of the branch, and opens it when there is none. */
  private async open(dir: string, id: string, branch: string, head: string, live: Live<Kept>, signal: AbortSignal): Promise<number | Reviewed> {
    const run = this.options.gh ?? gh;
    const { kept, save } = live;
    const all = JSON.parse(await run(dir, ["pr", "list", "--head", branch, "--state", "all", "--limit", "20", "--json", "number,state,headRefOid"])) as PullRequest[];
    const found = all.find((one) => one.state === "OPEN") ?? all.find((one) => one.state === "MERGED" && one.headRefOid === head);
    if (found) return found.number;
    const closed = all.find((one) => one.state === "CLOSED");
    if (closed && !kept.anew) return this.waits(live, `the pull request #${closed.number} of ${branch} was closed; reopen it, or start the plan again for a new one`);
    if (!kept.text) {
      const over = await this.write(dir, id, live, signal);
      if (over) return over;
    }
    if (signal.aborted) return { to: "stopped" };
    const { title, body } = kept.text!;
    const said = await run(dir, ["pr", "create", "--head", branch, "--title", title, "--body-file", "-"], body);
    const number = Number(/\/pull\/(\d+)/.exec(said)?.[1]);
    if (!number) throw new Error(`gh pr create did not say which pull request it opened: ${said.trim()}`);
    [kept.text, kept.anew] = [null, false];
    await save();
    return number;
  }

  /** write has an agent write the title and the body. */
  private async write(dir: string, id: string, live: Live<Kept>, signal: AbortSignal): Promise<Reviewed | null> {
    const { reader } = this.options;
    const { plan, shortID } = await this.find(dir, id);
    const { kept, save } = live;
    return this.session(dir, id, live, "pull-request", "pull-request", prompts.author, () => kept.text !== null, signal, async (tree) => ({
      about: prompts.aboutPullRequest(await reader.plan(dir, id), await reader.handoffs(dir, plan), await reader.reviews(dir, plan)),
      tools: [
        changeTool(tree.path, tree.base, tree.head),
        define("write_pull_request", "The title and the body of the pull request, as the last call. The app opens it.", { title: z.string().min(1).describe("One line"), body: z.string().min(1).describe("Markdown") }, async ({ title, body }) => {
          if (/[\r\n]/.test(title.trim()) || !title.trim() || !body.trim()) throw new Error("the title is one line, and the body has a text");
          const names = new RegExp(`^Plan: ${shortID}\\s*$`, "m").test(body);
          kept.text = { title: title.trim(), body: names ? body : `${body.trimEnd()}\n\nPlan: ${shortID}\n` };
          await save();
          return "Written. End your turn now.";
        }),
      ],
    }));
  }

  /** check has an agent judge the pull request by the plan, unless one did for this head and this plan.md. One by hand reads it in the place byHand, and the caller syncs. */
  private async check(dir: string, id: string, pr: number, head: string, live: Live<Kept>, signal: AbortSignal, byHand?: Place): Promise<Reviewed | null> {
    const { reader, writer, tasks } = this.options;
    const { plan } = await this.find(dir, id);
    const known = (await reader.checks(dir, plan)).findLast((one) => one.pr === pr);
    if (known?.head === head && known.planBlob === plan.planBlob) return null;
    let found: Pick<NewPlanCheck, "criteria" | "outOfScope" | "summary" | "base"> | null = null;
    const over = await this.session(dir, id, live, `check ${pr} ${head} ${plan.planBlob}`, "plan-check", prompts.checker, () => found !== null, signal, async (tree) => ({
      about: prompts.aboutCheck(await reader.plan(dir, id), await reader.handoffs(dir, plan), pr),
      tools: [
        changeTool(tree.path, tree.base, tree.head),
        define(
          "report_check",
          "The result, as the last call. Every acceptance criterion of plan.md once, and no other.",
          {
            criteria: z.record(z.string(), z.enum(statuses)).describe("Such as {\"AC-1\": \"met\"}"),
            out_of_scope: z.array(z.string().min(1)).default([]).describe("One short sentence for each change that the plan does not call for, with its file"),
            summary: z.string().min(1).describe("Markdown: the counts, a table of each criterion with its status and the reason, then what is out of scope"),
          },
          async ({ criteria, out_of_scope: outOfScope, summary }) => {
            found = { criteria: matching(plan.plan ?? "", criteria), outOfScope, summary, base: tree.base };
            return "Reported. End your turn now.";
          },
        ),
      ],
    }), byHand);
    if (over) return over;
    await writer.check(dir, id, { agent: harness, pr, head, planBlob: plan.planBlob, ...found! });
    if (!byHand) await tasks.share(dir);
    return null;
  }

  /**
   * session runs an agent that only reads until it called its last tool. It
   * returns why the work ends here, null when done says it goes on.
   */
  private async session(
    dir: string,
    id: string,
    live: Live<Kept>,
    about: string,
    role: "pull-request" | "plan-check",
    instructions: string,
    done: () => boolean,
    signal: AbortSignal,
    make: (tree: { path: string; base: string; head: string }) => Promise<{ about: string; tools: Tool[] }>,
    place: Place = this.ofBranch(dir, id),
  ): Promise<Reviewed | null> {
    const { kept, save } = live;
    const { model } = (await this.settings(dir)).config;
    if (kept.about !== about || kept.model !== model) Object.assign(kept, begin(model), { about });
    await save();
    const { shortID } = await this.find(dir, id);
    const tree = await place.open();
    const { about: whole, tools } = await make(tree);
    const folder = await folderOf(dir);
    for (let begins = kept.session ? prompts.goOnReading : ""; !done(); begins = prompts.sendBackReading) {
      if (signal.aborted) return { to: "stopped" };
      const ended = await this.turn(live, "", {
        dir,
        gate: { mark: `${shortID}/${role}`, root: tree.path, folder, ours: true },
        role,
        usage: { plan: shortID },
        reads: true,
        foreign: place.foreign,
        instructions,
        tools,
        begins,
        whole: async (prompt) => [whole, prompt].filter(Boolean).join("\n\n"),
        forget: () => {},
        signal,
      });
      if (done()) break;
      const over = await this.over(dir, live, ended, signal);
      if (over) return over;
      if (kept.sentBack) return this.waits(live, `${role === "plan-check" ? "the plan check" : "the text of the pull request"} ended without a result`);
      kept.sentBack = true;
      await save();
    }
    kept.session = "";
    await save();
    await place.drop?.();
    return null;
  }

  /** ofBranch is the worktree of the local branch of the plan. */
  private ofBranch(dir: string, id: string): Place {
    const { tasks } = this.options;
    let drop = async () => {};
    return {
      open: async () => {
        const { worktree, base, head } = await tasks.reviewTree(dir, id);
        drop = () => tasks.dropReview(dir, worktree);
        return { path: worktree.path, base, head };
      },
      drop: () => drop(),
    };
  }

  private async over(dir: string, live: Live<Kept>, ended: Ended, signal: AbortSignal): Promise<Reviewed | null> {
    if (signal.aborted) return { to: "stopped" };
    const limit = await this.refused(dir, live, ended);
    if (limit) return limit;
    if (live.kept.stopped) {
      const { why } = live.kept;
      [live.kept.stopped, live.kept.why] = ["", ""];
      return this.waits(live, why);
    }
    if (ended.error) throw new Error(ended.error); // the Runner tries again after a while
    return null;
  }

  private async waits({ kept, save }: Live<Kept>, why: string): Promise<Standing> {
    kept.report = { id: ids(Date.now())(), text: why };
    await save();
    return { to: "waits", why };
  }

  private async settings(dir: string) {
    const top = await this.options.reader.top(dir);
    return { top, config: await readConfig(top) };
  }

  private async find(dir: string, id: string) {
    const { reader } = this.options;
    const clone = await reader.read(dir);
    const plan = reader.resolve(clone, id);
    const shortID = reader.shortID(clone, plan);
    return { plan, shortID, file: join(await crewFolder(dir), shortID, "pull-request.json") };
  }
}
