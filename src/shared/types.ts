// The data of the calls and events between the main process and the window.
// A field here is never undefined unless its type says so, and a list is never
// null.

/** Person is an author or a viewer. */
export interface Person {
  name: string;
  email: string;
}

/** Plan is one plan of the list. */
export interface Plan {
  short_id: string;
  title: string;
  state: string;
  author: Person;
  labels: string[];
  last_activity: string;
}

/** Ref is a part of the plan a Message may point at. */
export interface Ref {
  label: string;
  ref: string;
}

/** PlanDetail is one plan with all that its page shows. */
export interface PlanDetail {
  id: string;
  short_id: string;
  title: string;
  state: string;
  author: Person;
  labels: string[];
  created: string | null;
  last_activity: string;
  approvals: number;
  required_approvals: number;
  intent: string;
  plan: string | null;
  acceptance_criteria: string[];
  refs: Ref[];
  messages: Message[];
  approvers: string[];
  /**
   * The Approvals that an agent carried out on the approver's own words
   * (ADR 0049).
   */
  approvals_in_words: ApprovalInWords[];
  /** What the viewer may do now. */
  actions: Action[];
  /** The current git author. */
  viewer: Person;
}

/**
 * ApprovalInWords is an Approval that an agent carried out: who gave it, the
 * harness, and the words that asked for it.
 */
export interface ApprovalInWords {
  email: string;
  agent: string;
  words: string;
}

/**
 * Action is an action on a plan: whether the viewer may take it now
 * and, when not, why.
 */
export interface Action {
  name: string;
  allowed: boolean;
  reason: string;
}

/**
 * Message is a Message of the Discussion.
 */
export interface Message {
  id: string;
  author: Person;
  at: string;
  agent: string;
  to: string[];
  reply_to: string;
  ref: string;
  options: string[];
  recommended: string | null;
  skipped: boolean;
  body: string;
  /** Set for a Question only. */
  answered: boolean | null;
  skipped_by: Person | null;
}

/**
 * GateResult is the plan after a Gate of the Desktop app.
 */
export interface GateResult {
  short_id: string;
  state: string;
  approvals: number;
  required_approvals: number;
  approvers: string[];
}

/** PlanChecks are the plan checks of a plan, by its pull requests. */
export interface PlanChecks {
  short_id: string;
  pulls: PullCheck[];
  /** Why GitHub did not say which pull requests the plan has, "" when it did or was not asked. */
  unread: string;
}

/** PullCheck is a pull request of a plan with its newest plan check, the only one that counts. */
export interface PullCheck {
  pr: number;
  /** "open", "merged" or "closed", "" when it is not known. */
  state: string;
  check: PlanCheck | null;
  /** The window offers to start a check: the pull request is open and has no valid one. */
  start: boolean;
  /** What the check that was started by hand does now, null when none was or it has ended. */
  running: { waits: string } | null;
  /** Why the last check that was started by hand has no result, "" otherwise. */
  error: string;
}

/** PlanCheck is what an agent found when it compared a pull request with plan.md. */
export interface PlanCheck {
  id: string;
  at: string;
  /** The commit that it read. */
  head: string;
  /** Why it does not count for the plan and the pull request as they are now, "" when it does. */
  stale: string;
  /** Each has one of the two; the other is "". */
  findings: { criterion: string; out_of_scope: string }[];
  /** The criteria that it could not verify. */
  unverified: string[];
  /** Markdown of the agent. */
  summary: string;
  acknowledged: { author: Person; at: string; reason: string } | null;
}

/** InboxData is what waits for the developer, and their work. */
export interface InboxData {
  identity: Person;
  findings: InboxFinding[];
  reviews: InboxPlan[];
  /** The drafts that wait only for the developer to submit them (#265). */
  submits: InboxSubmit[];
  merges: InboxMerge[];
  /** The Paused Tasks that wait on a person (#235). */
  blocked: InboxPlan[];
  questions: InboxQuestion[];
  work: InboxWork;
}

export interface InboxPlan {
  plan: string;
  short_id: string;
  title: string;
}

/**
 * InboxSubmit is a draft to submit. approve says that its author may approve
 * it in the same step (ADR 0049).
 */
export interface InboxSubmit extends InboxPlan {
  approve: boolean;
}

export interface InboxFinding extends InboxPlan {
  pr: number;
  check: string;
  criterion: string;
  out_of_scope: string;
}

export interface InboxMerge extends InboxPlan {
  pr: number;
}

export interface InboxQuestion extends InboxPlan {
  id: string;
  author: Person;
  at: string;
  to: string[];
  ref: string;
  body: string;
  /**
   * The likely answers, and the one the asker recommends, "" when none;
   * grill says it may be skipped (#265).
   */
  options: string[];
  recommended: string;
  grill: boolean;
}

export interface InboxTask {
  id: string;
  text: string;
  state: string;
  holder: Person | null;
  agent: string;
}

export interface InboxYourPlan extends InboxPlan {
  labels: string[];
  state: string;
  done: InboxTask[];
  now: InboxTask[];
  next: InboxTask[];
}

export interface InboxWorkTask extends InboxPlan {
  task: InboxTask;
}

export interface InboxPausedTask extends InboxWorkTask {
  note: string;
}

export interface InboxWork {
  yours: InboxYourPlan[];
  ready: InboxWorkTask[];
  paused: InboxPausedTask[];
  alone: boolean;
}

/** Work is what goes on with all plans. */
export interface Work {
  repository: string;
  /**
   * Grows with each read, so that the window never replaces an answer with an
   * older one.
   */
  seq: number;
  viewer: Person;
  plans: WorkPlan[];
}

/** WorkPlan is one plan of it. */
export interface WorkPlan {
  short_id: string;
  title: string;
  state: string;
  /** Null for a plan that is neither approved nor in progress. */
  phase: WorkPhase | null;
  tasks: WorkTask[];
  steps: WorkStep[];
}

/** WorkPhase is the Plan phase. */
export interface WorkPhase {
  name: string;
  message: string;
  waits_on: Person[];
  /** The window offers to mark the plan done. */
  done?: boolean;
  /** The window offers to start the work in the app. */
  start?: boolean;
}

/** WorkTask is a Task with since when it has its state and the Tasks it waits for. */
export interface WorkTask {
  id: string;
  text: string;
  state: string;
  holder: Person | null;
  agent: string;
  since: string | null;
  waits_for: string[];
  /** Why its crewmate in this clone is Queued (#323); undefined when none is. */
  queued?: CrewWait;
}

/** WorkStep is the Change review or the pull request after the last Task. */
export interface WorkStep {
  step: string;
  state: string;
  round: number;
  verdict: string;
  number: number;
}

/** Crew has the crewmates of the clone (#322). */
export interface Crew {
  repository: string;
  crewmates: Crewmate[];
  /** The plans that the runner finished. */
  finished?: { short_id: string; at: string }[];
  /** The open crewmates for a question (#326), oldest first. */
  questions?: CrewQuestion[];
  /** Those of both kinds that are Queued (#323), which are in no other list. */
  queued?: { crewmates: Crewmate[]; questions: CrewQuestion[] };
  /** What waits at the limit of the Claude subscription, null when nothing does. */
  limit?: CrewLimit | null;
}

/** CrewWait says why a crewmate is Queued: reason is "room" on this computer, or "limit" of the subscription with its reset when that is known. */
export interface CrewWait {
  reason: string;
  since: string;
  reset?: string | null;
}

/** CrewLimit is the limit of the Claude subscription, at which work of this clone waits. */
export interface CrewLimit {
  since: string;
  /** When it resets, null when Claude Code did not say. */
  reset: string | null;
  /** The IDs of the crewmates that wait, and <Short ID>/<step> for a step after the last Task. */
  waiting: string[];
  /** Whether all of it goes on by itself; next is when one tries again, null while one does. */
  auto_resume: boolean;
  next: string | null;
}

/** CrewCost is what a crewmate cost, in dollars, over all its sessions. */
export interface CrewCost {
  spent: number;
  /** All that it may cost, null without a limit. */
  limit: number | null;
  /** The limit once more, which one press allows; null without a limit. */
  allow: number | null;
}

/** CrewQuestion is a crewmate that answers a question and has no plan (#326). What is not known is null. */
export interface CrewQuestion {
  /** crew-<4 characters> */
  id: string;
  /** What it finds out, in one sentence. */
  goal: string;
  /** The words with which the developer asked. */
  words: string;
  /** "queued", "working", "stopped", "stuck", "interrupted", "answered" or "closed". */
  state: string;
  /** Who stopped it, "developer", "firstmate", "limit" of its cost or "spend", when the account may spend no more, else null. */
  stopped_by: string | null;
  /** Why it is Queued. */
  wait?: CrewWait;
  model: string | null;
  start: string | null;
  last_activity: string | null;
  quiet: boolean;
  last_report: string | null;
  /** Its newest report: "answer", "stuck", "limit" or "spend". */
  report: { id: string; kind: string } | null;
  cost: CrewCost;
  last_entry: CrewEntry | null;
}

/** CrewReport is a report of a crewmate for a question, whole; sure is "high", "medium" or "low" for an answer. */
export interface CrewReport {
  id: string;
  kind: string;
  sure: string;
  text: string;
  at: string;
}

/** Crewmate is the session of one Task that the runner of this clone started. What is not known is null. */
export interface Crewmate {
  /** <Short ID>/T-<n> */
  id: string;
  short_id: string;
  title: string;
  task: string;
  text: string;
  /** "queued", "working", "stopped", "stuck", "interrupted", "paused", "blocked" or "completed". */
  state: string;
  /** Who stopped it, "developer", "firstmate", at its cost limit "limit" or, when the account may spend no more, "spend", else null. */
  stopped_by?: string | null;
  /** Why it is Queued. */
  wait?: CrewWait;
  model: string | null;
  start: string | null;
  end: string | null;
  last_activity: string | null;
  /** It works and said nothing for 20 minutes. */
  quiet: boolean;
  last_report: string | null;
  /** Its newest report (#325): "done", "stuck", "decision", "limit" or "spend"; null or undefined without one. */
  report?: { id: string; kind: string } | null;
  /** It is stuck and the First mate did not help: it waits for the developer. The app sets it. */
  unhelped?: boolean;
  /** What it cost. */
  cost?: CrewCost;
  /** The last text or tool call of a working one, cut to a line. */
  last_entry: CrewEntry | null;
}

/** CrewEntry is one line of a session: a text, a tool call, a result, an error, words that someone said to the crewmate or a note of the app. */
export interface CrewEntry {
  at: string | null;
  kind: string;
  text: string;
  tool: string;
  tool_id: string;
  input: Record<string, unknown>;
  /** Of words: their ID and who said them, "developer" or "firstmate". */
  id?: string;
  from?: string;
}

/** CrewWords are words that a crewmate has not read. */
export interface CrewWords {
  id: string;
  from: string;
  text: string;
}

/** CrewLog is a part of a session; next is where the next part begins. */
export interface CrewLog {
  id: string;
  entries: CrewEntry[];
  /** All words not read yet, oldest first. */
  unread?: CrewWords[];
  next: number;
}

/** Steered is what became of the words with the ID words: "read", "waiting" or "starting". */
export interface Steered {
  words: string;
  state: string;
}

/**
 * FirstmateLogEvent is one text or tool event of a turn in the log. The
 * window shows them only in the conversation view.
 */
export interface FirstmateLogEvent {
  kind: string;
  text: string;
  tool: string;
  input: Record<string, unknown>;
}

/** FirstmateTurn is one turn of the conversation. */
export interface FirstmateTurn {
  at: string;
  message: string;
  reply: string;
  events: FirstmateLogEvent[];
  error: string;
}

/** Setup is what a repository without plans has. The developer decides whether BeforeCode starts there. */
export interface Setup {
  /** It has a config already, which stays as it is. */
  config: boolean;
  /** The remote that gets the plans, "" when they stay in this clone. */
  remote: string;
  /** Why the remote could not be asked for plans: until then nothing can start. */
  error: string;
}

/** SyncResult is the outcome of one sync. */
export interface SyncResult {
  repository: string;
  ok: boolean;
  /** Set when the pull brought something new. */
  changed: boolean;
  /**
   * The first line of the error; conflict is set when the local and remote
   * plans differ in the same files.
   */
  error: string;
  conflict: boolean;
  /** The documents that both sides changed differently. */
  conflicts: Conflict[];
  /** The plans of this clone are never pushed (Local mode). */
  local: boolean;
  at: string;
}

/** Conflict is a document of a plan that waits until a person keeps one version. */
export interface Conflict {
  short_id: string;
  title: string;
  document: "plan.md" | "intent.md";
}

/**
 * SoFar is what a client that joins or comes back has to know of events that
 * it did not hear: folded from nothing, events give what a client shows that
 * heard all of them. seq is the last event that is in it; later ones follow.
 */
export interface SoFar<Event> {
  seq: number;
  events: Event[];
}

/**
 * TurnEvent reports a Claude turn on a Question to the window: kind is
 * "started", "text" (a line the agent wrote, in text), "answered" (reply is
 * the reply Message), "stopped", or "failed" (error says why;
 * missingClaude is set when the claude command is not installed).
 */
export interface TurnEvent {
  /** Numbers the events, for SoFar. */
  seq: number;
  repository: string;
  plan: string;
  question: string;
  kind: "started" | "text" | "answered" | "stopped" | "failed";
  text: string;
  error: string;
  missingClaude: boolean;
  installURL: string;
  reply: Message | null;
}

/**
 * Decision is a final Gate that the developer asked the First mate for. Nothing
 * is written before they press its button.
 */
export interface Decision {
  id: number;
  gate: "close" | "done";
  /** The ULID of the plan. */
  plan: string;
  short_id: string;
  title: string;
  /** The words with which they asked. */
  words: string;
}

/**
 * FirstmateEvent reports one message or wake of the First mate to the window.
 * kind is "queued" (message is the developer's text; a wake has none),
 * "started" (the turn runs: show the working mark), "answered" (reply is the
 * final reply), "failed" (error is the first line of why), "stopped",
 * or "idle" (a wake that started no turn: forget it). The id is the same for
 * all events of one message.
 */
export interface FirstmateEvent {
  /** Numbers the events, for SoFar. */
  seq: number;
  id: number;
  /** When the run began, before the turn in the log; of a queued message, when it came. */
  at: string;
  repository: string;
  kind: "queued" | "started" | "answered" | "failed" | "stopped" | "idle";
  wake: boolean;
  message: string;
  reply: string;
  error: string;
}
