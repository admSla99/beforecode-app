// A Crewmate does one Task: a session of its own, in a worktree of its own, that
// runs commands and writes files behind the gate (ADR 0055 and 0058 of
// admSla99/BeforeCode). What it leaves is merged, or it waits with all it has.
import { randomUUID } from "node:crypto";
import { appendFile, mkdir, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { z } from "zod";
import { folderOf, readLimits, readRole, recordUsage } from "../agent/role";
import { runSession, type Ended, type Step } from "../agent/session";
import { define, harness, type Tool } from "../agent/tools";
import type { Bfc } from "../bfc";
import { judge, type Session } from "../gate/gate";
import { placeIn } from "../gate/paths";
import { readKept, writeKept } from "../kept";
import { Lock } from "../loop";
import { tasksOf } from "../plans/actions";
import { readConfig } from "../plans/config";
import { samePerson } from "../plans/format";
import { author } from "../plans/git";
import type { PlanReader } from "../plans/reader";
import { ids, timeOf } from "../plans/ulid";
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
 * still held, and work goes on in the same session. With "limit" it is too, and
 * the limit of the subscription is used up until resets, in ms, 0 when that is
 * not known.
 */
export type Outcome = { to: "merged" } | { to: "held"; by: string; taken: Taken } | { to: "waits"; report: Report } | { to: "stopped" } | { to: "limit"; resets: number; message: string };

/** What the clone keeps of a Crewmate while its Task is held. */
interface Kept {
  /** The Claim, "" from before it is made until it is shared. */
  claim: string;
  /** When the Claim was about to be made, in ms. */
  began: number;
  model: string;
  session: string;
  /** It got its one more turn for something that was missing. */
  sentBack: boolean;
  /** The last merge that conflicted, and a ULID of that moment. */
  conflict: { files: string[]; since: string } | null;
  report: Report | null;
  /** The work that it reported done and that is not merged yet. */
  done: Work | null;
  /**
   * Who stopped it, "" when nobody did: a person, its cost limit, or credits that
   * are used up (spend). Words start it again, and after its cost limit allow does.
   */
  stopped: Speaker | "cost" | "spend" | "";
  /** Why, when no person stopped it. */
  why: string;
  /** The First mate helped it since the Claim, or since the developer said something. */
  helped: boolean;
}

/** Who says something to a Crewmate, or stops it. */
export type Speaker = "developer" | "firstmate";

/** Said are words that no session read yet. */
interface Said {
  id: string;
  by: Speaker;
  text: string;
  /** A session with them failed: they wait for one that something else starts. */
  tried?: boolean;
}

/** Cost is what a Crewmate cost over all its sessions and Claims, in dollars, and what the developer allowed on top of the limit. */
interface Cost {
  spent: number;
  allowed: number;
}

/** Live is a Crewmate at work. */
interface Live {
  kept: Kept;
  save: () => Promise<void>;
  /** Says words to the session that runs, null between two. It returns false when that takes none. */
  say: ((words: { id: string; text: string }) => boolean) | null;
  /** The words that the running session got. */
  given: Set<string>;
  /** Its work is being merged, so it takes no words. */
  merging: boolean;
  /** Hears when Claude Code answered: the limit of the subscription does not refuse it. */
  answers?: () => void;
}

/**
 * State says what is with the Crewmate of a Task: "no" when this clone holds the
 * Task for none, "yes" when it goes on, "waits" with a report, "helped" with one
 * after a help of the First mate, "stopped" by a person, at its "cost" limit, or
 * without credits ("spend").
 */
export type State = "no" | "yes" | "waits" | "helped" | "stopped" | "cost" | "spend";

/** wordsOf is the file beside that of a Crewmate with the words that no session read yet. */
const wordsOf = (file: string) => file.replace(/\.json$/, ".words.json");

/** costOf is the file beside it with what the Crewmate cost. It outlives the Claim. */
const costOf = (file: string) => file.replace(/\.json$/, ".cost.json");

const dollars = (amount: number) => `$${amount.toFixed(amount > 0 && amount < 0.01 ? 4 : 2)}`;
/** exact takes away what adding floating-point numbers leaves. */
const exact = (amount: number) => Math.round(amount * 1e6) / 1e6;

export interface CrewOptions {
  bfc: Bfc;
  reader: PlanReader;
  writer: PlanWriter;
  tasks: Tasks;
  /** Runs the session; a test gives its own. */
  run?: typeof runSession;
}

export class Crew {
  /** The Crewmates at work, by their file. */
  private readonly live = new Map<string, Live>();
  /** One at a time for each file: words that come, and the steps after which they come too late. */
  private readonly locks = new Map<string, Lock>();

  constructor(private readonly options: CrewOptions) {}

  /**
   * work does the Task until it is merged or waits, or signal is aborted. It
   * goes on where the Crewmate of this clone left off, with the words that were
   * said to it. answers is called once Claude Code answers.
   */
  async work(dir: string, id: string, task: string, signal: AbortSignal, answers?: () => void): Promise<Outcome> {
    const { taken, kept, file } = await this.take(dir, id, task);
    const saving = new Lock();
    const live: Live = { kept, save: () => saving.run(() => writeKept(file, kept)), say: null, given: new Set(), merging: false, answers };
    this.live.set(file, live);
    try {
      return await this.go(taken, live, file, signal);
    } finally {
      this.live.delete(file);
    }
  }

  private async go(taken: Taken, live: Live, file: string, signal: AbortSignal): Promise<Outcome> {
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
      let limit: Outcome | null = null;
      if (signal.aborted) return { to: "stopped" };
      if (!kept.done) {
        const { ended, done, waits } = await this.turn(taken, live, file, next, signal);
        kept.done = done;
        report = waits;
        const refused = !report && !done && !signal.aborted ? ended.refused : undefined;
        if (refused?.by === "usage") limit = { to: "limit", resets: refused.resets, message: ended.error };
        else if (refused) [kept.stopped, kept.why] = [refused.by, refused.by === "cost" ? await this.costs(taken.dir, file) : ended.error];
        failed = !report && !done && !!ended.error && !signal.aborted && !limit && kept.stopped !== "cost";
        if (failed && !refused) report = { kind: "stuck", text: `The session ended with an error: ${ended.error}` };
        // Also when it was stopped, so that what it reported is not lost.
        kept.report = report;
        await save();
      }
      if (signal.aborted) return { to: "stopped" };
      if (limit) return limit;
      // Words that no session read come first. From here on a merge takes none.
      const goesOn = await this.alone(file, async () => {
        const unread = await this.unread(file);
        if (failed && unread.length) await writeKept(wordsOf(file), unread.map((words) => ({ ...words, tried: true })));
        if (kept.stopped) return "stopped";
        if (failed || !unread.length) {
          live.merging = !report;
          return "";
        }
        [kept.done, kept.report] = [null, null];
        await save();
        return "words";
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

  /**
   * say says something to the Crewmate of a Task. One that works reads it when
   * the command it runs ends; else the words wait for its next session, also over
   * a restart. The First mate helps one that waits only once.
   */
  async say(dir: string, id: string, task: string, text: string, by: Speaker): Promise<void> {
    if (!text.trim()) throw new Error("the text is empty");
    const { shortID, status, file } = await this.find(dir, id, task);
    const { left } = await this.budget(dir, file);
    await this.alone(file, async () => {
      const live = this.live.get(file);
      const kept = live?.kept ?? (await readKept<Kept>(file));
      if (live?.merging || status?.state === "completed") throw new Error(`${task} of ${shortID} is finished and its work is ${live?.merging ? "being merged" : "completed"}, so it takes no words; a different wish is an edit of the plan`);
      if (kept?.report && by === "firstmate" && kept.helped) throw new Error(`${task} of ${shortID} was helped once already and is stuck again; it waits for the developer`);
      if (left === 0) throw new Error(`${task} of ${shortID}: ${await this.costs(dir, file)}. It takes no words before`);
      const words = { id: randomUUID(), by, text };
      await writeKept(wordsOf(file), [...(await this.unread(file)), words]);
      if (kept) {
        if (by === "developer") kept.helped = false;
        else if (kept.report) kept.helped = true;
        [kept.stopped, kept.why] = ["", ""];
        await (live ? live.save() : writeKept(file, kept));
      }
      if (live?.say?.({ id: words.id, text: prompts.said(task, by, text) })) live.given.add(words.id);
    });
  }

  /** stop has the Crewmate stay stopped with all it has, until words come. Who runs its session ends that then. */
  async stop(dir: string, id: string, task: string, by: Speaker): Promise<void> {
    const { shortID, file } = await this.find(dir, id, task);
    await this.alone(file, async () => {
      const live = this.live.get(file);
      if (live?.merging) throw new Error(`the stop came too late: ${task} of ${shortID} has finished and its work is being merged`);
      const state = live ? "yes" : await this.state(dir, id, task);
      if (state !== "yes") throw new Error(`${task} of ${shortID} has no turn to stop${state === "stopped" ? ": it is stopped already" : ""}`);
      const kept = live?.kept ?? (await readKept<Kept>(file))!;
      kept.stopped = by;
      await (live ? live.save() : writeKept(file, kept));
    });
  }

  /**
   * allow lets the Crewmate cost so many dollars more, or its limit once more,
   * counted from what it cost. It is for the developer alone.
   */
  async allow(dir: string, id: string, task: string, more = 0): Promise<void> {
    const { shortID, file } = await this.find(dir, id, task);
    const { max, spent } = await this.budget(dir, file);
    if (!max) throw new Error(`the Crewmates of this clone have no cost limit, so ${task} of ${shortID} needs none allowed`);
    await this.alone(file, async () => {
      await writeKept(costOf(file), { spent, allowed: exact(spent + (more || max) - max) });
      const live = this.live.get(file);
      const kept = live?.kept ?? (await readKept<Kept>(file));
      if (kept?.stopped !== "cost") return;
      [kept.stopped, kept.why] = ["", ""];
      await (live ? live.save() : writeKept(file, kept));
    });
  }

  /** why says why a Crewmate is stopped that no person stopped. */
  async why(dir: string, id: string, task: string): Promise<string> {
    return (await readKept<Kept>((await this.find(dir, id, task)).file))?.why ?? "";
  }

  /** budget is what the Crewmate cost and may cost. max is 0 and left null without a limit. It fails when the settings cannot be read: then none starts. */
  private async budget(dir: string, file: string): Promise<Cost & { max: number; left: number | null }> {
    const { maxCost: max } = await readLimits(this.options.bfc, dir);
    const { spent, allowed } = (await readKept<Cost>(costOf(file))) ?? { spent: 0, allowed: 0 };
    return { spent, allowed, max, left: max ? Math.max(0, exact(max + allowed - spent)) : null };
  }

  /** costs is the sentence of a Crewmate that used its cost limit up. */
  private async costs(dir: string, file: string): Promise<string> {
    const { spent, allowed, max } = await this.budget(dir, file);
    return `it reached its cost limit (${dollars(spent)} of ${dollars(max + allowed)}), and only the developer allows more`;
  }

  /** told says whether words wait for the Crewmate of the Task. */
  async told(dir: string, id: string, task: string): Promise<boolean> {
    return this.fresh((await this.find(dir, id, task)).file);
  }

  /** fresh says whether words wait that start a session. */
  private async fresh(file: string): Promise<boolean> {
    return (await this.unread(file)).some((words) => !words.tried);
  }

  private async unread(file: string): Promise<Said[]> {
    return (await readKept<Said[]>(wordsOf(file))) ?? [];
  }

  private alone<T>(file: string, work: () => Promise<T>): Promise<T> {
    const lock = this.locks.get(file) ?? new Lock();
    this.locks.set(file, lock);
    return lock.run(work);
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
    return { plan: plan.id, shortID, status, file: join(await folderOf(dir), "crew", shortID, `${task}.json`) };
  }

  /** take takes up the Task that this clone holds for its Crewmate, or claims it. */
  private async take(dir: string, id: string, task: string): Promise<{ taken: Taken; kept: Kept; file: string }> {
    const { tasks, reader } = this.options;
    const { plan, status, file } = await this.find(dir, id, task);
    const known = await readKept<Kept>(file);
    if (known && status?.state === "claimed" && status.claim === known.claim) return { taken: await tasks.held(dir, plan, task, known.claim), kept: known, file };
    const { model } = await readConfig(await reader.top(dir));
    const claimed = known && status?.state === "claimed" && (await this.unshared(dir, known, status)) ? status.claim : "";
    const kept: Kept = { claim: "", began: claimed ? known!.began : Date.now(), model, session: "", sentBack: false, conflict: null, report: null, done: null, stopped: "", why: "", helped: false };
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

  /** turn runs one turn of the session, or of a new one when there is none any more, and returns the last report. */
  private async turn(taken: Taken, live: Live, file: string, begins: string, signal: AbortSignal) {
    const { bfc, reader } = this.options;
    const { kept, save } = live;
    const { dir, plan, shortID, task, worktree } = taken;
    let done: Work | null = null;
    let waits: Report | null = null;
    const folder = await folderOf(dir);
    const gate: Session = { mark: `${shortID}/${task}`, root: worktree.path, folder, ours: true };
    const tools = this.tools(taken, kept, gate, signal, (work, report) => ([done, waits] = [work, report]));
    const [config, settings] = [await readConfig(await reader.top(dir)), await readRole(bfc, dir, worktree.path, "task")];
    const log = join(folder, "crew", shortID, `${task}.log`);
    await mkdir(dirname(log), { recursive: true });
    let writing: Promise<unknown> = Promise.resolve();
    const write = (step: object) => (writing = writing.then(() => appendFile(log, JSON.stringify({ at: new Date().toISOString(), ...step }) + "\n")).catch(() => {}));
    /** What waits begins the turn. It counts as read once the session does something. */
    let first = await this.unread(file);
    const prompt = [begins, ...first.map((words) => prompts.said(task, words.by, words.text))].filter(Boolean).join("\n\n");
    const read = (all: Said[]) => {
      for (const { id, by, text } of all) write({ kind: "words", id, by, text });
      const known = new Set(all.map((words) => words.id));
      writing = writing.then(() => this.alone(file, async () => writeKept(wordsOf(file), (await this.unread(file)).filter((words) => !known.has(words.id))))).catch(() => {});
    };
    const begun = () => {
      if (first.length) read(first);
      first = [];
    };
    const onStep = (step: Step) => {
      live.answers?.();
      live.answers = undefined;
      begun();
      write(step);
    };
    live.given = new Set(first.map((words) => words.id));
    /** onOpen lets words in, and gives those that came since the prompt was made. */
    const onOpen = (say: (words: { id: string; text: string }) => boolean) =>
      void this.alone(file, async () => {
        live.say = say;
        for (const { id, by, text } of await this.unread(file)) if (!live.given.has(id) && say({ id, text: prompts.said(task, by, text) })) live.given.add(id);
      }).catch(() => {});
    const onRead = (id: string) => {
      begun();
      // What it reported before these words does not count.
      done = waits = null;
      writing = writing.then(async () => read((await this.unread(file)).filter((words) => words.id === id)));
    };

    const once = async (session: string, text: string): Promise<Ended> => {
      const began = Date.now();
      const { left } = await this.budget(dir, file);
      if (left === 0) return { reply: "", error: "the cost limit is used up", stopped: false, session, steps: [], usage: null, refused: { by: "cost" } };
      const ended = await (this.options.run ?? runSession)({
        dir: worktree.path,
        mark: gate.mark,
        instructions: prompts.crewmate,
        claude: config.claude,
        model: kept.model,
        effort: settings.effort,
        extra: settings.tools,
        tools,
        prompt: text + (left === null ? "" : `\n\n${prompts.costs}`) + settings.skills,
        ...(left !== null && { maxCost: left }),
        session,
        signal,
        judge: (tool, input, cwd) => this.judge(gate, tool, input, cwd),
        onStep,
        onOpen,
        onRead,
        onSession: (named) => {
          if (named === kept.session) return;
          // At once: the computer may stop before the turn ends.
          kept.session = named;
          void save().catch(() => {});
        },
      });
      live.say = null;
      if (!ended.error && !ended.stopped) begun();
      // Reading adds to what is written.
      for (let last; last !== writing; ) await (last = writing);
      const cost = ended.usage?.models.reduce((all, one) => all + one.cost_usd, 0) ?? 0;
      if (cost) await this.alone(file, async () => {
        const known = (await readKept<Cost>(costOf(file))) ?? { spent: 0, allowed: 0 };
        await writeKept(costOf(file), { ...known, spent: exact(known.spent + cost) });
      });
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
