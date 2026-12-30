// A Crewmate does one Task: a session of its own, in a worktree of its own, that
// runs commands and writes files behind the gate (ADR 0055 and 0058 of
// admSla99/BeforeCode). What it leaves is merged, or it waits with all it has.
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { define, harness, type Tool } from "../agent/tools";
import type { Session } from "../gate/gate";
import { folderOf } from "../agent/role";
import { readKept, writeKept } from "../kept";
import { tasksOf } from "../plans/actions";
import { readConfig } from "../plans/config";
import { samePerson } from "../plans/format";
import { author } from "../plans/git";
import { rigorOf } from "../plans/review";
import { ids, timeOf } from "../plans/ulid";
import { checkOptions, type PlanWriter } from "../plans/writer";
import type { Report as Work, Taken, Tasks } from "../tasks/task";
import * as prompts from "./prompts";
import { begin, checkTool, crewFolder, Worker, type AtLimit, type KeptWorker, type Live, type Speaker, type WorkerOptions } from "./worker";

export type { Speaker } from "./worker";

const me = { name: harness };

/** Report is why a Crewmate waits: for help, or for a decision of the plan author. */
export type Report = { kind: "stuck"; text: string } | { kind: "decision"; text: string; options: string[]; recommended: string };

/**
 * Outcome is how the work ended. "held" is a finished Task whose merge waits
 * for the checkout at by. With "stuck", "decision" and "stopped" the Task is
 * still held, and work goes on in the same session. With "limit" it is too, and
 * the limit of the subscription is used up until resets, in ms, 0 when that is
 * not known.
 */
export type Outcome = { to: "merged" } | { to: "held"; by: string; taken: Taken } | { to: "waits"; report: Report } | { to: "stopped" } | AtLimit;

/** What the clone keeps of a Crewmate while its Task is held. */
interface Kept extends KeptWorker {
  /** The Claim, "" from before it is made until it is shared. */
  claim: string;
  /** When the Claim was about to be made, in ms. */
  began: number;
  /** The last merge that conflicted, and a ULID of that moment. */
  conflict: { files: string[]; since: string } | null;
  report: Report | null;
  /** The work that it reported done and that is not merged yet. */
  done: Work | null;
}

/**
 * State says what is with the Crewmate of a Task: "no" when this clone holds the
 * Task for none, "yes" when it goes on, "waits" with a report, "helped" with one
 * after a help of the First mate, "stopped" by a person, at its "cost" limit, or
 * without credits ("spend").
 */
export type State = "no" | "yes" | "waits" | "helped" | "stopped" | "cost" | "spend";

export interface CrewOptions extends WorkerOptions {
  writer: PlanWriter;
  tasks: Tasks;
}

export class Crew extends Worker<Kept> {
  constructor(private readonly options: CrewOptions) {
    super(options);
  }

  /**
   * work does the Task until it is merged or waits, or signal is aborted. It
   * goes on where the Crewmate of this clone left off, with the words that were
   * said to it. answers is called once Claude Code answers.
   */
  async work(dir: string, id: string, task: string, signal: AbortSignal, answers?: () => void): Promise<Outcome> {
    const { taken, kept, file } = await this.take(dir, id, task);
    return this.during(file, kept, answers, (live) => this.go(taken, live, file, signal));
  }

  private async go(taken: Taken, live: Live<Kept>, file: string, signal: AbortSignal): Promise<Outcome> {
    const { tasks } = this.options;
    const { task } = taken;
    const { kept, save } = live;
    // Its session may not have read of the conflict before it was stopped.
    const conflict = kept.conflict ? `\n\n${prompts.conflict(task, taken.worktree.planBranch, kept.conflict.files)}` : "";
    const told = (await this.unread(file)).length > 0;
    let next = !kept.session ? "" : told ? conflict.trim() : prompts.goOn(task) + conflict;
    kept.report = null;
    // The app ended while this work was merged: that goes on without a turn.
    let again = kept.done !== null;
    await save();

    for (;;) {
      let report: Report | null = null;
      /** The session ended with an error, and would again with the words. */
      let failed = false;
      let limit: AtLimit | null = null;
      if (signal.aborted) return { to: "stopped" };
      if (!kept.done) {
        const { ended, done, waits } = await this.taskTurn(taken, live, next, signal);
        kept.done = done;
        report = waits;
        const refused = !report && !done && !signal.aborted && !!ended.refused;
        if (refused) limit = await this.refused(taken.dir, live, ended);
        failed = !report && !done && !!ended.error && !signal.aborted && !limit && kept.stopped !== "cost";
        if (failed && !refused) report = { kind: "stuck", text: `The session ended with an error: ${ended.error}` };
        // Also when it was stopped, so that what it reported is not lost.
        kept.report = report;
        await save();
        if (report || done) await this.reported(file, report?.kind ?? "done", report?.text ?? done!.note);
      }
      if (signal.aborted) return { to: "stopped" };
      if (limit) return limit;
      // Words that no session read come first. From here on a merge takes none.
      const goesOn = await this.settle(live, failed, async (words) => {
        if (!words) live.merging = !report;
        else {
          [kept.done, kept.report] = [null, null];
          await save();
        }
      });
      if (goesOn === "stopped") return { to: "stopped" };
      if (goesOn) {
        next = "";
        continue;
      }
      if (!report) {
        const since = kept.conflict?.since;
        const { done } = kept;
        const finished = done ? await tasks.finish(taken, { ...done, since, again, agent: harness, model: kept.model }) : { to: "left" as const, why: "the turn ended without a report" };
        kept.done = null;
        again = live.merging = false;
        if (finished.to === "merged" || finished.to === "held") {
          await rm(file, { force: true });
          return finished.to === "held" ? { ...finished, taken } : finished;
        }
        if (finished.to === "conflict") {
          const before = kept.conflict !== null;
          kept.conflict = { files: finished.files, since: ids(Date.now(), kept.conflict?.since)() };
          if (!before) next = prompts.conflict(task, taken.worktree.planBranch, finished.files);
          else report = { kind: "stuck", text: `The work conflicts again with ${taken.worktree.planBranch} in ${finished.files.join(", ")}.` };
        } else if (!kept.sentBack) {
          kept.sentBack = true;
          next = prompts.sendBack(finished.why);
        } else report = { kind: "stuck", text: `Nothing was merged: ${finished.why}.` };
        if (report) await this.reported(file, report.kind, report.text);
      }
      kept.report = report;
      await save();
      if (report) return { to: "waits", report };
    }
  }

  /**
   * giveBack releases the Task of a Crewmate that waits, with its report as the
   * Handoff. A decision is asked of the plan author, and the Task is Blocked
   * until they answer. The worktree stays for the next session.
   */
  async giveBack(dir: string, id: string, task: string): Promise<void> {
    const { shortID, plan, file } = await this.find(dir, id, task);
    const kept = await readKept<Kept>(file);
    if (!kept?.report) throw new Error(`no Crewmate waits with ${task} of ${shortID}`);
    const { kind, text } = kept.report;
    const question = kept.report.kind === "decision" ? { body: text, options: kept.report.options, recommended: kept.report.recommended } : undefined;
    const note = kind === "decision" ? `It needs a decision of the plan author: ${text.split("\n", 1)[0]}` : text;
    await this.options.tasks.release({ dir, plan, task }, { note, question, agent: harness, model: kept.model });
    await rm(file, { force: true });
  }

  /** reported keeps a report in the log, which stays when the Task is merged. */
  private reported(file: string, kind: string, text: string): Promise<void> {
    return this.note(file, { kind: "note", text: `Reports ${kind}: ${text}`, report: { id: ids(Date.now())(), kind, text } });
  }

  /** say says something to the Crewmate of a Task, or to its next one, and returns the ID of the words. */
  async say(dir: string, id: string, task: string, text: string, by: Speaker): Promise<string> {
    const { shortID, status, file } = await this.find(dir, id, task);
    return this.tell(dir, file, `${task} of ${shortID}`, prompts.taskRule(task), text, by, () => {
      const merging = this.live.get(file)?.merging;
      return merging || status?.state === "completed" ? `${task} of ${shortID} is finished and its work is ${merging ? "being merged" : "completed"}, so it takes no words; a different wish is an edit of the plan` : "";
    });
  }

  /** stop has the Crewmate stay stopped with all it has, until words come. Who runs its session ends that then. */
  async stop(dir: string, id: string, task: string, by: Speaker): Promise<void> {
    const { shortID, file } = await this.find(dir, id, task);
    await this.halt(file, `${task} of ${shortID}`, by, () => this.state(dir, id, task));
  }

  /**
   * allow lets the Crewmate cost so many dollars more, or its limit once more,
   * counted from what it cost. It is for the developer alone.
   */
  async allow(dir: string, id: string, task: string, more = 0): Promise<void> {
    const { shortID, file } = await this.find(dir, id, task);
    await this.pay(dir, file, `${task} of ${shortID}`, more);
  }

  /** stoppedBy is who stopped the Crewmate, "" when nobody did: a person, or "cost" or "spend". */
  async stoppedBy(dir: string, id: string, task: string): Promise<string> {
    return (await readKept<Kept>((await this.find(dir, id, task)).file))?.stopped ?? "";
  }

  /** why says why a Crewmate is stopped that no person stopped. */
  async why(dir: string, id: string, task: string): Promise<string> {
    return (await readKept<Kept>((await this.find(dir, id, task)).file))?.why ?? "";
  }

  /** told says whether words wait for the Crewmate of the Task. */
  async told(dir: string, id: string, task: string): Promise<boolean> {
    return this.fresh((await this.find(dir, id, task)).file);
  }

  /** state says what is with the Crewmate of the Task. Words make one go on that waits or is stopped. */
  async state(dir: string, id: string, task: string): Promise<State> {
    const { status, file } = await this.find(dir, id, task);
    const kept = await readKept<Kept>(file);
    if (!kept || status?.state !== "claimed" || !(kept.claim ? kept.claim === status.claim : await this.unshared(dir, kept, status))) return "no";
    if (kept.stopped === "cost") return "cost"; // words that wait do not pay
    if ((!kept.stopped && !kept.report) || (await this.fresh(file))) return "yes";
    if (kept.stopped === "spend") return "spend";
    return kept.stopped ? "stopped" : kept.helped ? "helped" : "waits";
  }

  /** unshared says whether the Claim is one that this clone made just before the app ended. */
  private async unshared(dir: string, kept: Kept, { claim, holder }: { claim: string; holder: { email: string } }): Promise<boolean> {
    return !kept.claim && timeOf(claim) >= kept.began && samePerson(holder.email, (await author(dir)).email);
  }

  /** find is the plan, what became of the Task, and the file that the clone keeps of its Crewmate. */
  private async find(dir: string, id: string, task: string) {
    const { reader } = this.options;
    const clone = await reader.read(dir);
    const plan = reader.resolve(clone, id);
    const shortID = reader.shortID(clone, plan);
    const status = tasksOf(plan.status, plan.plan).find((one) => one.id === task);
    return { plan: plan.id, shortID, status, file: join(await crewFolder(dir), shortID, `${task}.json`) };
  }

  /** take takes up the Task that this clone holds for its Crewmate, or claims it. */
  private async take(dir: string, id: string, task: string): Promise<{ taken: Taken; kept: Kept; file: string }> {
    const { tasks, reader } = this.options;
    const { plan, status, file } = await this.find(dir, id, task);
    const known = await readKept<Kept>(file);
    if (known && status?.state === "claimed" && status.claim === known.claim) return { taken: await tasks.held(dir, plan, task, known.claim), kept: known, file };
    const { model } = await readConfig(await reader.top(dir));
    const claimed = known && status?.state === "claimed" && (await this.unshared(dir, known, status)) ? status.claim : "";
    const kept: Kept = { ...begin(model), claim: "", began: claimed ? known!.began : Date.now(), conflict: null, report: null, done: null };
    // First, so that a Claim is known as that of this app whenever it ends.
    await writeKept(file, kept);
    try {
      const taken = await tasks.take(dir, plan, task, harness, claimed);
      return { taken, kept: { ...kept, claim: taken.claim }, file };
    } catch (e) {
      if ((await this.state(dir, id, task)) === "no") await rm(file, { force: true });
      throw e;
    }
  }

  /** taskTurn runs one turn of the session and returns its last report. */
  private async taskTurn(taken: Taken, live: Live<Kept>, begins: string, signal: AbortSignal) {
    const { reader } = this.options;
    const { kept } = live;
    const { dir, plan, shortID, task, worktree } = taken;
    let done: Work | null = null;
    let waits: Report | null = null;
    const gate: Session = { mark: `${shortID}/${task}`, root: worktree.path, folder: await folderOf(dir), ours: true };
    const ended = await this.turn(live, prompts.taskRule(task), {
      dir,
      gate,
      role: "task",
      usage: { plan: shortID, task },
      instructions: prompts.crewmate,
      tools: this.tools(taken, kept, gate, signal, (work, report) => ([done, waits] = [work, report])),
      begins,
      whole: async (prompt) => {
        const [clone, detail] = [await reader.read(dir), await reader.plan(dir, plan)];
        const rigor = rigorOf(detail.intent, (await readConfig(await reader.top(dir))).rigor);
        const about = prompts.aboutTask(detail, taken, await reader.handoffs(dir, reader.resolve(clone, plan)), rigor);
        // A session that is gone had been told of the conflict.
        const again = kept.conflict && !prompt.includes("git merge") ? prompts.conflict(task, worktree.planBranch, kept.conflict.files) : "";
        return [about, again, prompt].filter(Boolean).join("\n\n");
      },
      forget: () => (done = waits = null),
      signal,
    });
    return { ended, done: done as Work | null, waits: waits as Report | null };
  }

  private tools(taken: Taken, kept: Kept, gate: Session, signal: AbortSignal, report: (work: Work | null, waits: Report | null) => void): Tool[] {
    const { tasks, writer } = this.options;
    const { dir, plan } = taken;
    const ended = "Reported. End your turn now.";
    return [
      checkTool(gate, taken.evidence, taken.claim, signal),
      define("note_departure", "Tell the plan author that the work departs from plan.md, and why. You go on without an answer.", { ref: z.string().default("plan.md").describe("The part of the plan, such as plan.md#AC-2"), text: z.string() }, async ({ ref, text }) => {
        const { author } = await this.options.reader.plan(dir, plan);
        await writer.say(dir, plan, { ref, body: text, to: [author.email], beside: true }, me);
        return "Noted. Go on.";
      }),
      define(
        "report_done",
        "Your Task is finished and committed: the app merges it. With something missing it says what, and nothing is reported.",
        {
          note: z.string().describe("The Handoff, in Markdown"),
          unchecked: z.array(z.string()).default([]).describe("Claims about your work that you did not check"),
          not_done: z.array(z.string()).default([]).describe("What the Task leaves undone"),
          no_checks: z.string().default("").describe("Only when no check can run: why"),
        },
        async ({ note, unchecked, not_done: notDone, no_checks: noChecks }) => {
          const work = { note, unchecked, notDone, noChecks };
          const why = await tasks.missing(taken, { ...work, since: kept.conflict?.since });
          if (why) throw new Error(`nothing was reported: ${why}`);
          report(work, null);
          return ended;
        },
      ),
      define("report_stuck", "You cannot go on. Say what fails and what you tried.", { text: z.string().min(1) }, async ({ text }) => {
        report(null, { kind: "stuck", text });
        return ended;
      }),
      define(
        "report_decision",
        "Only a person can decide. Ask the plan author one Question.",
        { question: z.string().min(1), options: z.array(z.string()).default([]).describe("2 to 5 likely answers, each one line"), recommended: z.string().default("").describe("One of the options, word for word") },
        async ({ question, options, recommended }) => {
          checkOptions(options, recommended);
          report(null, { kind: "decision", text: question, options, recommended });
          return ended;
        },
      ),
    ];
  }
}
