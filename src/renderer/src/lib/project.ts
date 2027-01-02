// One open repository in the window: its state and what changes it. It lives as
// long as the repository is in the list, so that one that is not on the screen
// goes on and is there at once (ADR 0129). Every call names its own repository,
// also when the developer changes to another one before the call has ended.
import type { Calls, Events } from "@shared/api";
import type { CrewLimit, Crewmate, Decision, CrewQuestion, FirstmateTurn, InboxData, Plan, PlanChecks, PlanDetail, Setup, SyncResult, Work } from "@shared/types";
import { errorText } from "./action";
import { applyTurn, type Turn } from "./claude";
import type { Doc, Edit } from "./edit";
import { applyFirstmate, working, type Exchange } from "./firstmate";
import { Follow } from "./follow";

/** What the window knows of one open repository. */
export interface ProjectState {
  /** Its folder. */
  repository: string;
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
}

/** editKey names a document of a plan. */
const editKey = (plan: string, doc: Doc) => `${plan}\n${doc}`;

/** editsOf are the edits of the open plan. */
export function editsOf({ current, edits }: ProjectState): Partial<Record<Doc, Edit>> {
  const of = (doc: Doc) => edits[editKey(current?.short_id ?? "", doc)];
  return { plan: of("plan"), intent: of("intent") };
}

/** atWork says whether the First mate, a crewmate or an answer of Claude works there. */
export const atWork = ({ exchanges, crew, questions, turn }: ProjectState): boolean => working(exchanges) || turn?.status === "running" || [...crew, ...questions].some((c) => c.state === "working");

const empty: Omit<ProjectState, "repository" | "edits"> = {
  plans: null,
  setup: null,
  inbox: null,
  exchanges: [],
  conversation: [],
  logError: "",
  error: "",
  loading: false,
  current: null,
  checks: null,
  turn: null,
  lastSync: null,
  work: null,
  workError: "",
  crew: [],
  decisions: [],
  questions: [],
  limit: null,
  crewmate: null,
};

export class Project {
  state: ProjectState;
  /** Numbers the clicks that open or leave a plan: only the last one counts. */
  private opening = 0;
  /** Numbers the reads of the plan checks: an older answer never replaces a newer one. */
  private checksRead = 0;
  private gone = false;
  private readonly firstmate = new Follow<Events["firstmate"]>();
  private readonly answers = new Follow<Events["turn"]>();
  /** Counts the events with the cards: a read that began before one is older than it. */
  private decided = 0;

  constructor(
    readonly dir: string,
    private readonly service: Calls,
    /** Whether it is on the screen. */
    private readonly shown: () => boolean,
    private readonly changed: () => void,
    /** Called after it did open for the first time. */
    private readonly remember: (dir: string) => Promise<void>,
  ) {
    this.state = { ...empty, repository: dir, edits: {} };
  }

  private set(change: Partial<ProjectState>): void {
    this.state = { ...this.state, ...change };
    this.changed();
  }

  /** hear takes an event of this repository. */
  readonly hear = {
    sync: (r: Events["sync"]) => {
      this.set({ lastSync: r });
      if (r.changed) void this.reload();
    },
    work: (w: Events["work"]) => {
      this.showWork(w);
      // The app may have opened or checked a pull request.
      void this.loadChecks();
    },
    checks: () => void this.loadChecks(),
    decisions: ({ decisions }: Events["decisions"]) => {
      this.decided++;
      this.set({ decisions });
    },
    crew: ({ crewmates, questions = [], queued, limit = null }: Events["crew"]) => {
      const { crewmate } = this.state;
      const crew = [...crewmates, ...(queued?.crewmates ?? [])];
      const asked = [...questions, ...(queued?.questions ?? [])];
      this.set({ crew, questions: asked, limit, crewmate: crewmate && ([...crew, ...asked].find((c) => c.id === crewmate.id) ?? crewmate) });
    },
    turn: (e: Events["turn"]) => {
      if (e.plan !== this.state.current?.short_id || !this.answers.hear(e)) return;
      this.set({ turn: applyTurn(this.state.turn, e) });
      if (e.kind === "answered" || e.kind === "stopped") void this.reload();
    },
    firstmate: (e: Events["firstmate"]) => {
      if (!this.firstmate.hear(e)) return;
      this.set({ exchanges: applyFirstmate(this.state.exchanges, e) });
      // A turn may have written plans, and its turn is in the log.
      if (e.kind === "answered" || e.kind === "failed" || e.kind === "stopped") {
        void this.reload();
        void this.loadConversation();
      }
    },
  };

  /** open reads all of it, and has the app follow it. What was typed in a document stays. */
  async open(): Promise<void> {
    this.opening++;
    this.set({ ...empty, loading: true });
    // Without plans they may be on the remote, and then they are here after this.
    let why = "";
    const setup = await this.service.Prepare(this.dir).catch((e: unknown) => ((why = errorText(e)), null));
    if (setup) return this.set({ setup, loading: false });
    this.loadFirstmate();
    await this.reload();
    this.set({ loading: false, ...(why && !this.state.plans && { error: why }) });
    await this.follow();
  }

  /** follow tells the app that it is on the screen, or that it is in the list only. */
  private async follow(): Promise<void> {
    if (this.gone) return;
    const shown = this.shown();
    void (shown ? this.service.OpenRepository(this.dir) : this.service.FollowRepository(this.dir));
    // Only a folder that did open is offered again.
    if (shown && this.state.plans) await this.remember(this.dir);
  }

  /** enter is called when it comes on the screen. What is known shows at once, and is read once more. */
  async enter(): Promise<void> {
    if (this.state.loading) return; // open goes on, and follows it
    if (!this.state.plans) return this.open();
    const followed = this.follow();
    const { current } = this.state;
    if (current) void this.service.ShowPlan(this.dir, current.short_id);
    void this.reload();
    await followed;
  }

  /**
   * rejoin is called when events may have been lost: it says once more what is
   * shown, and reads all that the events had told. What is shown and typed stays.
   */
  async rejoin(): Promise<void> {
    if (!this.state.plans) return this.open();
    const followed = this.follow();
    const { current } = this.state;
    if (current && this.shown()) void this.service.ShowPlan(this.dir, current.short_id);
    this.loadFirstmate();
    void this.loadAnswer();
    void this.reload();
    await followed;
  }

  /** leave is called when it goes out of the list: a read that ends later does not open it again. */
  leave(): void {
    this.gone = true;
  }

  /** setUp starts BeforeCode in the repository, and opens it. */
  readonly setUp = async (alone: boolean): Promise<void> => {
    await this.service.SetUp(this.dir, alone);
    await this.open();
  };

  /** prepare asks once more what the repository needs, and opens it when it has plans now. */
  readonly prepare = () => this.open();

  readonly refresh = async (): Promise<void> => {
    await this.service.SyncNow(this.dir);
  };

  /** showWork takes the work unless a newer one is shown. */
  private showWork(work: Work): void {
    const { work: shown } = this.state;
    if (shown && work.seq <= shown.seq) return;
    this.set({ work, workError: "" });
  }

  /** loadWork reads on its own: it may ask GitHub, and a failure shows in the list and stops nothing else. */
  private async loadWork(): Promise<void> {
    try {
      this.showWork(await this.service.Work(this.dir));
    } catch (e) {
      this.set({ workError: errorText(e) });
    }
  }

  /** loadChecks reads the plan checks of the open plan on its own: it may ask GitHub. */
  private async loadChecks(): Promise<void> {
    const { current } = this.state;
    if (!current) return;
    const mine = ++this.checksRead;
    const shown = () => mine === this.checksRead && this.state.current?.short_id === current.short_id;
    try {
      const checks = await this.service.PlanChecks(this.dir, current.short_id);
      if (shown()) this.set({ checks });
    } catch (e) {
      if (shown()) this.set({ checks: { short_id: current.short_id, pulls: this.state.checks?.pulls ?? [], unread: errorText(e) } });
    }
  }

  /**
   * reload reads the lists and the open plan again, keeping what is shown when
   * that fails.
   */
  async reload(): Promise<void> {
    void this.loadWork();
    void this.loadChecks();
    try {
      const [plans, inbox] = await Promise.all([this.service.Plans(this.dir), this.service.Inbox(this.dir)]);
      this.set({ plans, inbox, error: "" });
      const id = this.state.current?.short_id;
      if (!id) return;
      const next = await this.service.Plan(this.dir, id);
      if (this.state.current?.short_id === id) this.set({ current: next });
    } catch (e) {
      this.set({ error: errorText(e) });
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

  /** loadFirstmate reads the conversation, the messages that wait and run, and the cards. */
  private loadFirstmate(): void {
    void this.loadConversation();
    void this.firstmate.read(() => this.service.FirstmateSoFar(this.dir)).then((events) => events && this.set({ exchanges: events.reduce(applyFirstmate, []) }));
    const { decided } = this;
    void this.service.FirstmateDecisions(this.dir).then((decisions) => decided === this.decided && this.set({ decisions }), () => {});
  }

  /** loadAnswer reads the answer of Claude that runs on the open plan. With opened it was just opened, and an answer that failed before is none of it. */
  private async loadAnswer(opened = false): Promise<void> {
    const { current } = this.state;
    if (!current) return;
    const events = await this.answers.read(() => this.service.AnswerSoFar(this.dir, current.short_id));
    if (!events || this.state.current?.short_id !== current.short_id) return;
    const turn = events.reduce(applyTurn, null);
    if (!opened || turn?.status === "running") this.set({ turn });
  }

  async loadConversation(): Promise<void> {
    try {
      this.set({ conversation: await this.service.FirstmateLog(this.dir), logError: "" });
    } catch (e) {
      this.set({ logError: errorText(e) });
    }
  }

  async openPlan(id: string): Promise<void> {
    const mine = ++this.opening;
    this.set({ error: "" });
    try {
      const next = await this.service.Plan(this.dir, id);
      if (mine !== this.opening) return;
      // The list opens a plan from another one: that one is left as by going
      // back, and its view is made anew for the next.
      await this.show(id);
      if (mine !== this.opening) return;
      this.set({ current: next, ...(this.state.checks?.short_id !== next.short_id && { checks: null }) });
      void this.loadChecks();
      void this.loadAnswer(true);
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

  /** show tells the app which plan is open now, "" for none. That stops the turn of the plan that is left, but not while another repository is on the screen. */
  private async show(id: string): Promise<void> {
    const { current } = this.state;
    if (this.shown()) await this.service.ShowPlan(this.dir, id);
    if (current?.short_id !== id) this.set({ turn: null });
  }

  /** onPlan runs a call on the open plan and reloads after it. */
  private async onPlan(write: (dir: string, id: string) => Promise<unknown>): Promise<void> {
    const { current } = this.state;
    if (!current) return;
    await write(this.dir, current.short_id);
    await this.reload();
  }

  readonly send = (ref: string, body: string, to: string[]) =>
    this.onPlan((dir, id) => (to.length ? this.service.Ask(dir, id, to, ref, body) : this.service.Comment(dir, id, ref, body)));

  readonly reply = (message: string, body: string, to: string[]) => this.onPlan((dir) => this.service.Reply(dir, message, to, body));

  readonly askClaude = (ref: string, body: string) => this.onPlan((dir, id) => this.service.AskClaude(dir, id, ref, body));

  /** claude is what a Thread can do with Claude, beside the turn. */
  readonly claude = {
    answer: async (question: string) => {
      const { current } = this.state;
      if (current) await this.service.Answer(this.dir, current.short_id, question);
    },
    stop: async () => {
      const { current } = this.state;
      if (current) await this.service.StopAnswer(this.dir, current.short_id);
    },
    askAgain: (message: string, body: string) => this.onPlan((dir, id) => this.service.AskClaudeAgain(dir, id, message, body)),
  };

  /** approve and submit are the Gates on the open plan; a refusal stays in the box and the plan reloads too. */
  readonly approve = async (note: string) => {
    const { current } = this.state;
    if (current) await this.thenReload(() => this.service.Approve(this.dir, current.short_id, note));
  };

  readonly submit = async () => {
    const { current } = this.state;
    if (current) await this.thenReload(() => this.service.Submit(this.dir, current.short_id));
  };

  /** edit keeps what is typed in a document of the open plan; null ends the edit. */
  readonly edit = (doc: Doc, edit: Edit | null): void => {
    const { current } = this.state;
    if (current) this.keepEdit(editKey(current.short_id, doc), edit);
  };

  private keepEdit(key: string, edit: Edit | null): void {
    const { [key]: _, ...others } = this.state.edits;
    this.set({ edits: edit ? { ...others, [key]: edit } : others });
  }

  /** saveEdit saves a document of the open plan. A refusal leaves the edit, and the page shows the plan as it is now. */
  readonly saveEdit = async (doc: Doc): Promise<void> => {
    const { current, edits } = this.state;
    if (!current) return;
    const key = editKey(current.short_id, doc);
    const edit = edits[key];
    if (!edit) return;
    const name = doc === "plan" ? "SavePlan" : "SaveIntent";
    await this.thenReload(() => this.service[name](this.dir, current.short_id, edit.text, edit.before));
    // Somebody may have left the page and typed more meanwhile.
    if (this.state.edits[key] === edit) this.keepEdit(key, null);
  };

  /** decide records what the developer decides on a card; the service wakes the First mate after each. */
  readonly decide = {
    answer: (id: string, body: string) => this.thenReload(() => this.service.AnswerQuestion(this.dir, id, body)),
    skip: (id: string) => this.thenReload(() => this.service.SkipQuestion(this.dir, id)),
  };

  readonly stopFirstmate = () => this.service.StopFirstmate(this.dir);

  /** talk sends a message to the First mate, exactly as typed, and shows the conversation. */
  readonly talk = async (text: string) => {
    await this.service.SendToFirstmate(this.dir, text);
    if (this.state.current) await this.back();
  };

  /** takeGate takes the final Gate of a card, or takes the card away. */
  readonly takeGate = async (id: number, yes: boolean, reason = ""): Promise<void> => {
    await this.service.DecideFirstmate(this.dir, id, yes, reason);
    if (yes) await this.reload();
  };

  /** finish marks the open plan done, with a reason also without a required plan check. */
  readonly finish = (reason: string) => this.onPlan((dir, id) => this.service.Done(dir, id, reason));

  /** startCheck has a pull request of the open plan checked, and shows what became of it also after a refusal. */
  readonly startCheck = async (pr: number): Promise<void> => {
    const { current } = this.state;
    if (!current) return;
    try {
      await this.service.StartCheck(this.dir, current.short_id, pr);
    } finally {
      await this.loadChecks();
    }
  };

  /** acceptFindings accepts all that a plan check found. */
  readonly acceptFindings = (check: string, reason: string) => this.thenReload(() => this.service.AcceptFindings(this.dir, check, reason));

  /** keepDocuments ends a conflict with the documents of one side. */
  readonly keepDocuments = (mine: boolean) => this.thenReload(() => this.service.KeepDocuments(this.dir, mine));

  /** openCrewmate opens the session of a crewmate, closeCrewmate closes it. */
  readonly openCrewmate = (crewmate: Crewmate | CrewQuestion) => this.set({ crewmate });
  readonly closeCrewmate = () => this.set({ crewmate: null });
  readonly readCrewLog = (id: string, after: number) => this.service.CrewLog(this.dir, id, after);

  readonly steerCrewmate = (id: string, text: string) => this.service.SteerCrewmate(this.dir, id, text);
  readonly stopCrewmate = (id: string) => this.service.StopCrewmate(this.dir, id);
  readonly readCrewReports = (id: string) => this.service.CrewReports(this.dir, id);
  readonly allowCrewmate = (id: string, dollars: number) => this.service.AllowCrewmate(this.dir, id, dollars);
  /** endCrewmate closes a crewmate for a question, and its session with it. */
  readonly endCrewmate = (id: string) => this.service.CloseCrewmate(this.dir, id);
  /** resumeCrew starts all that waits at the limit of the subscription. */
  readonly resumeCrew = () => this.service.ResumeCrew(this.dir);
  readonly setAutoResume = (on: boolean) => this.service.SetAutoResume(this.dir, on);

  readonly openPullRequest = async (number: number) => {
    const url = await this.service.RepositoryURL(this.dir);
    await this.service.OpenURL(`${url}/pull/${number}`);
  };

  readonly openURL = (url: string) => void this.service.OpenURL(url);
  readonly startWork = (plan: string) => this.service.StartWork(this.dir, plan);
  readonly copyText = (text: string) => this.service.CopyText(text);
}
