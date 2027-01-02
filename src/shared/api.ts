// What the window may ask of the main process and what it is told. The names
// are those of the Go service the old app had.
import type { PairingCode, PhoneState } from "./phone";
import type {
  Crew,
  CrewLog,
  CrewReport,
  Decision,
  FirstmateEvent,
  FirstmateTurn,
  GateResult,
  InboxData,
  Message,
  Plan,
  PlanChecks,
  PlanDetail,
  Setup,
  SoFar,
  Steered,
  SyncResult,
  TurnEvent,
  Work,
} from "./types";

/** Calls are the calls of the window. Each rejects with the reason. */
export interface Calls {
  LastRepository(): Promise<string>;
  ChooseRepository(): Promise<string>;
  /** The open repositories, the one that was added last first. */
  Repositories(): Promise<string[]>;
  /** Keeps a repository among them, and as the one on the screen, for the next start. It returns them. */
  RememberRepository(dir: string): Promise<string[]>;
  /** Opens a repository, if it is not open, and shows it. The others stay open. */
  OpenRepository(dir: string): Promise<void>;
  /** Opens a repository that is not on the screen, if it is not open, and tells of its crewmates at once. */
  FollowRepository(dir: string): Promise<void>;
  /** Closes a repository for everybody and takes it out of the list. Work that the app does there goes on. */
  CloseRepository(dir: string): Promise<void>;
  /** Says which plan is open, "" for none. Claude stops answering on the one that was, unless it is open elsewhere. */
  ShowPlan(dir: string, plan: string): Promise<void>;
  SetFocused(focused: boolean): Promise<void>;
  SyncNow(dir: string): Promise<SyncResult>;
  /** Says what a repository without plans needs; null when it has plans now. */
  Prepare(dir: string): Promise<Setup | null>;
  /** Starts BeforeCode in the repository. alone lets the developer approve their own plans. */
  SetUp(dir: string, alone: boolean): Promise<void>;
  Plans(dir: string): Promise<Plan[]>;
  Plan(dir: string, id: string): Promise<PlanDetail>;
  /** The newest plan check of each pull request of a plan. It asks GitHub for a plan that is worked on. */
  PlanChecks(dir: string, id: string): Promise<PlanChecks>;
  /** Has an open pull request of a plan checked against plan.md. It returns when the check began or waits for its turn. */
  StartCheck(dir: string, id: string, pr: number): Promise<void>;
  Inbox(dir: string): Promise<InboxData>;
  Work(dir: string): Promise<Work>;
  /** The session of a crewmate from the offset after on; -1 begins at its tail. */
  CrewLog(dir: string, id: string, after: number): Promise<CrewLog>;
  /** Says text to a crewmate, exactly as typed. */
  SteerCrewmate(dir: string, id: string, text: string): Promise<Steered>;
  StopCrewmate(dir: string, id: string): Promise<void>;
  /** The reports of a crewmate for a question, whole and oldest first (#326). */
  CrewReports(dir: string, id: string): Promise<CrewReport[]>;
  /** Allows a crewmate at its cost limit so many dollars more, which starts it again. */
  AllowCrewmate(dir: string, id: string, dollars: number): Promise<void>;
  /** Closes a crewmate for a question: its worktree goes, its reports stay. */
  CloseCrewmate(dir: string, id: string): Promise<void>;
  /** Starts everything in the clone that waits at the limit of the Claude subscription (#323). */
  ResumeCrew(dir: string): Promise<void>;
  /** Turns auto resume on or off for the developer, in this clone. */
  SetAutoResume(dir: string, on: boolean): Promise<void>;
  Comment(dir: string, id: string, ref: string, body: string): Promise<Message>;
  Ask(dir: string, id: string, to: string[], ref: string, body: string): Promise<Message>;
  Reply(dir: string, messageID: string, to: string[], body: string): Promise<Message>;
  AnswerQuestion(dir: string, messageID: string, body: string): Promise<Message>;
  SkipQuestion(dir: string, messageID: string): Promise<Message>;
  Submit(dir: string, id: string): Promise<GateResult>;
  Approve(dir: string, id: string, note: string): Promise<GateResult>;
  /** Saves plan.md of a draft as its author typed it, in place of before, the text that the edit began with. */
  SavePlan(dir: string, id: string, text: string, before: string): Promise<void>;
  /** The same for the Intent, with its front matter. */
  SaveIntent(dir: string, id: string, text: string, before: string): Promise<void>;
  AskClaude(dir: string, plan: string, ref: string, body: string): Promise<Message>;
  AskClaudeAgain(dir: string, plan: string, messageID: string, body: string): Promise<Message>;
  Answer(dir: string, plan: string, question: string): Promise<void>;
  Answering(dir: string, plan: string): Promise<string>;
  /** The running answer of Claude on a plan with its text so far, or the last one when it failed; no events for none. */
  AnswerSoFar(dir: string, plan: string): Promise<SoFar<TurnEvent>>;
  StopAnswer(dir: string, plan: string): Promise<void>;
  SendToFirstmate(dir: string, message: string): Promise<number>;
  /** Stops the turn of the First mate that runs in this repository. */
  StopFirstmate(dir: string): Promise<void>;
  FirstmateLog(dir: string): Promise<FirstmateTurn[]>;
  /** The messages to the First mate that wait and run, and the last ones that ended, each with its last event. */
  FirstmateSoFar(dir: string): Promise<SoFar<FirstmateEvent>>;
  /** The final Gates that the developer asked the First mate for, and that wait for their press. */
  FirstmateDecisions(dir: string): Promise<Decision[]>;
  /** Takes the Gate of a card, or with yes false takes the card away. reason is as in Done. */
  DecideFirstmate(dir: string, id: number, yes: boolean, reason: string): Promise<void>;
  /** Marks a plan done for good. reason is why it needs no plan check, "" unless a required one is missing. */
  Done(dir: string, id: string, reason: string): Promise<void>;
  /** Accepts all that a plan check found, with the reason. */
  AcceptFindings(dir: string, check: string, reason: string): Promise<void>;
  /** Ends a conflict: keeps the documents of this clone, or with mine false those of the others, and syncs. */
  KeepDocuments(dir: string, mine: boolean): Promise<void>;
  /** The page of the repository on GitHub. */
  RepositoryURL(dir: string): Promise<string>;
  /** Opens a link in the system browser. */
  OpenURL(url: string): Promise<void>;
  /** Has the app work on an approved plan. */
  StartWork(dir: string, plan: string): Promise<void>;
  /** Puts text on the clipboard. */
  CopyText(text: string): Promise<void>;
  /** Ends the app, and with it the turns that run. Closing the window does not. */
  Quit(): Promise<void>;
  /** How Phone access is: whether it is on, what is missing for it, and the paired devices. */
  PhoneAccess(): Promise<PhoneState>;
  /** Lets paired devices in at this port of the address in the tailnet, 0 for a free one. What is missing says PhoneAccess. */
  TurnOnPhone(port: number): Promise<void>;
  TurnOffPhone(): Promise<void>;
  /** A code that pairs one device. */
  NewDeviceCode(): Promise<PairingCode>;
  /** Takes the rights of a paired device away, at once. */
  RevokeDevice(id: string): Promise<void>;
}

/** The calls of the app itself. The others act on the computer. */
export type ServiceCalls = Omit<Calls, "OpenURL" | "CopyText" | "Quit" | "PhoneAccess" | "TurnOnPhone" | "TurnOffPhone" | "NewDeviceCode" | "RevokeDevice">;

export type CallName = keyof Calls;

/** ArgKind is the type of an argument, checked where a call arrives: a number is whole, and dollars are above 0 and may have cents. */
export type ArgKind = "string" | "strings" | "boolean" | "number" | "dollars";

/** The calls with the types of their arguments. */
export const calls: Record<CallName, readonly ArgKind[]> = {
  LastRepository: [],
  ChooseRepository: [],
  Repositories: [],
  RememberRepository: ["string"],
  OpenRepository: ["string"],
  FollowRepository: ["string"],
  CloseRepository: ["string"],
  ShowPlan: ["string", "string"],
  SetFocused: ["boolean"],
  SyncNow: ["string"],
  Prepare: ["string"],
  SetUp: ["string", "boolean"],
  Plans: ["string"],
  Plan: ["string", "string"],
  PlanChecks: ["string", "string"],
  StartCheck: ["string", "string", "number"],
  Inbox: ["string"],
  Work: ["string"],
  CrewLog: ["string", "string", "number"],
  SteerCrewmate: ["string", "string", "string"],
  StopCrewmate: ["string", "string"],
  CrewReports: ["string", "string"],
  AllowCrewmate: ["string", "string", "dollars"],
  CloseCrewmate: ["string", "string"],
  ResumeCrew: ["string"],
  SetAutoResume: ["string", "boolean"],
  Comment: ["string", "string", "string", "string"],
  Ask: ["string", "string", "strings", "string", "string"],
  Reply: ["string", "string", "strings", "string"],
  AnswerQuestion: ["string", "string", "string"],
  SkipQuestion: ["string", "string"],
  Submit: ["string", "string"],
  Approve: ["string", "string", "string"],
  SavePlan: ["string", "string", "string", "string"],
  SaveIntent: ["string", "string", "string", "string"],
  AskClaude: ["string", "string", "string", "string"],
  AskClaudeAgain: ["string", "string", "string", "string"],
  Answer: ["string", "string", "string"],
  Answering: ["string", "string"],
  AnswerSoFar: ["string", "string"],
  StopAnswer: ["string", "string"],
  SendToFirstmate: ["string", "string"],
  StopFirstmate: ["string"],
  FirstmateLog: ["string"],
  FirstmateSoFar: ["string"],
  FirstmateDecisions: ["string"],
  DecideFirstmate: ["string", "number", "boolean", "string"],
  Done: ["string", "string", "string"],
  AcceptFindings: ["string", "string", "string"],
  KeepDocuments: ["string", "boolean"],
  RepositoryURL: ["string"],
  StartWork: ["string", "string"],
  OpenURL: ["string"],
  CopyText: ["string"],
  Quit: [],
  PhoneAccess: [],
  TurnOnPhone: ["number"],
  TurnOffPhone: [],
  NewDeviceCode: [],
  RevokeDevice: ["string"],
};

export const callNames = Object.keys(calls) as CallName[];

/** Events are what the main process tells the window. */
export interface Events {
  sync: SyncResult;
  turn: TurnEvent;
  firstmate: FirstmateEvent;
  work: Work;
  crew: Crew;
  /** A plan check by hand of the repository began, waits, failed or ended. */
  checks: { repository: string };
  decisions: { repository: string; decisions: Decision[] };
  /** A repository came into the list or went out of it, which are all now. */
  repositories: { repository: string; repositories: string[] };
}

export type EventName = keyof Events;

export const eventNames: readonly EventName[] = ["sync", "turn", "firstmate", "work", "crew", "checks", "decisions", "repositories"];

/**
 * Answer is what an IPC handler returns. Electron puts its own words before
 * the text of an error thrown in a handler, so an error travels as a value.
 */
export type Answer<T> = { ok: true; value: T } | { ok: false; error: string };

/** The IPC channel of a call and of an event. */
export const callChannel = (name: CallName) => `call:${name}`;
export const eventChannel = (name: EventName) => `event:${name}`;

/** Bridge is what the preload script puts on window.bfc, and nothing else. */
export interface Bridge {
  calls: { [K in CallName]: (...args: Parameters<Calls[K]>) => Promise<Answer<Awaited<ReturnType<Calls[K]>>>> };
  /** on calls listener for each event of this name; the result ends that. */
  on<K extends EventName>(name: K, listener: (data: Events[K]) => void): () => void;
}
