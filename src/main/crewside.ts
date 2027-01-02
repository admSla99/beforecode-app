// What the window and the First mate see of the crewmates, and what they do with
// them. The app has the Runner behind it (ADR 0116).
import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import type { Crew, CrewCost, CrewEntry, CrewLog, Crewmate, CrewQuestion, CrewReport, Person, Steered, Work, WorkPhase, WorkPlan, WorkStep } from "@shared/types";
import { folderOf, readLimits } from "./agent/role";
import type { Crew as TaskCrew, Speaker } from "./crewmate/crewmate";
import { isID, type Asked, type Questions } from "./crewmate/question";
import { costOf, crewFolder, wordsOf, type Said } from "./crewmate/worker";
import { readKept } from "./kept";
import { tasksOf } from "./plans/actions";
import { hasWork } from "./plans/phase";
import type { PlanReader } from "./plans/reader";
import { nextRound } from "./plans/review";
import { tasksAhead } from "./runner/next";
import { waitsForCheck, type Checking, type Doing, type Runner } from "./runner/runner";

/** How long a session at work says nothing before it is marked quiet, in ms. */
const quietAfter = 20 * 60_000;

/** How much of a log is read from its end when a session opens, in bytes. */
const tail = 256 * 1024;

/** How long the lock of a runner of the old BeforeCode counts without a sign of life, in ms. */
const staleAfter = 20_000;

export interface CrewSide {
  status(dir: string): Promise<Crew>;
  /** Reads a session from the offset after on, or with -1 from its tail. */
  log(dir: string, id: string, after: number): Promise<CrewLog>;
  /** Every report of a crewmate, the oldest first. */
  reports(dir: string, id: string): Promise<CrewReport[]>;
  steer(dir: string, id: string, text: string, by: Speaker): Promise<Steered>;
  stop(dir: string, id: string, by: Speaker): Promise<void>;
  allow(dir: string, id: string, dollars: number): Promise<void>;
  /** Closes a crewmate for a question. */
  close(dir: string, id: string): Promise<void>;
  /** Goes on with all that waits at the limit of the subscription. */
  resume(dir: string): Promise<void>;
  start(dir: string, plan: string): Promise<void>;
  ask(dir: string, asked: Asked): Promise<string>;
  /** Has a pull request of the plan checked because a person asked for it. */
  check(dir: string, plan: string, pr: number): Promise<void>;
  /** The plan check by hand of a plan, null without one, and whether the app is at the pull request of the plan now. */
  checking(dir: string, shortID: string): Promise<{ byHand: Checking | null; delivers: boolean }>;
  /** The First mate did not help this crewmate. */
  leave(dir: string, id: string): Promise<void>;
  /** What changes with the work of the Runner, to compare with the last time. */
  changes(dir: string): Promise<string>;
  /** Says in the work of the plans what the Runner of the app does. unhelped are the reports that wait for the developer. */
  work(dir: string, work: Work, unhelped: string[]): Promise<Work>;
}

/** A line of a log, as worker.ts writes it. */
interface Line extends Partial<CrewEntry> {
  kind: string;
  by?: string;
  model?: string;
  report?: { id: string; kind: string; text: string };
}

/** What the log of a crewmate says of it. */
interface Told {
  size: number;
  model: string | null;
  start: string | null;
  last: string | null;
  entry: CrewEntry | null;
  reports: CrewReport[];
}

export interface AppCrewOptions {
  reader: PlanReader;
  runner: Runner;
  crew: TaskCrew;
  questions: Questions;
  now?: () => number;
}

const isQuestion = (id: string) => id.startsWith("crew-");
const firstLine = (text: string) => text.trim().split("\n", 1)[0];
const entryOf = (line: Line): CrewEntry => ({ at: line.at ?? null, kind: line.kind, text: line.text ?? "", tool: line.tool ?? "", tool_id: line.tool_id ?? "", input: line.input ?? {}, ...(line.kind === "words" && { id: line.id, from: line.by }) });

function linesOf(text: string): Line[] {
  return text.split("\n").flatMap((line) => {
    try {
      return line ? [JSON.parse(line) as Line] : [];
    } catch {
      return []; // the app ended in the middle of it
    }
  });
}

/** Who stopped a crewmate, as the window knows it: "limit" is that of its cost. */
const stoppedBy = (stopped: string) => (stopped === "cost" ? "limit" : stopped || null);

export class AppCrew implements CrewSide {
  /** What each log said, by its file, read further when it grew. */
  private readonly told = new Map<string, Told>();
  private readonly now: () => number;

  constructor(private readonly options: AppCrewOptions) {
    this.now = options.now ?? Date.now;
  }

  async status(dir: string): Promise<Crew> {
    const { reader, runner } = this.options;
    const read = await reader.read(dir);
    const [doing, limits, folder] = [await runner.doing(dir), await readLimits(dir), await crewFolder(dir)];
    const crewmates: Crewmate[] = [];
    for (const plan of read.plans.values()) {
      if (!hasWork(plan.status.state)) continue;
      const shortID = reader.shortID(read, plan);
      const run = doing.find((one) => one.shortID === shortID);
      const paused = [...plan.status.tasks.values()].some((task) => task.state === "paused");
      const ahead = paused ? tasksAhead(plan.status, plan.plan, await reader.handoffs(dir, plan), await reader.messages(dir, read, plan), "") : [];
      for (const task of tasksOf(plan.status, plan.plan)) {
        const file = join(folder, shortID, `${task.id}.json`);
        const told = await this.read(file.replace(/\.json$/, ".log"));
        const wait = run?.queued[task.id];
        if (!told && !wait && !run?.working.includes(task.id)) continue;
        const held = task.state === "claimed" ? await this.options.crew.state(dir, plan.id, task.id) : "no";
        // Somebody else took the Task after its crewmate gave it back.
        if (task.state === "claimed" && held === "no" && !run?.working.includes(task.id)) continue;
        const stopped = ["stopped", "cost", "spend"].includes(held) ? await this.options.crew.stoppedBy(dir, plan.id, task.id) : "";
        const state = run?.working.includes(task.id)
          ? "working"
          : wait
            ? "queued"
            : task.state === "completed"
              ? "completed"
              : task.state === "paused"
                ? ahead.find((one) => one.id === task.id)?.waits === "question" ? "blocked" : "paused"
                : stopped ? "stopped" : held === "waits" || held === "helped" ? "stuck" : "interrupted";
        const report = told?.reports.at(-1);
        crewmates.push({
          id: `${shortID}/${task.id}`,
          short_id: shortID,
          title: plan.title,
          task: task.id,
          text: task.text,
          state,
          stopped_by: stoppedBy(stopped),
          ...(wait && { wait }),
          model: told?.model || null,
          start: told?.start ?? null,
          end: ["completed", "paused", "blocked"].includes(state) ? (told?.last ?? null) : null,
          last_activity: told?.last ?? null,
          quiet: this.quiet(state, told),
          last_report: report ? firstLine(report.text) : null,
          report: report ? { id: report.id, kind: report.kind } : null,
          cost: await this.cost(file, limits.maxCost),
          last_entry: state === "working" ? (told?.entry ?? null) : null,
        });
      }
    }
    const questions: CrewQuestion[] = [];
    for (const one of await runner.questions(dir)) {
      const file = join(folder, "questions", `${one.id}.json`);
      const told = await this.read(file.replace(/\.json$/, ".log"));
      const state = one.working ? "working" : one.queued ? "queued" : one.state === "yes" ? "interrupted" : ["cost", "spend", "stopped"].includes(one.state) ? "stopped" : ["waits", "helped"].includes(one.state) ? "stuck" : one.state;
      questions.push({
        id: one.id,
        goal: one.goal,
        words: one.words,
        state,
        stopped_by: stoppedBy(one.stopped),
        ...(one.queued && { wait: one.queued }),
        model: told?.model || null,
        start: told?.start ?? null,
        last_activity: told?.last ?? one.at,
        quiet: this.quiet(state, told),
        last_report: one.report ? firstLine(one.report.text) : null,
        report: one.report ? { id: one.report.id, kind: one.report.kind } : null,
        cost: await this.cost(file, limits.maxCost),
        last_entry: state === "working" ? (told?.entry ?? null) : null,
      });
    }
    const isQueued = (one: { state: string }) => one.state === "queued";
    const limit = runner.atLimit();
    const waiting = [
      ...doing.flatMap((run) => Object.entries(run.queued).filter(([, wait]) => wait.reason === "limit").map(([name]) => `${run.shortID}/${stepName(name)}`)),
      ...questions.filter((one) => one.wait?.reason === "limit").map((one) => one.id),
      ...(await runner.checking(dir)).filter((one) => one.queued?.reason === "limit").map((one) => `${one.shortID}/plan-check`),
    ];
    const iso = (at: number) => new Date(at).toISOString();
    return {
      repository: "",
      crewmates: crewmates.filter((one) => !isQueued(one)),
      finished: await runner.finished(dir),
      questions: questions.filter((one) => !isQueued(one)),
      queued: { crewmates: crewmates.filter(isQueued), questions: questions.filter(isQueued) },
      limit: limit && waiting.length ? { since: iso(limit.at), reset: limit.resets ? iso(limit.resets) : null, waiting, auto_resume: limits.autoResume, next: limits.autoResume && !limit.trying ? iso(limit.next) : null } : null,
    };
  }

  async log(dir: string, id: string, after: number): Promise<CrewLog> {
    const file = await this.file(dir, id);
    const data = await readFile(file.replace(/\.json$/, ".log")).catch(() => {
      throw new Error(`this clone has no session log of ${id}`);
    });
    // Only whole lines: the last one may still be written.
    const end = data.lastIndexOf(10) + 1;
    let from = after < 0 || after > end ? Math.max(0, end - tail) : after;
    if (from && from !== after) from = data.indexOf(10, from) + 1;
    const unread = (await readKept<Said[]>(wordsOf(file))) ?? [];
    return { id, entries: linesOf(data.toString("utf8", from, end)).map(entryOf), unread: unread.map(({ id, by, text }) => ({ id, from: by, text })), next: end };
  }

  async reports(dir: string, id: string): Promise<CrewReport[]> {
    if (isQuestion(id)) return this.options.runner.findings(dir, id);
    return (await this.read((await this.file(dir, id)).replace(/\.json$/, ".log")))?.reports ?? [];
  }

  async steer(dir: string, id: string, text: string, by: Speaker): Promise<Steered> {
    const { runner } = this.options;
    const { words, state } = isQuestion(id) ? await runner.sayTo(dir, id, text, by) : await runner.say(dir, ...parts(id), text, by);
    return { words, state: state === "working" ? "waiting" : "starting" };
  }

  async stop(dir: string, id: string, by: Speaker): Promise<void> {
    await (isQuestion(id) ? this.options.runner.stopQuestion(dir, id, by) : this.options.runner.stop(dir, ...parts(id), by));
  }

  async allow(dir: string, id: string, dollars: number): Promise<void> {
    await (isQuestion(id) ? this.options.runner.allowQuestion(dir, id, dollars) : this.options.runner.allow(dir, ...parts(id), dollars));
  }

  close(dir: string, id: string): Promise<void> {
    return this.options.runner.closeQuestion(dir, id);
  }

  resume(): Promise<void> {
    return this.options.runner.resumeWork();
  }

  async start(dir: string, plan: string): Promise<void> {
    await this.alone(dir);
    await this.options.runner.start(dir, plan);
  }

  async ask(dir: string, asked: Asked): Promise<string> {
    await this.alone(dir);
    return this.options.runner.ask(dir, asked);
  }

  async check(dir: string, plan: string, pr: number): Promise<void> {
    await this.alone(dir);
    await this.options.runner.check(dir, plan, pr);
  }

  async checking(dir: string, shortID: string): Promise<{ byHand: Checking | null; delivers: boolean }> {
    const { runner } = this.options;
    const [checks, doing] = await Promise.all([runner.checking(dir), runner.doing(dir)]);
    return { byHand: checks.find((one) => one.shortID === shortID) ?? null, delivers: doing.some((one) => one.shortID === shortID && one.working.includes("pull-request")) };
  }

  /** leave has a decision become a Question to the plan author. One that is stuck keeps all it has, and waits for the words of the developer. */
  async leave(dir: string, id: string): Promise<void> {
    if (!isQuestion(id) && (await this.reports(dir, id)).at(-1)?.kind === "decision") await this.options.runner.leave(dir, ...parts(id));
  }

  async changes(dir: string): Promise<string> {
    return JSON.stringify(await this.options.runner.doing(dir));
  }

  async work(dir: string, work: Work, unhelped: string[]): Promise<Work> {
    const { reader } = this.options;
    const [doing, crew] = [await this.options.runner.doing(dir), await this.status(dir)];
    const read = await reader.read(dir);
    const plans = await Promise.all(
      work.plans.map(async (plan): Promise<WorkPlan> => {
        const run = doing.find((one) => one.shortID === plan.short_id);
        const tasks = plan.tasks.map((task) => ({ ...task, ...(run?.queued[task.id] && { queued: run.queued[task.id] }) }));
        const { phase } = plan;
        if (!phase) return { ...plan, tasks };
        const known = reader.resolve(read, plan.short_id);
        if (!run) {
          // A Claim does not say that its crewmate works.
          const claimed = plan.tasks.filter((task) => task.state === "claimed");
          const ours = claimed.length > 0 && claimed.every((task) => crew.crewmates.some((one) => one.id === `${plan.short_id}/${task.id}`));
          if (phase.name !== "working" || !ours) return { ...plan, tasks, phase };
          return { ...plan, tasks, phase: { name: "stopped", message: "Nothing works on the plan. Its crewmates keep what they did.", waits_on: [known.status.author], start: true } };
        }
        const round = nextRound(await reader.reviews(dir, known));
        const waitsForMe = crew.crewmates.filter((one) => one.short_id === plan.short_id && one.state === "stuck" && one.report && unhelped.includes(one.report.id)).map((one) => one.task);
        return { ...plan, tasks, steps: stepsOf(plan.steps, run, round), phase: ["asking", "findings", "merged"].includes(phase.name) ? { ...phase, start: false } : phaseOf(run, plan, known.status.author, round, crew, waitsForMe) };
      }),
    );
    return { ...work, plans };
  }

  /** alone fails while a runner of the old BeforeCode, which may be installed beside the app, works in the clone: both would start sessions beside each other. */
  private async alone(dir: string): Promise<void> {
    const lock = await stat(join(await folderOf(dir), "run", "lock")).catch(() => null);
    if (lock && this.now() - lock.mtimeMs < staleAfter) throw new Error("the runner of the old BeforeCode still works in this clone; let it finish or stop it there, then start the work here");
  }

  private async file(dir: string, id: string): Promise<string> {
    const folder = await crewFolder(dir);
    if (isID(id)) return join(folder, "questions", `${id}.json`);
    const [plan, task] = parts(id);
    return join(folder, plan, `${task}.json`);
  }

  private quiet(state: string, told: Told | null): boolean {
    return state === "working" && !!told?.last && this.now() - Date.parse(told.last) >= quietAfter;
  }

  private async cost(file: string, max: number): Promise<CrewCost> {
    const { spent, allowed } = (await readKept<{ spent: number; allowed: number }>(costOf(file))) ?? { spent: 0, allowed: 0 };
    return { spent, limit: max ? max + allowed : null, allow: max || null };
  }

  /** read is what the log says, null without one. Only what is new since the last time is read. */
  private async read(file: string): Promise<Told | null> {
    const size = (await stat(file).catch(() => null))?.size ?? 0;
    const known = this.told.get(file);
    if (!size) return null;
    if (known && known.size === size) return known;
    const data = await readFile(file).catch(() => Buffer.alloc(0));
    const told: Told = known && known.size < data.length ? { ...known, reports: [...known.reports] } : { size: 0, model: null, start: null, last: null, entry: null, reports: [] };
    const end = data.lastIndexOf(10) + 1;
    for (const line of linesOf(data.toString("utf8", told.size, end))) {
      told.start ??= line.at ?? null;
      told.last = line.at ?? told.last;
      told.model = line.model ?? told.model;
      if (line.report) told.reports.push({ ...line.report, sure: "", at: line.at ?? "" });
      if (line.kind === "text" || line.kind === "tool_use") {
        const { input, ...entry } = entryOf(line);
        // The window gets it every few seconds.
        told.entry = { ...entry, text: firstLine(entry.text).slice(0, 300), input: Object.fromEntries(Object.entries(input).map(([name, value]) => [name, typeof value === "string" ? value.slice(0, 300) : value])) };
      }
    }
    told.size = end;
    this.told.set(file, told);
    return told;
  }
}

/** parts are the plan and the Task of a crewmate. */
function parts(id: string): [plan: string, task: string] {
  const found = /^(bfc-[0-9a-z]+)\/(T-[1-9][0-9]*)$/.exec(id);
  if (!found) throw new Error(`${JSON.stringify(id)} is not the ID of a crewmate, such as bfc-5v7x/T-2 or crew-7k2m`);
  return [found[1], found[2]];
}

/** The steps after the last Task, as the window names them. */
const stepName = (name: string) => (name === "review" ? "change-review" : name);

function stepsOf(known: WorkStep[], run: Doing, round: number): WorkStep[] {
  const steps = [...known];
  for (const step of ["change-review", "pull-request"]) {
    if (!run.working.some((name) => stepName(name) === step)) continue;
    const works: WorkStep = { step, state: "working", round: step === "change-review" ? round : 0, verdict: "", number: 0 };
    const at = steps.findIndex((one) => one.step === step);
    if (at < 0) steps.push(works);
    else steps[at] = { ...works, number: steps[at].number };
  }
  return steps;
}

/** phaseOf says what the Runner of the app does with a plan, or what the plan waits for. */
function phaseOf(run: Doing, plan: WorkPlan, author: Person, round: number, crew: Crew, waitsForMe: string[]): WorkPhase {
  const says = (name: string, message: string, waits = false): WorkPhase => ({ name, message, waits_on: waits ? [author] : [], start: false });
  if (run.working.includes("review")) return says("reviewing", `Round ${round} of the Change review is under way.`);
  if (run.working.includes("pull-request")) return says("reviewing", "The app opens the pull request.");
  if (run.waits["pull-request"] === waitsForCheck) return says("reviewing", "The pull request waits for the plan check that was started by hand.");
  const others = plan.tasks.filter((task) => task.state === "claimed" && run.waits[task.id]?.includes("not this app"));
  const queued = Object.entries(run.queued);
  const what = (names: string[]) => names.map((name) => (name === "review" ? "The Change review" : name === "pull-request" ? "The pull request" : name)).join(", ");
  const limit = queued.filter(([, wait]) => wait.reason === "limit").map(([name]) => name);
  const room = queued.filter(([, wait]) => wait.reason === "room").map(([name]) => name);
  const lines = [limit.length && `${what(limit)} ${limit.length > 1 ? "wait" : "waits"} at the limit of the Claude subscription.`, room.length && `${what(room)} ${room.length > 1 ? "wait" : "waits"} for room on this computer.`].filter(Boolean).join(" ");
  if (run.working.length || others.length) {
    const at = [run.working.length && `${run.working.join(", ")} by a crewmate`, ...others.map((task) => `${task.id} by ${task.holder?.name || task.holder?.email}`)].filter(Boolean).join(", ");
    return says("working", `In progress: ${at}.${lines && ` ${lines}`}`);
  }
  if (lines) return says("queued", lines, limit.length > 0 && !crew.limit?.auto_resume);
  const waits = Object.entries(run.waits).filter(([name]) => name);
  const text = (list: [string, string][]) => list.map(([name, why]) => `${what([name])}: ${why}`).join("; ") + ".";
  const step = waits.find(([name]) => name === "review" || name === "pull-request");
  if (step) return { ...says(step[0] === "review" ? "review-blocked" : "stopped", firstLine(text([step])), true), start: true };
  const stuck = waits.filter(([, why]) => why.includes("waits for the First mate"));
  if (stuck.length && stuck.length === waits.length) return waitsForMe.length ? says("stopped", `${waitsForMe.join(", ")} cannot go on and ${waitsForMe.length > 1 ? "wait" : "waits"} for your words.`, true) : says("stuck", text(stuck));
  if (waits.length) return { ...says("stopped", text(waits), true), start: waits.some(([, why]) => why.includes("start the plan again")) };
  return says("working", "The app takes the plan up.");
}
