// The Runner works the Tasks of the approved plans that somebody started: a
// Crewmate for each Task that can go on, in all these plans at once (ADR 0109,
// and ADR 0037 and 0062 of admSla99/BeforeCode). What it knows is on the Plans
// ref, in the worktrees and in small files of the clone. It looks at all of it
// again after each change, so that it goes on the same way after a restart.
import { readdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { folderOf } from "../agent/role";
import type { Crew, Speaker } from "../crewmate/crewmate";
import type { AtLimit } from "../crewmate/worker";
import type { Delivery } from "../crewmate/delivery";
import type { Reviews } from "../crewmate/review";
import type { Asked, Finding, Question, Questions } from "../crewmate/question";
import { readKept, writeKept } from "../kept";
import { every, Lock } from "../loop";
import { readConfig } from "../plans/config";
import type { PlanReader } from "../plans/reader";
import { rigorOf } from "../plans/review";
import { isFinal } from "../plans/state";
import { ids } from "../plans/ulid";
import type { Tasks } from "../tasks/task";
import { hasWork } from "../plans/phase";
import { mayStart, tasksAhead, type Next } from "./next";
import { Room, type Reading } from "./room";

/** What the clone keeps of a plan while it is worked on. */
interface Kept {
  /** The ULID of the plan. */
  plan: string;
  /** A ULID of when a person started it last, after every Event of the plan then. */
  started: string;
}

/** Jobs are the Crewmates of a plan, by their Task, or those of the questions of a clone, by their ID. */
interface Jobs {
  /** Those at work: what ends the session of each, and when it has ended. */
  working: Map<string, { stop: AbortController; ended: Promise<void> }>;
  /** Those that failed, how often, and when each is tried again, in ms. */
  failed: Map<string, { error: string; times: number; again: number }>;
  /** Why the others do not go on. */
  waits: Map<string, string>;
  /** Those of them that are Queued, with since when. */
  queued: Map<string, Queued>;
}

/** Queued says why a Crewmate waits to begin: for room on the computer, or at the limit of the subscription. */
export interface Queued {
  reason: "room" | "limit";
  since: string;
  /** When the limit resets, null when that is not known. */
  reset?: string | null;
}

const noJobs = (): Jobs => ({ working: new Map(), failed: new Map(), waits: new Map(), queued: new Map() });

/** Look is what one look at some jobs finds. */
class Look {
  readonly waits = new Map<string, string>();
  readonly queued = new Map<string, Queued>();
  /** Those that wait for room, by their ID in the line. */
  readonly line = new Set<string>();

  constructor(private readonly jobs: Jobs) {}

  queue(name: string, reason: Queued["reason"], why: string, reset?: string | null): void {
    const before = this.jobs.queued.get(name);
    this.waits.set(name, why);
    this.queued.set(name, { reason, since: before?.reason === reason ? before.since : new Date().toISOString(), ...(reset !== undefined && { reset }) });
  }

  done(): void {
    this.jobs.waits = this.waits;
    this.jobs.queued = this.queued;
  }
}

interface Run extends Kept, Jobs {
  shortID: string;
}

/** Limit is that of the Claude subscription, while it is used up. */
interface Limit {
  /** When a session was refused last, in ms. */
  at: number;
  /** When it resets, in ms, 0 when it is not known. */
  resets: number;
  message: string;
}

/** How long after a refusal one Crewmate tries again when the reset is not known, in ms. */
const again = 30 * 60_000;

/** ByHand is a plan check that a person started. It is not kept: one that the app ends with is started again by them (ADR 0126). */
interface ByHand {
  plan: string;
  pr: number;
  /** Why it failed, "" while it works or waits to. */
  error: string;
}

/** Checking is the plan check by hand of a plan. */
export interface Checking {
  shortID: string;
  pr: number;
  /** Why it does not work yet, "" when it does. */
  waits: string;
  queued?: Queued;
  error: string;
}

/** Why the pull request of a plan waits while a person has it checked: both would do the same. */
export const waitsForCheck = "it waits for the plan check that was started by hand";

/** A clone with plans that are worked on, or with questions. */
interface Clone {
  dir: string;
  runs: Map<string, Run>;
  questions: Jobs;
  /** Questions may have to go on; false once a look found that none does. */
  asks: boolean;
  /** The plan checks by hand, by the Short ID of the plan, which has one at a time. */
  checks: Jobs;
  byHand: Map<string, ByHand>;
  /** What onChecks heard last. */
  toldChecks: string;
  /** Looks at the clone, one at a time. */
  looking: Lock;
  /** A look waits already; it sees what the next one would. */
  asked: Promise<void> | null;
  ticking: AbortController | null;
}

/** Said is what became of words, with their ID. */
export interface Said {
  words: string;
  state: "working" | "starting";
}

/** Doing is what goes on with one plan. */
export interface Doing {
  shortID: string;
  working: string[];
  /** Why other Tasks wait, by their ID. One that only waits for a Task is not among them. */
  waits: Record<string, string>;
  /** Those of them that are Queued. */
  queued: Record<string, Queued>;
}

export interface RunnerOptions {
  reader: PlanReader;
  tasks: Tasks;
  crew: Pick<Crew, "work" | "giveBack" | "state" | "say" | "stop" | "told" | "allow" | "why">;
  questions: Questions;
  reviews: Pick<Reviews, "stands" | "work">;
  delivery: Pick<Delivery, "stands" | "work" | "checkPull">;
  /** Hears that something changed with the plan checks by hand of a clone; written says that one has a result. */
  onChecks?: (dir: string, written: boolean) => void;
  /** There is a First mate, who may help a Crewmate that waits once, before its Task is given back. Then leave has to be called for one that got no help. */
  help?: boolean;
  /** Hears which clones have plans that are worked on, whenever that changes, so that the next start of the app resumes them. */
  remember?: (dirs: string[]) => void;
  /** Where the limit of the subscription is kept while it is used up. */
  limitFile: string;
  /** Whether work of the clone that waits at that limit goes on by itself. */
  autoResume?: (dir: string) => Promise<boolean>;
  /** Reads the computer; a test gives its own. */
  room?: () => Promise<Reading>;
  /** How often it looks at the clones without a sign of a change, in ms: a checkout may have let go of a branch. */
  tick?: number;
  /** How long a Task that failed waits before it is tried again, in ms; each time twice as long, up to the last. */
  retry?: { first: number; last: number };
}

/** checksOf is the group of the plan checks by hand in the line for room. */
const checksOf = (clone: Clone) => `${clone.dir} checks`;

const checkingIn = ({ byHand, checks }: Clone): Checking[] =>
  [...byHand].map(([shortID, { pr, error }]) => ({ shortID, pr, error, waits: checks.waits.get(shortID) ?? "", queued: checks.queued.get(shortID) }));

/** nextTry is when one Crewmate tries whether the limit is over. */
const nextTry = ({ at, resets }: Limit) => (resets > at ? resets : at + again);

/** lasts says that something in the clone goes on after a restart of the app. */
const lasts = (clone: Clone) => clone.runs.size > 0 || clone.asks;
/** busy says that something in the clone goes on, or waits to. */
const busy = (clone: Clone) => lasts(clone) || [...clone.byHand.values()].some((one) => !one.error);

export class Runner {
  /** By the folder of the clone, which its worktrees share. */
  private readonly clones = new Map<string, Clone>();
  /** The Crewmates at work and the looks that run. */
  private readonly busy = new Set<Promise<void>>();
  private closed = false;
  private readonly room: Room;
  private limit: Limit | null = null;
  /** One write of the limit at a time, in their order. */
  private readonly limiting = new Lock();
  /** The Crewmate that tries whether the limit is over, "" while none does. */
  private trying = "";

  constructor(private readonly options: RunnerOptions) {
    this.room = new Room({ read: options.room, onRoom: () => this.lookAll() });
  }

  /** start works the plan until all its Tasks are merged. Started again, it also takes up the Tasks that Crewmates gave back. */
  async start(dir: string, id: string): Promise<void> {
    if (this.closed) throw new Error("the app is closing");
    this.limit ??= await readKept<Limit>(this.options.limitFile);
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
      else clone.runs.set(shortID, { ...kept, shortID, ...noJobs() });
    });
    this.changed();
    await this.look(dir);
  }

  /** resumeWork goes on with everything that waits at the limit of the subscription. When that is still used up, the first refusal makes all of it wait again. */
  async resumeWork(): Promise<void> {
    await this.setLimit(null);
    await Promise.all([...this.clones.values()].map((clone) => this.look(clone.dir)));
  }

  /** atLimit is the limit of the subscription that work waits for, null without one. next is when auto resume tries again, in ms, and trying says that it does now. */
  atLimit(): (Limit & { next: number; trying: boolean }) | null {
    return this.limit && { ...this.limit, next: nextTry(this.limit), trying: this.trying !== "" };
  }

  /** finished are the plans that were delivered here, with when. */
  async finished(dir: string): Promise<{ short_id: string; at: string }[]> {
    return (await readKept<{ short_id: string; at: string }[]>(join(await folderOf(dir), "crew", "finished.json"))) ?? [];
  }

  /** allow lets a Crewmate at its cost limit cost so many dollars more, or the limit once more. */
  async allow(dir: string, id: string, task: string, more?: number): Promise<void> {
    const { run } = await this.find(dir, id);
    await this.options.crew.allow(dir, run.plan, task, more);
    await this.look(dir);
  }

  private async setLimit(limit: Limit | null): Promise<void> {
    this.limit = limit;
    this.trying = "";
    // Several may be refused at once.
    await this.limiting.run(() => (limit ? writeKept(this.options.limitFile, limit) : rm(this.options.limitFile, { force: true })));
  }

  private lookAll(): void {
    for (const clone of this.clones.values()) void this.look(clone.dir).catch(() => {});
  }

  /** mayTry says whether a Crewmate of the clone may try now whether the limit is over: one does for all. */
  private async mayTry(dir: string): Promise<boolean> {
    return !this.trying && Date.now() >= nextTry(this.limit!) && !!(await this.options.autoResume?.(dir));
  }

  /** resume goes on with the plans of the clone that were worked on when the app ended. */
  async resume(dir: string): Promise<void> {
    if (!this.closed) await this.track(this.resumeNow(dir));
  }

  private async resumeNow(dir: string): Promise<void> {
    this.limit ??= await readKept<Limit>(this.options.limitFile);
    const clone = await this.clone(dir);
    await this.options.questions.closeOld(dir);
    clone.asks ||= (await this.options.questions.list(dir)).some((one) => one.state === "yes");
    await clone.looking.run(async () => {
      const crew = join(await folderOf(dir), "crew");
      for (const shortID of await readdir(crew).catch(() => [])) {
        const kept = clone.runs.has(shortID) ? null : await readKept<Kept>(await this.file(dir, shortID));
        if (kept) clone.runs.set(shortID, { ...kept, shortID, ...noJobs() });
      }
    });
    if (!busy(clone)) return;
    this.changed();
    await this.look(dir);
  }

  /** look sees what can go on in the clone after something changed, such as an answer that came. */
  async look(dir: string): Promise<void> {
    if (this.closed || !this.clones.size) return;
    await this.track(this.lookNow(dir));
  }

  /** track has close wait for work. */
  private track(work: Promise<void>): Promise<void> {
    const settled = work.catch(() => {}).finally(() => this.busy.delete(settled));
    this.busy.add(settled);
    return work;
  }

  private async lookNow(dir: string): Promise<void> {
    const clone = this.clones.get(await folderOf(dir));
    if (!clone || !busy(clone) || this.closed) return;
    clone.ticking ??= this.tick(clone);
    clone.asked ??= clone.looking.run(async () => {
      clone.asked = null;
      for (const run of [...clone.runs.values()]) {
        if (this.closed) return;
        await this.lookAt(clone, run).catch((e: Error) => run.waits.set("", e.message));
      }
      if (!this.closed) await this.lookAtQuestions(clone);
      if (!this.closed) await this.lookAtChecks(clone);
      if (busy(clone)) return;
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
  async say(dir: string, id: string, task: string, text: string, by: Speaker): Promise<Said> {
    const { crew } = this.options;
    const { run, shortID, ahead } = await this.find(dir, id);
    const found = ahead.find((one) => one.id === task);
    if (!found) throw new Error(`${task} is not a Task of ${shortID}`);
    if (found.waits === "question") throw new Error(`${task} of ${shortID} is Blocked: it waits for the answer to its Question, which belongs in the plan`);
    if (found.state === "open") throw new Error(`${task} of ${shortID} has no Crewmate yet`);
    if (found.state === "claimed" && !run.working.has(task) && (await crew.state(dir, run.plan, task)) === "no") throw new Error(`${found.holder} holds ${task} of ${shortID}, not this app`);
    const working = run.working.has(task);
    const words = await crew.say(dir, run.plan, task, text, by);
    run.failed.delete(task);
    await this.look(dir);
    return { words, state: working ? "working" : "starting" };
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

  /** ask has a Crewmate find something out, and returns its ID. */
  async ask(dir: string, asked: Asked): Promise<string> {
    if (this.closed) throw new Error("the app is closing");
    this.limit ??= await readKept<Limit>(this.options.limitFile);
    await this.options.questions.closeOld(dir);
    const id = await this.options.questions.ask(dir, asked);
    await this.goOn(dir);
    return id;
  }

  /** sayTo says something to the Crewmate for a question, or asks it further after its answer. */
  async sayTo(dir: string, id: string, text: string, by: Speaker): Promise<Said> {
    const { questions: jobs } = await this.clone(dir);
    const working = jobs.working.has(id);
    const words = await this.options.questions.say(dir, id, text, by);
    jobs.failed.delete(id);
    await this.goOn(dir);
    return { words, state: working ? "working" : "starting" };
  }

  async stopQuestion(dir: string, id: string, by: Speaker): Promise<void> {
    const { questions: jobs } = await this.clone(dir);
    await this.options.questions.stop(dir, id, by);
    jobs.working.get(id)?.stop.abort();
    await jobs.working.get(id)?.ended;
  }

  /** allowQuestion lets it cost so many dollars more, or its limit once more. */
  async allowQuestion(dir: string, id: string, more?: number): Promise<void> {
    await this.options.questions.allow(dir, id, more);
    await this.goOn(dir);
  }

  /** closeQuestion removes the worktree of one that does not work. Its reports stay. */
  closeQuestion(dir: string, id: string): Promise<void> {
    return this.options.questions.close(dir, id);
  }

  /** questions are the open ones of the clone, each with why it waits, "" when it does not. */
  async questions(dir: string): Promise<(Question & { working: boolean; waits: string; queued: Queued | undefined })[]> {
    const jobs = this.clones.get(await folderOf(dir))?.questions;
    return (await this.options.questions.list(dir)).map((one) => ({ ...one, working: jobs?.working.has(one.id) ?? false, waits: one.why || (jobs?.waits.get(one.id) ?? ""), queued: jobs?.queued.get(one.id) }));
  }

  /** findings are all reports of one, also after it was closed. */
  findings(dir: string, id: string): Promise<Finding[]> {
    return this.options.questions.findings(dir, id);
  }

  /**
   * check has a pull request of a plan checked once, and returns when it began or
   * waits for its turn. It never works beside the step of the plan that opens
   * and checks the pull request.
   */
  async check(dir: string, id: string, pr: number): Promise<void> {
    if (this.closed) throw new Error("the app is closing");
    this.limit ??= await readKept<Limit>(this.options.limitFile);
    const { reader } = this.options;
    const read = await reader.read(dir);
    const plan = reader.resolve(read, id);
    const shortID = reader.shortID(read, plan);
    const clone = await this.clone(dir);
    await clone.looking.run(async () => {
      if (this.checksNow(clone, shortID)) throw new Error(`a plan check of ${shortID} is under way already`);
      if (clone.runs.get(shortID)?.working.has("pull-request")) throw new Error(`the app is at the pull request of ${shortID}; try again when it is ready`);
      clone.byHand.set(shortID, { plan: plan.id, pr, error: "" });
    });
    await this.look(dir);
  }

  /** checking are the plan checks by hand of the clone that work or wait, and those that failed. */
  async checking(dir: string): Promise<Checking[]> {
    const clone = this.clones.get(await folderOf(dir));
    return clone ? checkingIn(clone) : [];
  }

  /** checksUnderWay are the plans with a plan check by hand that an end of the app would drop. */
  checksUnderWay(): string[] {
    return [...this.clones.values()].flatMap((clone) => [...clone.byHand.keys()].filter((shortID) => this.checksNow(clone, shortID)));
  }

  private checksNow = (clone: Clone, shortID: string) => clone.byHand.get(shortID)?.error === "";

  private async goOn(dir: string): Promise<void> {
    (await this.clone(dir)).asks = true;
    this.changed();
    await this.look(dir);
  }

  /** doing is what goes on in the clone. */
  async doing(dir: string): Promise<Doing[]> {
    const clone = this.clones.get(await folderOf(dir));
    return [...(clone?.runs.values() ?? [])].map(({ shortID, working, waits, queued }) => ({ shortID, working: [...working.keys()], waits: Object.fromEntries(waits), queued: Object.fromEntries(queued) }));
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
    for (const clone of this.clones.values()) for (const group of [clone.dir, checksOf(clone), ...[...clone.runs.values()].map((run) => this.group(clone, run))]) this.room.keep(group, new Set());
    // A look that runs may still start a session, which is then in the list.
    await Promise.all([...this.clones.values()].map((clone) => clone.looking.run(async () => {})));
    for (const clone of this.clones.values()) for (const jobs of [clone.questions, clone.checks, ...clone.runs.values()]) for (const { stop } of jobs.working.values()) stop.abort();
    await Promise.all(this.busy);
  }

  /** reopen goes on after a close, when the app does not end after all. */
  async reopen(): Promise<void> {
    this.closed = false;
    await Promise.all([...this.clones.values()].map((clone) => this.look(clone.dir)));
  }

  private async clone(dir: string): Promise<Clone> {
    const folder = await folderOf(dir);
    const clone = this.clones.get(folder) ?? { dir, runs: new Map(), questions: noJobs(), asks: false, checks: noJobs(), byHand: new Map(), toldChecks: "[]", looking: new Lock(), asked: null, ticking: null };
    this.clones.set(folder, clone);
    return clone;
  }

  private async file(dir: string, shortID: string): Promise<string> {
    return join(await folderOf(dir), "crew", shortID, "plan.json");
  }

  private changed(): void {
    this.options.remember?.([...this.clones.values()].filter(lasts).map((clone) => clone.dir));
  }

  private tick(clone: Clone): AbortController {
    const stop = new AbortController();
    void every(this.options.tick ?? 15_000, stop.signal, () => this.look(clone.dir).catch(() => {}));
    return stop;
  }

  /** lookAt starts what can go on in one plan, and ends the run when nothing is left. */
  private async lookAt(clone: Clone, run: Run, again = 3): Promise<void> {
    const { reader, crew } = this.options;
    const { dir } = clone;
    const read = await reader.read(dir);
    const { commit } = read;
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

    const look = new Look(run);
    const { waits } = look;
    const merged = await this.mergeLate(dir, run, ahead, waits);
    if (ahead.length && ahead.every((task) => merged.has(task.id))) return this.finish(clone, run, plan.intent);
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
      else if (holds === "cost" || holds === "spend") waits.set(task.id, await crew.why(dir, plan.id, task.id));
      else if (holds === "waits" || holds === "helped") this.work(clone, run, task.id, true);
      else if (holds === "yes" || mayStart({ ...task, waits: "" }, merged)) {
        const id = this.crewmate(clone, run, task.id);
        if (await this.mayBegin(dir, task.id, id, this.group(clone, run), look)) this.work(clone, run, task.id, false);
      }
    }
    // Somebody wrote meanwhile, such as a Crewmate that gave its Task back: what
    // was found is partly of before and partly of after it.
    if (read.commit !== commit && again) return this.lookAt(clone, run, again - 1);
    this.room.keep(this.group(clone, run), look.line);
    look.done();
  }

  /** mayBegin says whether the Crewmate begins now. One that does not is Queued in the look. first stands before those of plans. */
  private async mayBegin(dir: string, name: string, id: string, group: string, look: Look, first = false): Promise<boolean> {
    const tries = this.limit !== null && (await this.mayTry(dir));
    if (this.limit && !tries) {
      const { resets, message } = this.limit;
      look.queue(name, "limit", `it waits at the limit of the Claude subscription: ${message}`, resets ? new Date(resets).toISOString() : null);
      return false;
    }
    look.line.add(id);
    if (!this.room.ask(id, group, first)) {
      look.queue(name, "room", "it waits for room on this computer");
      return false;
    }
    if (tries) this.trying = id;
    return true;
  }

  /** lookAtQuestions starts the Crewmates for a question that can go on. */
  private async lookAtQuestions(clone: Clone): Promise<void> {
    const { questions } = this.options;
    const { dir, questions: jobs } = clone;
    if (!clone.asks) return;
    clone.asks = false; // words may come while this looks, and set it again
    const look = new Look(jobs);
    const open = (await questions.list(dir)).filter((one) => one.state === "yes" && !jobs.working.has(one.id));
    for (const { id } of open) {
      const failed = jobs.failed.get(id);
      if (failed && Date.now() < failed.again) look.waits.set(id, failed.error);
      else if (await this.mayBegin(dir, id, `${dir} ${id}`, dir, look, true)) this.begin(clone, jobs, id, `${dir} ${id}`, (signal, answers) => questions.work(dir, id, signal, answers));
    }
    this.room.keep(dir, look.line);
    look.done();
    clone.asks ||= open.length > 0 || jobs.working.size > 0;
  }

  /** lookAtChecks starts the plan checks by hand that can begin. The person waits for them, so they stand with the questions. */
  private async lookAtChecks(clone: Clone): Promise<void> {
    const { dir, checks: jobs, byHand } = clone;
    if (!byHand.size) return;
    const look = new Look(jobs);
    for (const [shortID, one] of byHand) {
      if (one.error || jobs.working.has(shortID)) continue;
      const id = `${checksOf(clone)} ${shortID}`;
      if (!(await this.mayBegin(dir, shortID, id, checksOf(clone), look, true))) continue;
      this.begin(clone, jobs, shortID, id, async (signal, answers) => {
        const outcome = await this.options.delivery.checkPull(dir, one.plan, one.pr, signal, answers).catch((e: Error) => ({ to: "failed" as const, why: e.message }));
        // At the limit it waits, and after a stop only an app that does not end goes on.
        if (outcome.to === "failed") one.error = outcome.why || "it ended without a reason";
        if (outcome.to === "checked") byHand.delete(shortID);
        this.tellChecks(clone, outcome.to === "checked");
        return outcome;
      });
    }
    this.room.keep(checksOf(clone), look.line);
    look.done();
    this.tellChecks(clone);
  }

  /** tellChecks says that the plan checks by hand changed. */
  private tellChecks(clone: Clone, written = false): void {
    const now = JSON.stringify(checkingIn(clone));
    if (now === clone.toldChecks && !written) return;
    clone.toldChecks = now;
    this.options.onChecks?.(clone.dir, written);
  }

  /** finish does what follows the last Task: the Change review, unless the rigor of the plan is quick, then the pull request. Each step is among the Tasks of the plan. */
  private async finish(clone: Clone, run: Run, intent: string): Promise<void> {
    const { reader, reviews, delivery } = this.options;
    const { dir } = clone;
    if (run.working.size) return;
    const look = new Look(run);
    const { waits } = look;
    const { rigor } = await readConfig(await reader.top(dir));
    const reviewed = rigorOf(intent, rigor) === "quick" ? { to: "passed" as const } : await reviews.stands(dir, run.plan, run.started);
    const [step, by, stands] = reviewed.to === "passed" ? (["pull-request", delivery, await delivery.stands(dir, run.plan, run.started)] as const) : (["review", reviews, reviewed] as const);
    const failed = run.failed.get(step);
    if (step === "pull-request" && this.checksNow(clone, run.shortID)) waits.set(step, waitsForCheck);
    else if (stands.to === "waits") waits.set(step, stands.why);
    else if (failed && Date.now() < failed.again) waits.set(step, failed.error);
    else {
      const id = this.crewmate(clone, run, step);
      if (await this.mayBegin(dir, step, id, this.group(clone, run), look))
        this.begin(clone, run, step, id, async (signal, answers) => {
          const outcome = await by.work(dir, run.plan, run.started, signal, answers);
          if (by === delivery && outcome.to === "passed") {
            await clone.looking.run(async () => {
              const known = (await this.finished(dir)).filter((one) => one.short_id !== run.shortID);
              await writeKept(join(await folderOf(dir), "crew", "finished.json"), [...known, { short_id: run.shortID, at: new Date().toISOString() }].slice(-50));
              await this.end(clone, run);
            });
          }
          return outcome;
        });
    }
    this.room.keep(this.group(clone, run), look.line);
    look.done();
  }

  /** crewmate is the Crewmate of a Task among those of all clones. */
  private crewmate = (clone: Clone, run: Run, task: string) => `${this.group(clone, run)}/${task}`;

  /** group is the plan in the line for room. Two clones may work on the same. */
  private group = (clone: Clone, run: Run) => `${clone.dir} ${run.plan}`;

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
    this.begin(clone, run, task, this.crewmate(clone, run, task), async (signal, answers) => {
      if (!givesBack) return crew.work(dir, run.plan, task, signal, answers);
      await crew.giveBack(dir, run.plan, task);
      return { to: "given back" };
    });
  }

  /** begin starts a Crewmate among jobs under its name there. id is the one that it has in the line for room. */
  private begin(clone: Clone, jobs: Jobs, name: string, id: string, work: (signal: AbortSignal, answers: () => void) => Promise<{ to: string } | AtLimit>): void {
    const stop = new AbortController();
    const does = async () => {
      try {
        const outcome = await work(stop.signal, () => {
          if (this.trying === id) void this.setLimit(null).then(() => this.lookAll());
        });
        if ("resets" in outcome) await this.setLimit({ at: Date.now(), resets: outcome.resets, message: outcome.message });
        jobs.failed.delete(name);
      } catch (e) {
        const { first, last } = this.options.retry ?? { first: 30_000, last: 15 * 60_000 };
        const times = (jobs.failed.get(name)?.times ?? 0) + 1;
        jobs.failed.set(name, { error: (e as Error).message, times, again: Date.now() + Math.min(last, first * 2 ** (times - 1)) });
      }
      if (this.trying === id) this.trying = "";
      jobs.working.delete(name);
      this.room.leave(id);
    };
    const doing: Promise<void> = does().finally(() => {
      this.busy.delete(doing);
      void this.look(clone.dir).catch(() => {});
    });
    this.busy.add(doing);
    jobs.working.set(name, { stop, ended: doing });
  }

  private async end(clone: Clone, run: Run): Promise<void> {
    await rm(await this.file(clone.dir, run.shortID), { force: true });
    clone.runs.delete(run.shortID);
    this.room.keep(this.group(clone, run), new Set());
    this.changed();
    if (busy(clone)) return;
    clone.ticking?.abort();
    clone.ticking = null;
  }
}
