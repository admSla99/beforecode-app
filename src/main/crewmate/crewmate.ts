// A Crewmate does one Task: a session of its own, in a worktree of its own, that
// runs commands and writes files behind the gate (ADR 0055 and 0058 of
// admSla99/BeforeCode). What it leaves is merged, or it waits with all it has.
import { appendFile, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { folderOf, readRole, recordUsage } from "../agent/role";
import { runSession, type Ended, type Step } from "../agent/session";
import { define, harness, type Tool } from "../agent/tools";
import type { Bfc } from "../bfc";
import { judge, type Session } from "../gate/gate";
import { placeIn } from "../gate/paths";
import { tasksOf } from "../plans/actions";
import { readConfig } from "../plans/config";
import type { PlanReader } from "../plans/reader";
import { ids } from "../plans/ulid";
import { checkOptions, type PlanWriter } from "../plans/writer";
import { record, run } from "../tasks/evidence";
import type { Report as Work, Taken, Tasks } from "../tasks/task";
import * as prompts from "./prompts";

/** How long one check may take, in ms. */
const checkTime = 30 * 60_000;

const me = { name: harness };

/** Report is why a Crewmate waits: for help, or for a decision of the plan author. */
export type Report = { kind: "stuck"; text: string } | { kind: "decision"; text: string; options: string[]; recommended: string };

/**
 * Outcome is how the work ended. "held" is a finished Task whose merge waits
 * for the checkout at by. With "stuck", "decision" and "stopped" the Task is
 * still held, and work goes on in the same session.
 */
export type Outcome = { to: "merged" } | { to: "held"; by: string; taken: Taken } | { to: "waits"; report: Report } | { to: "stopped" };

/** What the clone keeps of a Crewmate while its Task is held. */
interface Kept {
  claim: string;
  model: string;
  session: string;
  /** It got its one more turn for something that was missing. */
  sentBack: boolean;
  /** The last merge that conflicted, and a ULID of that moment. */
  conflict: { files: string[]; since: string } | null;
  report: Report | null;
}

export interface CrewOptions {
  bfc: Bfc;
  reader: PlanReader;
  writer: PlanWriter;
  tasks: Tasks;
  /** Runs the session; a test gives its own. */
  run?: typeof runSession;
}

export class Crew {
  constructor(private readonly options: CrewOptions) {}

  /**
   * work does the Task until it is merged or waits, or signal is aborted. It
   * goes on where the Crewmate of this clone left off. words is what somebody
   * says to it.
   */
  async work(dir: string, id: string, task: string, signal: AbortSignal, words = ""): Promise<Outcome> {
    const { tasks } = this.options;
    const { taken, kept, file } = await this.take(dir, id, task);
    const save = () => writeFile(file, JSON.stringify(kept));
    let next = words ? prompts.said(words) : kept.session ? prompts.goOn(task) : "";
    kept.report = null;
    await save();

    for (;;) {
      const { ended, done, waits } = await this.turn(taken, kept, next, signal, save);
      if (signal.aborted) return { to: "stopped" };
      let report = waits;
      if (!report && !done && ended.error) report = { kind: "stuck", text: `The session ended with an error: ${ended.error}` };
      if (!report) {
        const since = kept.conflict?.since;
        const finished = done ? await tasks.finish(taken, { ...done, since, agent: harness, model: kept.model }) : { to: "left" as const, why: "the turn ended without a report" };
        if (finished.to === "merged" || finished.to === "held") {
          await rm(file, { force: true });
          return finished.to === "held" ? { ...finished, taken } : finished;
        }
        if (finished.to === "conflict") {
          const again = kept.conflict !== null;
          kept.conflict = { files: finished.files, since: ids(Date.now(), kept.conflict?.since)() };
          if (!again) next = prompts.conflict(task, taken.worktree.planBranch, finished.files);
          else report = { kind: "stuck", text: `The work conflicts again with ${taken.worktree.planBranch} in ${finished.files.join(", ")}.` };
        } else if (!kept.sentBack) {
          kept.sentBack = true;
          next = prompts.sendBack(finished.why);
        } else report = { kind: "stuck", text: `Nothing was merged: ${finished.why}.` };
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
    const kept = await this.read(file);
    if (!kept?.report) throw new Error(`no Crewmate waits with ${task} of ${shortID}`);
    const { kind, text } = kept.report;
    const question = kept.report.kind === "decision" ? { body: text, options: kept.report.options, recommended: kept.report.recommended } : undefined;
    const note = kind === "decision" ? `It needs a decision of the plan author: ${text.split("\n", 1)[0]}` : text;
    await this.options.tasks.release({ dir, plan, task }, { note, question, agent: harness, model: kept.model });
    await rm(file, { force: true });
  }

  /** find is the plan, what became of the Task, and the file that the clone keeps of its Crewmate. */
  private async find(dir: string, id: string, task: string) {
    const { reader } = this.options;
    const clone = await reader.read(dir);
    const plan = reader.resolve(clone, id);
    const shortID = reader.shortID(clone, plan);
    const status = tasksOf(plan.status, plan.plan).find((one) => one.id === task);
    return { plan: plan.id, shortID, status, file: join(await folderOf(dir), "crew", shortID, `${task}.json`) };
  }

  private async read(file: string): Promise<Kept | null> {
    return readFile(file, "utf8").then((text) => JSON.parse(text) as Kept, () => null);
  }

  /** take takes up the Task that this clone holds for its Crewmate, or claims it. */
  private async take(dir: string, id: string, task: string): Promise<{ taken: Taken; kept: Kept; file: string }> {
    const { tasks, reader } = this.options;
    const { plan, status, file } = await this.find(dir, id, task);
    const known = await this.read(file);
    if (known && status?.state === "claimed" && status.claim === known.claim) return { taken: await tasks.held(dir, plan, task, known.claim), kept: known, file };
    const { model } = await readConfig(await reader.top(dir));
    const taken = await tasks.take(dir, plan, task, harness);
    await mkdir(join(file, ".."), { recursive: true });
    return { taken, kept: { claim: taken.claim, model, session: "", sentBack: false, conflict: null, report: null }, file };
  }

  /** turn runs one turn of the session, or of a new one when there is none any more, and returns the last report. */
  private async turn(taken: Taken, kept: Kept, prompt: string, signal: AbortSignal, save: () => Promise<void>) {
    const { bfc, reader } = this.options;
    const { dir, plan, shortID, task, worktree } = taken;
    let done: Work | null = null;
    let waits: Report | null = null;
    const folder = await folderOf(dir);
    const gate: Session = { mark: `${shortID}/${task}`, root: worktree.path, folder, ours: true };
    const tools = this.tools(taken, kept, gate, signal, (work, report) => ([done, waits] = [work, report]));
    const [config, settings] = [await readConfig(await reader.top(dir)), await readRole(bfc, dir, worktree.path, "task")];
    const log = join(folder, "crew", shortID, `${task}.log`);
    let writing: Promise<void> = Promise.resolve();
    const onStep = (step: Step) => (writing = writing.then(() => appendFile(log, JSON.stringify({ at: new Date().toISOString(), ...step }) + "\n")).catch(() => {}));

    const once = async (session: string, text: string): Promise<Ended> => {
      const began = Date.now();
      const ended = await (this.options.run ?? runSession)({
        dir: worktree.path,
        mark: gate.mark,
        instructions: prompts.crewmate,
        claude: config.claude,
        model: kept.model,
        effort: settings.effort,
        extra: settings.tools,
        tools,
        prompt: text + settings.skills,
        session,
        signal,
        judge: (tool, input, cwd) => this.judge(gate, tool, input, cwd),
        onStep,
      });
      await writing;
      await recordUsage(folder, "task", shortID, began, ended, task);
      if (ended.session && ended.session !== kept.session) {
        kept.session = ended.session;
        await save();
      }
      return ended;
    };
    const whole = async () => {
      const [clone, detail] = [await reader.read(dir), await reader.plan(dir, plan)];
      const about = prompts.aboutTask(detail, taken, await reader.handoffs(dir, reader.resolve(clone, plan)));
      // A session that is gone had been told of the conflict.
      const again = kept.conflict && !prompt.includes("git merge") ? prompts.conflict(task, worktree.planBranch, kept.conflict.files) : "";
      return [about, again, prompt].filter(Boolean).join("\n\n");
    };
    let ended = await once(kept.session, kept.session ? prompt : await whole());
    if (kept.session && !ended.stopped && /no conversation found/i.test(ended.error)) {
      kept.session = "";
      ended = await once("", await whole());
    }
    return { ended, done: done as Work | null, waits: waits as Report | null };
  }

  /** judge says why the session may not use a tool that runs commands or writes files, "" when it may. */
  private async judge(gate: Session, tool: string, input: Record<string, unknown>, cwd: string): Promise<string> {
    if (tool === "Bash") {
      const { allow, reason } = await judge(gate, String(input.command ?? ""), cwd);
      return allow ? "" : `${reason}. Do not reach the same effect another way, with another command, option or path. If you cannot go on without it, call report_stuck and name this command and the reason.`;
    }
    const path = String(input.file_path ?? "");
    const place = path && placeIn(gate.root, cwd, path);
    if (!place) return `${path || "the file"} is outside the worktree ${gate.root} that you work in`;
    return /(^|\/)\.git(\/|$)/i.test(place) ? `${path} belongs to git` : "";
  }

  private tools(taken: Taken, kept: Kept, gate: Session, signal: AbortSignal, report: (work: Work | null, waits: Report | null) => void): Tool[] {
    const { tasks, writer } = this.options;
    const { dir, plan, worktree } = taken;
    const ended = "Reported. End your turn now.";
    return [
      define(
        "run_check",
        "Run a check of your Task, such as its tests, and record what came out as Evidence. The command runs in your worktree, in bash. Its exit status decides: passed or failed.",
        { command: z.string(), rejects: z.boolean().default(false).describe("The check runs against code that a new test should reject: it passes when the command fails") },
        async ({ command, rejects }) => {
          const refusal = await this.judge(gate, "Bash", { command }, worktree.path);
          if (refusal) throw new Error(refusal);
          const reading = await run({ dir: worktree.path, command, rejects, signal, timeout: checkTime });
          await record(taken.evidence, taken.claim, reading);
          return `${reading.result}${rejects ? " (rejects)" : ""}\n\n${reading.output}`;
        },
      ),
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
