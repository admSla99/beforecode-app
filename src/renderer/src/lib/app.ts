// The state of the window and what changes it. The view (App.tsx) only shows
// it; the calls and events of the main process come in as a Backend.
import type { Bridge, Calls } from "@shared/api";
import type { CrewLimit, Crewmate, Decision, CrewQuestion, FirstmateTurn, InboxData, Plan, PlanChecks, PlanDetail, Setup, SyncResult, Work } from "@shared/types";
import type { UpdateBridge, UpdateState } from "@shared/update";
import { errorText } from "./action";
import { applyTurn, type Turn } from "./claude";
import type { Doc, Edit } from "./edit";
import { applyFirstmate, type Exchange } from "./firstmate";

export interface State {
  repository: string;
  /** The repositories opened last, for the menu. */
  repositories: string[];
  plans: Plan[] | null;
  /** What a repository without plans needs; null for one with plans, or one that did not open. */
  setup: Setup | null;
  inbox: InboxData | null;
  exchanges: Exchange[];
  /** The turns of the log, and why it could not be read. */
  conversation: FirstmateTurn[];
  logError: string;
  error: string;
  loading: boolean;
  /** Set once the start knows whether there is a repository to open. */
  ready: boolean;
  /** The open plan. */
  current: PlanDetail | null;
  /** Its plan checks; null while the app has not answered. */
  checks: PlanChecks | null;
  /**
   * The documents that are edited, by editKey. They are here and not in the
   * page, so that neither a reload nor another page takes away what was typed.
   */
  edits: Readonly<Record<string, Edit>>;
  /** The turn of Claude on it. */
  turn: Turn | null;
  lastSync: SyncResult | null;
  now: Date;
  work: Work | null;
  workError: string;
  /** The crewmates of the clone, those that are Queued last. */
  crew: Crewmate[];
  /** The final Gates that wait for a press of the developer. */
  decisions: Decision[];
  /** Its crewmates for a question, in the same way. */
  questions: CrewQuestion[];
  /** The limit of the Claude subscription, while work of the clone waits at it. */
  limit: CrewLimit | null;
  /** The crewmate whose session is open, as last heard of. */
  crewmate: Crewmate | CrewQuestion | null;
  /** Where an update of the app is. */
  update: UpdateState | null;
}

interface Backend {
  service: Calls;
  on: Bridge["on"];
  /** Without it the window says nothing about updates. */
  updates?: UpdateBridge;
}

/** editKey names a document of a plan of a repository. */
const editKey = (repository: string, plan: string, doc: Doc) => `${repository}\n${plan}\n${doc}`;

/** editsOf are the edits of the open plan. */
export function editsOf({ repository, current, edits }: State): Partial<Record<Doc, Edit>> {
  const of = (doc: Doc) => edits[editKey(repository, current?.short_id ?? "", doc)];
  return { plan: of("plan"), intent: of("intent") };
}

/** AppStore holds the state; useSyncExternalStore reads it. */
export class AppStore {
  private readonly service: Calls;
  private readonly on: Bridge["on"];
  private readonly updates?: UpdateBridge;
  private readonly listeners = new Set<() => void>();
  /** Numbers the clicks that open or leave a plan: only the last one counts. */
  private opening = 0;
  /** Numbers the reads of the plan checks: an older answer never replaces a newer one. */
  private checksRead = 0;
  private state: State;

  constructor({ service, on, updates }: Backend) {
    this.service = service;
    this.on = on;
    this.updates = updates;
    this.state = {
      repository: "",
      repositories: [],
      plans: null,
      setup: null,
      inbox: null,
      exchanges: [],
      conversation: [],
      logError: "",
      error: "",
      loading: false,
      ready: false,
      current: null,
      checks: null,
      edits: {},
      turn: null,
      lastSync: null,
      now: new Date(),
      work: null,
      workError: "",
      crew: [],
      decisions: [],
      questions: [],
      limit: null,
      crewmate: null,
      update: null,
    };
  }

  readonly getState = (): State => this.state;

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  };

  private set(change: Partial<State>): void {
    this.state = { ...this.state, ...change };
    for (const listener of this.listeners) listener();
  }

  /** start follows the events and opens the last repository; the result ends the first. */
  start(): () => void {
    const ends = [
      this.on("sync", (r) => {
        if (r.repository !== this.state.repository) return;
        this.set({ lastSync: r });
        if (r.changed) void this.reload();
      }),
      this.on("work", (w) => {
        this.showWork(w);
        // The app may have opened or checked a pull request.
        if (w.repository === this.state.repository) void this.loadChecks();
      }),
      this.on("checks", ({ repository }) => {
        if (repository === this.state.repository) void this.loadChecks();
      }),
      this.on("decisions", ({ repository, decisions }) => {
        if (repository === this.state.repository) this.set({ decisions });
      }),
      this.on("crew", ({ repository, crewmates, questions = [], queued, limit = null }) => {
        if (repository !== this.state.repository) return;
        const { crewmate } = this.state;
        const crew = [...crewmates, ...(queued?.crewmates ?? [])];
        const asked = [...questions, ...(queued?.questions ?? [])];
        this.set({ crew, questions: asked, limit, crewmate: crewmate && ([...crew, ...asked].find((c) => c.id === crewmate.id) ?? crewmate) });
      }),
      this.on("turn", (e) => {
        if (e.repository !== this.state.repository || e.plan !== this.state.current?.short_id) return;
        this.set({ turn: applyTurn(this.state.turn, e) });
        if (e.kind === "answered" || e.kind === "stopped") void this.reload();
      }),
      this.on("firstmate", (e) => {
        if (e.repository !== this.state.repository) return;
        this.set({ exchanges: applyFirstmate(this.state.exchanges, e) });
        // A turn may have written plans, and its turn is in the log.
        if (e.kind === "answered" || e.kind === "failed" || e.kind === "stopped") {
          void this.reload();
          void this.loadConversation();
        }
      }),
    ];
    const clock = setInterval(() => this.set({ now: new Date() }), 5000);
    if (this.updates) ends.push(this.followUpdate(this.updates));
    void this.openLast();
    return () => {
      clearInterval(clock);
      ends.forEach((end) => end());
    };
  }

  /**
   * followUpdate shows where an update of the app is. It reads what was known
   * before the window listened; a state told meanwhile is newer. The result
   * ends it.
   */
  private followUpdate(updates: UpdateBridge): () => void {
    const end = updates.on((update) => this.set({ update }));
    void updates.Update().then((update) => this.state.update ?? this.set({ update }));
    return end;
  }

  readonly installUpdate = () => void this.updates?.InstallUpdate();
  readonly restartToUpdate = () => void this.updates?.RestartToUpdate();

  private async openLast(): Promise<void> {
    try {
      this.set({ repositories: await this.service.Repositories() });
      const last = await this.service.LastRepository();
      if (last) await this.open(last);
    } catch (e) {
      this.set({ error: errorText(e) });
    }
    this.set({ ready: true });
  }

  setFocused(focused: boolean): void {
    void this.service.SetFocused(focused);
  }

  /** showWork takes the work unless a newer one is shown. */
  private showWork(work: Work): void {
    const { repository, work: shown } = this.state;
    if (work.repository !== repository || (shown && work.seq <= shown.seq)) return;
    this.set({ work, workError: "" });
  }

  /** loadWork reads on its own: it may ask GitHub, and a failure shows in the list and stops nothing else. */
  private async loadWork(): Promise<void> {
    const dir = this.state.repository;
    try {
      this.showWork(await this.service.Work(dir));
    } catch (e) {
      if (dir === this.state.repository) this.set({ workError: errorText(e) });
    }
  }

  /** loadChecks reads the plan checks of the open plan on its own: it may ask GitHub. */
  private async loadChecks(): Promise<void> {
    const { repository, current } = this.state;
    if (!current) return;
    const mine = ++this.checksRead;
    const shown = () => mine === this.checksRead && this.state.repository === repository && this.state.current?.short_id === current.short_id;
    try {
      const checks = await this.service.PlanChecks(repository, current.short_id);
      if (shown()) this.set({ checks });
    } catch (e) {
      if (shown()) this.set({ checks: { short_id: current.short_id, pulls: this.state.checks?.pulls ?? [], unread: errorText(e) } });
    }
  }

  /**
   * reload reads the lists and the open plan again, keeping what is shown when
   * that fails.
   */
  private async reload(): Promise<void> {
    const { repository } = this.state;
    if (!repository) return;
    // Another repository may be open by the time the app answers.
    const same = () => this.state.repository === repository;
    void this.loadWork();
    void this.loadChecks();
    try {
      const [plans, inbox] = await Promise.all([this.service.Plans(repository), this.service.Inbox(repository)]);
      if (!same()) return;
      this.set({ plans, inbox, error: "" });
      const id = this.state.current?.short_id;
      if (!id) return;
      const next = await this.service.Plan(repository, id);
      if (same() && this.state.current?.short_id === id) this.set({ current: next });
    } catch (e) {
      if (same()) this.set({ error: errorText(e) });
    }
  }

  /** thenReload runs a write and reloads either way, so that what is shown follows the plan's state. */
  private async thenReload(write: () => Promise<unknown>): Promise<void> {
    try {
      await write();
    } finally {
      await this.reload();
    }
  }

  async open(dir: string): Promise<void> {
    this.opening++;
    this.set({
      repository: dir,
      current: null,
      checks: null,
      turn: null,
      lastSync: null,
      plans: null,
      setup: null,
      inbox: null,
      work: null,
      workError: "",
      crew: [],
      decisions: [],
      questions: [],
      limit: null,
      crewmate: null,
      exchanges: [],
      conversation: [],
      logError: "",
      error: "",
      loading: true,
    });
    // Without plans they may be on the remote, and then they are here after this.
    let why = "";
    const setup = await this.service.Prepare(dir).catch((e: unknown) => ((why = errorText(e)), null));
    if (this.state.repository !== dir) return;
    if (setup) return this.set({ setup, loading: false });
    void this.loadConversation();
    void this.service.FirstmateDecisions(dir).then((decisions) => this.state.repository === dir && this.set({ decisions }));
    await this.reload();
    void this.service.OpenRepository(dir);
    this.set({ loading: false, ...(why && !this.state.plans && { error: why }) });
    // Only a folder that did open is offered again.
    if (this.state.repository === dir && this.state.plans) this.set({ repositories: await this.service.RememberRepository(dir) });
  }

  /** prepare asks once more what the repository needs, and opens it when it has plans now. */
  readonly prepare = () => this.open(this.state.repository);

  /** setUp starts BeforeCode in the repository, and opens it. */
  readonly setUp = async (alone: boolean): Promise<void> => {
    await this.service.SetUp(this.state.repository, alone);
    await this.open(this.state.repository);
  };

  /** reopen opens a repository of the menu; one that is gone or no clone rejects, and the open one stays. */
  readonly reopen = async (dir: string): Promise<void> => {
    if (dir === this.state.repository) return;
    await this.service.Plans(dir);
    await this.open(dir);
  };

  readonly choose = async (): Promise<void> => {
    try {
      const dir = await this.service.ChooseRepository();
      if (dir) await this.open(dir);
    } catch (e) {
      this.set({ error: errorText(e) });
    }
  };

  readonly refresh = async (): Promise<void> => {
    await this.service.SyncNow(this.state.repository);
  };

  private async loadConversation(): Promise<void> {
    const { repository } = this.state;
    const same = () => this.state.repository === repository;
    try {
      const conversation = await this.service.FirstmateLog(repository);
      if (same()) this.set({ conversation, logError: "" });
    } catch (e) {
      if (same()) this.set({ logError: errorText(e) });
    }
  }

  async openPlan(id: string): Promise<void> {
    const mine = ++this.opening;
    this.set({ error: "" });
    try {
      const next = await this.service.Plan(this.state.repository, id);
      if (mine !== this.opening) return;
      // The list opens a plan from another one: that one is left as by going
      // back, and its view is made anew for the next.
      await this.show(id);
      if (mine !== this.opening) return;
      this.set({ current: next, ...(this.state.checks?.short_id !== next.short_id && { checks: null }) });
      void this.loadChecks();
    } catch (e) {
      if (mine === this.opening) this.set({ error: errorText(e) });
    }
  }

  async back(): Promise<void> {
    this.opening++;
    this.set({ error: "" });
    await this.show("");
    this.set({ current: null, checks: null });
  }

  /** show tells the app which plan is open now, "" for none. That stops the turn of the plan that is left. */
  private async show(id: string): Promise<void> {
    const { repository, current } = this.state;
    await this.service.ShowPlan(repository, id);
    if (current?.short_id !== id) this.set({ turn: null });
  }

  /** onPlan runs a call on the open plan and reloads after it. */
  private async onPlan(write: (dir: string, id: string) => Promise<unknown>): Promise<void> {
    const { repository, current } = this.state;
    if (!current) return;
    await write(repository, current.short_id);
    await this.reload();
  }

  readonly send = (ref: string, body: string, to: string[]) =>
    this.onPlan((dir, id) => (to.length ? this.service.Ask(dir, id, to, ref, body) : this.service.Comment(dir, id, ref, body)));

  readonly reply = (message: string, body: string, to: string[]) => this.onPlan((dir) => this.service.Reply(dir, message, to, body));

  readonly askClaude = (ref: string, body: string) => this.onPlan((dir, id) => this.service.AskClaude(dir, id, ref, body));

  /** claude is what a Thread can do with Claude, beside the turn. */
  readonly claude = {
    answer: async (question: string) => {
      const { repository, current } = this.state;
      if (current) await this.service.Answer(repository, current.short_id, question);
    },
    stop: async () => {
      const { repository, current } = this.state;
      if (current) await this.service.StopAnswer(repository, current.short_id);
    },
    askAgain: (message: string, body: string) => this.onPlan((dir, id) => this.service.AskClaudeAgain(dir, id, message, body)),
  };

  /** approve and submit are the Gates on the open plan; a refusal stays in the box and the plan reloads too. */
  readonly approve = async (note: string) => {
    const { repository, current } = this.state;
    if (current) await this.thenReload(() => this.service.Approve(repository, current.short_id, note));
  };

  readonly submit = async () => {
    const { repository, current } = this.state;
    if (current) await this.thenReload(() => this.service.Submit(repository, current.short_id));
  };

  /** edit keeps what is typed in a document of the open plan; null ends the edit. */
  readonly edit = (doc: Doc, edit: Edit | null): void => {
    const { repository, current } = this.state;
    if (current) this.keepEdit(editKey(repository, current.short_id, doc), edit);
  };

  private keepEdit(key: string, edit: Edit | null): void {
    const { [key]: _, ...others } = this.state.edits;
    this.set({ edits: edit ? { ...others, [key]: edit } : others });
  }

  /** saveEdit saves a document of the open plan. A refusal leaves the edit, and the page shows the plan as it is now. */
  readonly saveEdit = async (doc: Doc): Promise<void> => {
    const { repository, current, edits } = this.state;
    if (!current) return;
    const key = editKey(repository, current.short_id, doc);
    const edit = edits[key];
    if (!edit) return;
    const name = doc === "plan" ? "SavePlan" : "SaveIntent";
    await this.thenReload(() => this.service[name](repository, current.short_id, edit.text, edit.before));
    // Somebody may have left the page and typed more meanwhile.
    if (this.state.edits[key] === edit) this.keepEdit(key, null);
  };

  /** decide records what the developer decides on a card; the service wakes the First mate after each. */
  readonly decide = {
    answer: (id: string, body: string) => this.thenReload(() => this.service.AnswerQuestion(this.state.repository, id, body)),
    skip: (id: string) => this.thenReload(() => this.service.SkipQuestion(this.state.repository, id)),
  };

  readonly stopFirstmate = () => this.service.StopFirstmate(this.state.repository);

  /** talk sends a message to the First mate, exactly as typed, and shows the conversation. */
  readonly talk = async (text: string) => {
    await this.service.SendToFirstmate(this.state.repository, text);
    if (this.state.current) await this.back();
  };

  /** takeGate takes the final Gate of a card, or takes the card away. */
  readonly takeGate = async (id: number, yes: boolean, reason = ""): Promise<void> => {
    await this.service.DecideFirstmate(this.state.repository, id, yes, reason);
    if (yes) await this.reload();
  };

  /** finish marks the open plan done, with a reason also without a required plan check. */
  readonly finish = (reason: string) => this.onPlan((dir, id) => this.service.Done(dir, id, reason));

  /** startCheck has a pull request of the open plan checked, and shows what became of it also after a refusal. */
  readonly startCheck = async (pr: number): Promise<void> => {
    const { repository, current } = this.state;
    if (!current) return;
    try {
      await this.service.StartCheck(repository, current.short_id, pr);
    } finally {
      await this.loadChecks();
    }
  };

  /** acceptFindings accepts all that a plan check found. */
  readonly acceptFindings = (check: string, reason: string) => this.thenReload(() => this.service.AcceptFindings(this.state.repository, check, reason));

  /** keepDocuments ends a conflict with the documents of one side. */
  readonly keepDocuments = (mine: boolean) => this.thenReload(() => this.service.KeepDocuments(this.state.repository, mine));

  /** openCrewmate opens the session of a crewmate, closeCrewmate closes it. */
  readonly openCrewmate = (crewmate: Crewmate | CrewQuestion) => this.set({ crewmate });
  readonly closeCrewmate = () => this.set({ crewmate: null });
  readonly readCrewLog = (id: string, after: number) => this.service.CrewLog(this.state.repository, id, after);

  readonly steerCrewmate = (id: string, text: string) => this.service.SteerCrewmate(this.state.repository, id, text);
  readonly stopCrewmate = (id: string) => this.service.StopCrewmate(this.state.repository, id);
  readonly readCrewReports = (id: string) => this.service.CrewReports(this.state.repository, id);
  readonly allowCrewmate = (id: string, dollars: number) => this.service.AllowCrewmate(this.state.repository, id, dollars);
  /** endCrewmate closes a crewmate for a question, and its session with it. */
  readonly endCrewmate = (id: string) => this.service.CloseCrewmate(this.state.repository, id);
  /** resumeCrew starts all that waits at the limit of the subscription. */
  readonly resumeCrew = () => this.service.ResumeCrew(this.state.repository);
  readonly setAutoResume = (on: boolean) => this.service.SetAutoResume(this.state.repository, on);

  readonly openPullRequest = async (number: number) => {
    const repository = await this.service.RepositoryURL(this.state.repository);
    await this.service.OpenURL(`${repository}/pull/${number}`);
  };

  readonly openURL = (url: string) => void this.service.OpenURL(url);
  readonly quit = () => this.service.Quit();
  readonly startWork = (plan: string) => this.service.StartWork(this.state.repository, plan);
  readonly copyText = (text: string) => this.service.CopyText(text);
}
