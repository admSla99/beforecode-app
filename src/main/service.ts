// The service behind the calls of the window. It reads, writes and syncs plans in Git (plans/), and starts what works beside it.
import { setImmediate } from "node:timers/promises";
import type { Calls, ServiceCalls } from "@shared/api";
import type { Conflict, CrewLog, CrewReport, Decision, FirstmateEvent, FirstmateTurn, GateResult, InboxData, Message, Plan, PlanChecks, PlanDetail, Setup, SoFar, Steered, SyncResult, TurnEvent, Work } from "@shared/types";
import { folderOf, readLimits, setAutoResume } from "./agent/role";
import { Checks } from "./checks";
import { Clients, type Client } from "./clients";
import { CrewReader } from "./crew";
import { AppCrew, type CrewSide } from "./crewside";
import { Crew } from "./crewmate/crewmate";
import { Delivery } from "./crewmate/delivery";
import { Questions } from "./crewmate/question";
import { Reviews } from "./crewmate/review";
import type { Emit } from "./emit";
import { Finish } from "./finish";
import { Decisions } from "./firstmate/decisions";
import { Firstmate, firstLine, type RunTurn } from "./firstmate/queue";
import { conversation, FirstmateTurns, type FirstmateOptions } from "./firstmate/turn";
import { Words } from "./firstmate/words";
import type { Gh } from "./github";
import { every, Lock } from "./loop";
import { Overview } from "./overview";
import { Planner } from "./planning/planner";
import { PlanReader } from "./plans/reader";
import { ConflictError, LocalModeError, syncPlans, type Side } from "./plans/sync";
import { PlanWriter } from "./plans/writer";
import { repositoryURL } from "./remote";
import { Runner, type RunnerOptions } from "./runner/runner";
import { prepare, setUp } from "./setup";
import { changeSettings, limitPath, readSettings } from "./settings";
import { Tasks } from "./tasks/task";
import { thingsOf, type Thing } from "./things";
import { Turns, type Answer } from "./turns";
import { WorkReader } from "./work";

/** The intervals of the app, in ms. */
export const timing = {
  /** How often the app syncs the repository that a client with the focus shows, like the TUI. */
  sync: 15_000,
  /** How often it asks GitHub whether a merge finished a plan in progress. */
  finished: 60_000,
  /** How often it looks for a change of the work in the clone meanwhile. */
  work: 5_000,
  /** How often it asks GitHub while a plan waits for its merge. */
  merge: 60_000,
  /** How often it looks at the work without the focus, and at the crewmates while one works or is stuck. */
  away: 15_000,
  /** The same while none does: a runner may have started elsewhere. It is also how often an open repository syncs that no client with the focus shows. */
  idle: 60_000,
  /** How long a wake of the First mate runs before the window shows it. */
  wakeShown: 1_000,
};

export interface ServiceOptions {
  /** The file of the settings. */
  settings: string;
  /** Asks the person for a folder; "" when they cancelled. */
  choose: () => Promise<string>;
  emit: Emit;
  timing?: Partial<typeof timing>;
  /**
   * Whether the app wakes the First mate itself. A test turns it off, so that
   * no turn can start Claude Code.
   */
  autoWake?: boolean;
  /** Answers for the crewmates in place of the Runner; only a test gives one. */
  crew?: CrewSide;
  /** Says what goes on with the plans; only a test gives one. */
  overview?: Pick<Overview, "work" | "inbox">;
  /** Runs the GitHub CLI; a test gives its own. */
  gh?: Gh;
  /** The turns of the First mate and the answers of Claude; only a test gives them, others are sessions. */
  turn?: RunTurn;
  answer?: Answer;
  /** Runs a session of an agent; a test gives its own. */
  session?: FirstmateOptions["run"];
  /** Reads how much room the computer has; a test gives its own. */
  room?: RunnerOptions["room"];
  now?: () => number;
}

/** What the service keeps of an open repository. */
interface Opened {
  /** Ends its loops. */
  stop: AbortController;
  /** When the app looked last for plans that a merge finished, in ms; 0 for not yet. */
  finishedAt: number;
}

/** What a client says for itself. All other calls are the same for every client. */
export type ClientCalls = Pick<Calls, "OpenRepository" | "SetFocused" | "ShowPlan"> & {
  /** The client goes away. It stops nothing, and what it opened stays open. */
  leave(): void;
};

export class Service implements ServiceCalls {
  private readonly emit: Emit;
  private readonly timing: typeof timing;
  private readonly now: () => number;
  private readonly syncing = new Lock();
  /** Words to the crewmates, one at a time, so that they arrive in their order. */
  private readonly steering = new Lock();
  private readonly turns: Turns;
  private readonly firstmate: Firstmate;
  /** What the clone of a folder is called, in the queues of the First mate and the answers of Claude. */
  private readonly clones = new Map<string, Promise<string>>();
  private readonly overview: Pick<Overview, "work" | "inbox">;
  private readonly finish: Finish;
  private readonly checks: Checks;
  private readonly work: WorkReader;
  private readonly crew: CrewReader;
  private readonly plans = new PlanReader();
  private readonly writer = new PlanWriter(this.plans);
  /** What the developer wrote to the First mate, for the Gates in their words. */
  private readonly words = new Words(this.plans);
  private readonly decisions: Decisions;
  private readonly side: CrewSide;
  /** Works the plans that the app started. */
  private readonly runner: Runner;
  private readonly running = new Set<Promise<unknown>>();
  private readonly clients = new Clients();
  /** The window of the app, which has the focus until it says otherwise. */
  private readonly window = this.client(true);
  /** The open repositories. */
  private readonly open = new Map<string, Opened>();
  /** While the app ends: what is opened meanwhile, for when it goes on after all. Loops that began now would never end. */
  private late: Set<string> | null = null;

  constructor(private readonly options: ServiceOptions) {
    this.emit = options.emit;
    this.timing = { ...timing, ...options.timing };
    this.now = options.now ?? Date.now;
    const overview = new Overview(this.plans, options.gh, options.now);
    this.overview = options.overview ?? overview;
    this.finish = new Finish({ reader: this.plans, writer: this.writer, pulls: overview.pulls });
    const tasks = new Tasks(this.plans, this.writer);
    const crew = new Crew({ reader: this.plans, writer: this.writer, tasks, run: options.session });
    const questions = new Questions({ reader: this.plans, run: options.session });
    this.runner = new Runner({
      reader: this.plans,
      tasks,
      crew,
      questions,
      help: true,
      room: options.room,
      reviews: new Reviews({ reader: this.plans, writer: this.writer, tasks, run: options.session }),
      delivery: new Delivery({ reader: this.plans, writer: this.writer, tasks, run: options.session, gh: options.gh }),
      limitFile: limitPath(options.settings),
      autoResume: async (dir) => (await readLimits(dir)).autoResume,
      onChecks: (dir, written) => {
        this.emit("checks", { repository: dir });
        // The others get the result, and its Findings show in the work of the plan.
        if (written) this.beside(this.SyncNow(dir).then(() => this.work.check(dir)));
      },
      remember: (working) => changeSettings(options.settings, { working }),
    });
    this.side = options.crew ?? new AppCrew({ reader: this.plans, runner: this.runner, crew, questions, now: options.now });
    this.checks = new Checks({ reader: this.plans, pulls: overview.pulls, crew: this.side });
    const planner = new Planner({ reader: this.plans, writer: this.writer, run: options.session });
    this.turns = new Turns(this.emit, (dir) => this.SyncNow(dir), options.answer ?? ((dir, question, signal, line) => planner.answer(dir, question, signal, line)));
    this.decisions = new Decisions(this.emit);
    const turns = new FirstmateTurns({
      reader: this.plans,
      writer: this.writer,
      words: this.words,
      overview: this.overview,
      crew: this.side,
      decide: (dir, decision) => this.decisions.add(dir, decision),
      grill: async (dir, id, signal) => {
        const grilled = await planner.grill(dir, id, signal);
        void this.SyncNow(dir);
        return grilled;
      },
      run: options.session,
    });
    const turn = async (dir: string, message: string | null, signal: AbortSignal) => {
      try {
        return await (options.turn ?? turns.run.bind(turns))(dir, message, signal);
      } finally {
        // It may have written to the plans, and left a stuck crewmate to the developer.
        this.beside(this.crew.again(dir));
        if (message !== null) void this.SyncNow(dir);
      }
    };
    this.firstmate = new Firstmate(this.emit, this.timing.wakeShown, turn);
    const watched = (dir: string) => this.clients.watched(dir);
    this.work = new WorkReader(this.overview, this.side, (dir) => turns.left(dir), this.emit, this.timing.merge, watched, options.now);
    this.crew = new CrewReader(this.side, this.emit, { watched, left: (dir) => turns.left(dir), wake: (dir) => this.wake(dir), idle: this.timing.idle, now: options.now ?? Date.now });
  }

  /** ResumeWork goes on with the plans that the app worked on when it ended, in every clone. */
  async ResumeWork(): Promise<void> {
    const { working } = readSettings(this.options.settings);
    // One whose folder is gone or cannot be read holds nothing back.
    await Promise.all(working.map((dir) => this.runner.resume(dir).catch((e) => console.error(`could not go on with the plans in ${dir}:`, e))));
  }

  /** OpenAgain opens the repositories that were open when the app ended, also before a client shows one. */
  OpenAgain(): void {
    for (const dir of readSettings(this.options.settings).repositories) this.start(dir);
  }

  async LastRepository(): Promise<string> {
    return readSettings(this.options.settings).repository;
  }

  /** ChooseRepository asks for a folder and remembers it for the next start; "" when the person cancelled. */
  async ChooseRepository(): Promise<string> {
    const repository = await this.options.choose();
    if (repository) changeSettings(this.options.settings, { repository });
    return repository;
  }

  async Repositories(): Promise<string[]> {
    return readSettings(this.options.settings).repositories;
  }

  /** RememberRepository is called for a repository that did open, so that the list has no other folder. A new one comes first, and the others keep their places. */
  async RememberRepository(dir: string): Promise<string[]> {
    const known = await this.Repositories();
    const repositories = known.includes(dir) ? known : [dir, ...known];
    changeSettings(this.options.settings, { repository: dir, repositories });
    if (repositories !== known) this.emit("repositories", { repository: dir, repositories });
    return repositories;
  }

  /**
   * client is for one more client than the window. All of them share the
   * loops of a repository, and each says what it shows.
   */
  client(focused = false): ClientCalls {
    const client = this.clients.join(focused);
    return {
      OpenRepository: async (dir) => this.show(client, dir),
      SetFocused: async (focused) => void (client.focused = focused),
      ShowPlan: (dir, plan) => this.showPlan(client, dir, plan),
      leave: () => this.clients.leave(client),
    };
  }

  /** OpenRepository opens dir, if it is not open, and shows it in the window. It ends nothing in another repository. */
  OpenRepository(dir: string): Promise<void> {
    return this.window.OpenRepository(dir);
  }

  /** SetFocused tells whether the window has the focus. Without it the app looks less often. */
  SetFocused(focused: boolean): Promise<void> {
    return this.window.SetFocused(focused);
  }

  ShowPlan(dir: string, plan: string): Promise<void> {
    return this.window.ShowPlan(dir, plan);
  }

  /** Waiting is what waits for the developer in dir, for the notifications of the devices. */
  async Waiting(dir: string): Promise<Thing[]> {
    const [inbox, work] = await Promise.all([this.overview.inbox(dir), this.work.look(dir)]);
    return thingsOf(inbox, work);
  }

  /** Watched says whether the developer has dir in front, on any client. */
  Watched(dir: string): boolean {
    return this.clients.watched(dir);
  }

  /** FollowRepository opens dir for a client that shows another one, and tells of its crewmates. */
  async FollowRepository(dir: string): Promise<void> {
    if (!this.open.has(dir)) this.start(dir);
    this.beside(this.crew.tell(dir));
  }

  private show(client: Client, dir: string): void {
    this.clients.show(client, dir);
    if (!this.open.has(dir)) return this.start(dir);
    // It may have rested for a minute.
    this.beside(this.SyncNow(dir));
    this.beside(this.crew.tell(dir));
  }

  /** showPlan stops the answer of Claude on the plan that was open, unless another client shows that. */
  private async showPlan(client: Client, dir: string, plan: string): Promise<void> {
    const clone = await this.cloneOf(dir);
    const left = this.clients.showPlan(client, dir, plan ? { dir, clone, plan } : null);
    if (left) await this.turns.stop(left.clone, left.plan);
  }

  /** CloseRepository ends the loops of dir for every client, and the next start does not open it. What the Runner started there goes on, and a turn that runs ends by itself. */
  async CloseRepository(dir: string): Promise<void> {
    this.open.get(dir)?.stop.abort();
    this.open.delete(dir);
    this.late?.delete(dir);
    this.crew.close(dir);
    const kept = readSettings(this.options.settings);
    const repositories = kept.repositories.filter((other) => other !== dir);
    changeSettings(this.options.settings, { repositories, repository: kept.repository === dir ? (repositories[0] ?? "") : kept.repository });
    this.emit("repositories", { repository: dir, repositories });
  }

  /**
   * start starts syncing dir: at once, then on the timer, less often while no
   * client with the focus shows it. Beside it, it looks for changes of the work
   * and of the crewmates in the clone; the latter wakes the First mate for a
   * new report also without the focus.
   */
  private start(dir: string): void {
    if (this.late) return void this.late.add(dir);
    const stop = new AbortController();
    this.open.set(dir, { stop, finishedAt: 0 });
    this.crew.open(dir);
    this.beside(every(this.timing.work, stop.signal, () => this.work.check(dir)));
    this.beside(every(this.timing.away, stop.signal, () => this.work.checkAway(dir)));
    this.beside(every(this.timing.work, stop.signal, () => this.crew.check(dir)));
    this.beside(every(this.timing.away, stop.signal, () => this.crew.checkAway(dir)));
    this.beside(this.syncLoop(dir, stop.signal));
    // Also when the settings do not name it. A folder without a repository has nothing to go on with.
    void this.runner.resume(dir).catch(() => {});
  }

  private async syncLoop(dir: string, signal: AbortSignal): Promise<void> {
    this.wake(dir);
    await this.SyncNow(dir);
    const sync = (interval: number, watched: boolean) =>
      every(interval, signal, async () => {
        if (this.clients.watched(dir) === watched) await this.SyncNow(dir);
      });
    await Promise.all([sync(this.timing.sync, true), sync(this.timing.idle, false)]);
  }

  /** beside lets work go on beside the calls of the window. StopAll waits for it. */
  private beside(work: Promise<unknown>): void {
    const settled = work.catch(() => {}).finally(() => this.running.delete(settled));
    this.running.add(settled);
  }

  /** SyncNow syncs dir now, one sync at a time, reports the result and returns it. */
  SyncNow(dir: string): Promise<SyncResult> {
    return this.share(dir);
  }

  /** share is SyncNow, which with keep ends a conflict. */
  private async share(dir: string, keep?: Side): Promise<SyncResult> {
    const result = await this.syncing.run(() => this.sync(dir, keep));
    this.emit("sync", result);
    // An answer or a Claim may have come, or one was written here.
    void this.runner.look(dir).catch(() => {});
    if (result.ok && result.changed) this.wake(dir);
    return result;
  }

  /**
   * syncAndWake syncs after one of the app's own writes, so that others see
   * it, and wakes the First mate: a sync after an own write reports no change,
   * yet an Approval or an answer is what the First mate waits on.
   */
  private async syncAndWake(dir: string): Promise<void> {
    const result = await this.SyncNow(dir);
    if (!result.ok || !result.changed) this.wake(dir); // a changed sync has woken it already
  }

  private wake(dir: string): void {
    if (this.options.autoWake ?? true) this.beside(this.cloneOf(dir).then((clone) => this.firstmate.wake(dir, clone)));
  }

  /**
   * cloneOf is the same for all worktrees of a clone. Calls for one folder go
   * on in the order they came, because they wait for the same answer.
   */
  private cloneOf(dir: string): Promise<string> {
    const known = this.clones.get(dir);
    if (known) return known;
    const asked = folderOf(dir).catch(() => {
      this.clones.delete(dir); // it may become a clone
      return dir;
    });
    this.clones.set(dir, asked);
    return asked;
  }

  private async sync(dir: string, keep?: Side): Promise<SyncResult> {
    const result: SyncResult = { repository: dir, ok: false, changed: false, error: "", conflict: false, conflicts: [], local: false, at: new Date().toISOString().replace(/\.\d+/, "") };
    try {
      return { ...result, ok: true, changed: await this.appSync(dir, keep) };
    } catch (e) {
      if (e instanceof LocalModeError) return { ...result, ok: true, local: true };
      if (e instanceof ConflictError) return { ...result, conflict: true, conflicts: await this.conflicts(dir, e.paths), error: "you and others changed the same document differently; choose which version to keep" };
      return { ...result, error: firstLine((e as Error).message) };
    }
  }

  /** conflicts names the documents by their plans. */
  private async conflicts(dir: string, paths: string[]): Promise<Conflict[]> {
    const clone = await this.plans.read(dir);
    return paths.flatMap((path) => {
      const [, id, document] = path.split("/");
      const plan = clone.plans.get(id);
      return plan && (document === "plan.md" || document === "intent.md") ? [{ short_id: this.plans.shortID(clone, plan), title: plan.title, document }] : [];
    });
  }

  /** KeepDocuments ends a conflict with the documents of one side, and syncs all else. */
  async KeepDocuments(dir: string, mine: boolean): Promise<void> {
    const result = await this.share(dir, mine ? "mine" : "theirs");
    if (!result.ok) throw new Error(result.error);
  }

  /** appSync syncs, shares the plans that a merge finished, and says whether the plans changed. */
  private async appSync(dir: string, keep?: Side): Promise<boolean> {
    const top = await this.plans.top(dir);
    const changed = await syncPlans(top, {}, keep);
    if (!(await this.merged(dir))) return changed;
    await syncPlans(top);
    return true;
  }

  /**
   * merged marks the plans of an open repository done that a merge finished,
   * when it is time to ask GitHub, and says whether there was one. A failure is
   * no failure of the sync, and is tried again.
   */
  private async merged(dir: string): Promise<boolean> {
    const open = this.open.get(dir);
    if (!open || (open.finishedAt && this.now() < open.finishedAt + this.timing.finished)) return false;
    open.finishedAt = this.now();
    return this.finish.merged(dir).catch(() => false);
  }

  /** Plans lists the plans of the repository in dir that are not done or closed, the newest activity first. */
  Plans(dir: string): Promise<Plan[]> {
    return this.plans.list(dir);
  }

  /** Plan reads one plan without its pull requests, which the app takes from Work. */
  Plan(dir: string, id: string): Promise<PlanDetail> {
    return this.plans.plan(dir, id);
  }

  PlanChecks(dir: string, id: string): Promise<PlanChecks> {
    return this.checks.read(dir, id);
  }

  /** StartCheck has a pull request checked by hand, and looks at once whether that waits at the limit. */
  async StartCheck(dir: string, id: string, pr: number): Promise<void> {
    await this.checks.start(dir, id, pr);
    this.beside(this.crew.check(dir));
  }

  /** Prepare says what a repository without plans needs. Those of its remote come at once. */
  Prepare(dir: string): Promise<Setup | null> {
    return prepare(dir);
  }

  /** SetUp starts BeforeCode in a repository without plans, and shares its Plans ref. */
  async SetUp(dir: string, alone: boolean): Promise<void> {
    await setUp(dir, alone);
    await this.SyncNow(dir);
  }

  Inbox(dir: string): Promise<InboxData> {
    return this.overview.inbox(dir);
  }

  Work(dir: string): Promise<Work> {
    return this.work.read(dir);
  }

  /** CrewLog reads the session of a crewmate from the offset after on, or with -1 from its tail. */
  CrewLog(dir: string, id: string, after: number): Promise<CrewLog> {
    return this.side.log(dir, id, after);
  }

  /** SteerCrewmate says text to a crewmate and looks at once at what it does now. */
  async SteerCrewmate(dir: string, id: string, text: string): Promise<Steered> {
    const steered = await this.steering.run(() => this.side.steer(dir, id, text, "developer"));
    this.beside(this.crew.check(dir));
    return steered;
  }

  /** StopCrewmate ends the turn of a crewmate; its Task and its work stay. */
  async StopCrewmate(dir: string, id: string): Promise<void> {
    await this.side.stop(dir, id, "developer");
    this.beside(this.crew.check(dir));
  }

  /** CrewReports reads what a crewmate for a question reported. */
  CrewReports(dir: string, id: string): Promise<CrewReport[]> {
    return this.side.reports(dir, id);
  }

  /** AllowCrewmate lets a crewmate at its cost limit cost so many dollars more. The amount is the one that the button named. */
  async AllowCrewmate(dir: string, id: string, dollars: number): Promise<void> {
    await this.side.allow(dir, id, dollars);
    this.beside(this.crew.check(dir));
  }

  /** CloseCrewmate removes the worktree of a crewmate for a question; its reports stay. */
  async CloseCrewmate(dir: string, id: string): Promise<void> {
    await this.side.close(dir, id);
    this.beside(this.crew.check(dir));
  }

  /** ResumeCrew starts everything in the clone that waits at the limit of the Claude subscription, and looks at once at what goes on. */
  async ResumeCrew(dir: string): Promise<void> {
    await this.side.resume(dir);
    await this.crew.check(dir);
  }

  /** StartWork has the app work on an approved plan, also once more after it waited for the developer. */
  async StartWork(dir: string, plan: string): Promise<void> {
    await this.side.start(dir, plan);
    this.beside(this.crew.check(dir));
    this.beside(this.work.check(dir));
  }

  /** SetAutoResume sets the personal key crewmate.auto_resume; turned on, it counts for what waits already. */
  async SetAutoResume(dir: string, on: boolean): Promise<void> {
    await setAutoResume(dir, on);
    void this.runner.look(dir).catch(() => {});
    await this.crew.check(dir);
  }

  /** Comment writes a comment that addresses nobody, on the part ref names or, with ref "", on the whole plan. */
  Comment(dir: string, id: string, ref: string, body: string): Promise<Message> {
    return this.write(dir, this.writer.comment(dir, id, ref, body), false);
  }

  /** Ask writes a new Thread that is a Question to the addressees (email addresses or ai). */
  Ask(dir: string, id: string, to: string[], ref: string, body: string): Promise<Message> {
    return this.write(dir, this.writer.comment(dir, id, ref, body, to), false);
  }

  /**
   * Reply replies to the Message with this ULID; with addressees the reply is
   * also a Question in the Thread. The First mate wakes after it: it may be
   * the answer it waits on.
   */
  Reply(dir: string, messageID: string, to: string[], body: string): Promise<Message> {
    return this.write(dir, this.writer.reply(dir, messageID, to, body), true);
  }

  /**
   * AnswerQuestion records the developer's answer, an option or their own
   * words. They are the person's even when the app runs inside an agent's
   * environment, so a Grill counts them as the answer.
   */
  async AnswerQuestion(dir: string, messageID: string, body: string): Promise<Message> {
    if (!body.trim()) throw new Error("give the answer");
    return this.write(dir, this.writer.reply(dir, messageID, [], body), true);
  }

  /** SkipQuestion skips a Grill Question (ADR 0019), and no other. */
  SkipQuestion(dir: string, messageID: string): Promise<Message> {
    return this.write(dir, this.writer.skip(dir, messageID), true);
  }

  /** write waits for the Message to be written, then starts a sync so others see it. */
  private async write(dir: string, written: Promise<Message>, wake: boolean): Promise<Message> {
    const message = await written;
    void (wake ? this.syncAndWake(dir) : this.SyncNow(dir));
    return message;
  }

  /** Submit sends the draft to review, a Gate of the Desktop app (ADR 0033), if the viewer may. */
  Submit(dir: string, id: string): Promise<GateResult> {
    return this.gate(dir, this.writer.submit(dir, id));
  }

  /** Approve approves the plan, the other Gate (ADR 0027), with a note when it is not empty. */
  Approve(dir: string, id: string, note: string): Promise<GateResult> {
    return this.gate(dir, this.writer.approve(dir, id, note));
  }

  private async gate(dir: string, written: Promise<GateResult>): Promise<GateResult> {
    const result = await written;
    void this.syncAndWake(dir);
    return result;
  }

  /** SavePlan and SaveIntent save what the plan author typed, and share it. */
  SavePlan(dir: string, id: string, text: string, before: string): Promise<void> {
    return this.edit(dir, id, "plan.md", text, before);
  }

  SaveIntent(dir: string, id: string, text: string, before: string): Promise<void> {
    return this.edit(dir, id, "intent.md", text, before);
  }

  private async edit(dir: string, id: string, document: "plan.md" | "intent.md", text: string, before: string): Promise<void> {
    await this.writer.edit(dir, id, document, text, before);
    void this.SyncNow(dir);
  }

  /** AskClaude writes a Question to ai on the plan, about ref, and starts a turn that answers it. */
  AskClaude(dir: string, plan: string, ref: string, body: string): Promise<Message> {
    return this.askAndAnswer(dir, plan, () => this.writer.comment(dir, plan, ref, body, ["ai"]));
  }

  /** AskClaudeAgain replies to a Message of the AI with a new Question to ai and starts a turn that answers it. */
  AskClaudeAgain(dir: string, plan: string, messageID: string, body: string): Promise<Message> {
    return this.askAndAnswer(dir, plan, () => this.writer.reply(dir, messageID, ["ai"], body));
  }

  private async askAndAnswer(dir: string, plan: string, write: () => Promise<Message>): Promise<Message> {
    const clone = await this.cloneOf(dir);
    this.turns.checkFree(clone, plan);
    const question = await write();
    this.turns.start(dir, plan, question.id, clone);
    return question;
  }

  /** Answer starts a turn on an open Question to ai. One turn runs per plan. */
  async Answer(dir: string, plan: string, question: string): Promise<void> {
    this.turns.start(dir, plan, question, await this.cloneOf(dir));
  }

  async Answering(dir: string, plan: string): Promise<string> {
    return this.turns.answering(await this.cloneOf(dir), plan);
  }

  async AnswerSoFar(dir: string, plan: string): Promise<SoFar<TurnEvent>> {
    return this.turns.soFar(dir, await this.cloneOf(dir), plan);
  }

  async StopAnswer(dir: string, plan: string): Promise<void> {
    await this.turns.stop(await this.cloneOf(dir), plan);
  }

  async SendToFirstmate(dir: string, message: string): Promise<number> {
    this.words.say(dir, message);
    return this.firstmate.send(dir, message, await this.cloneOf(dir));
  }

  async StopFirstmate(dir: string): Promise<void> {
    await this.firstmate.stop(await this.cloneOf(dir));
  }

  /** FirstmateDecisions are the final Gates that wait for a press of the developer. */
  async FirstmateDecisions(dir: string): Promise<Decision[]> {
    return this.decisions.of(dir);
  }

  /**
   * DecideFirstmate takes the Gate of a card, or with yes false takes the card
   * away. A refusal leaves the card.
   */
  async DecideFirstmate(dir: string, id: number, yes: boolean, reason: string): Promise<void> {
    const decision = this.decisions.of(dir).find((one) => one.id === id);
    if (!decision) throw new Error("this does not wait for you any more");
    if (yes) {
      await (decision.gate === "close" ? this.writer.close(dir, decision.plan) : this.finish.done(dir, decision.plan, reason));
      void this.syncAndWake(dir);
    }
    this.decisions.remove(dir, id);
  }

  /** Done marks a plan done for good, with a reason also without a required plan check. */
  async Done(dir: string, id: string, reason: string): Promise<void> {
    await this.finish.done(dir, id, reason);
    void this.syncAndWake(dir);
  }

  /** AcceptFindings accepts all that a plan check found. */
  async AcceptFindings(dir: string, check: string, reason: string): Promise<void> {
    await this.writer.acknowledge(dir, check, reason);
    void this.syncAndWake(dir);
  }

  /** FirstmateLog is the conversation of the clone in dir, oldest turn first. */
  FirstmateLog(dir: string): Promise<FirstmateTurn[]> {
    return conversation(dir);
  }

  async FirstmateSoFar(dir: string): Promise<SoFar<FirstmateEvent>> {
    return this.firstmate.soFar(dir);
  }

  RepositoryURL(dir: string): Promise<string> {
    return repositoryURL(dir);
  }

  /** RunningTurns names the turns that a restart would end. A runner goes on, and the Crewmates of the app when it has started again. */
  RunningTurns(): string[] {
    return [...this.firstmate.turns(), ...this.turns.plans().map((plan) => `Claude's answer on ${plan}`), ...this.runner.checksUnderWay().map((plan) => `the plan check of ${plan}`)];
  }

  /**
   * StopForRestart is StopAll before an update; the result takes the work up
   * again when the restart does not come.
   */
  async StopForRestart(): Promise<() => void> {
    const open = [...this.open.keys()];
    await this.StopAll();
    return () => {
      const late = this.late ?? [];
      this.late = null;
      this.firstmate.reopen();
      this.turns.reopen();
      void this.runner.reopen();
      for (const dir of [...open, ...late]) if (!this.open.has(dir)) this.start(dir);
    };
  }

  /**
   * StopAll is for the end of the app: it ends the loops of all repositories, stops every running
   * turn, the First mate's included, and then waits for the writes, the sync
   * that still run, so that no write or its sync is cut off.
   */
  async StopAll(): Promise<void> {
    this.late ??= new Set();
    for (const { stop } of this.open.values()) stop.abort();
    this.open.clear();
    await Promise.all([this.firstmate.close(), this.turns.close(), this.runner.close()]);
    while (this.running.size) await Promise.all(this.running);
    // A write, then the sync that follows it.
    await this.writer.idle();
    await this.syncing.run(async () => {});
    await setImmediate(); // it has told the window then
  }
}
