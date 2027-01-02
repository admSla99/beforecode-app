// What a paired device may call (ADR 0130).
import { calls, type CallName } from "@shared/api";

/**
 * "repository" is a call about a repository of the list, which its first
 * argument names. "any" names none. "no" does not exist for a device. A call
 * that is not here does not exist for it either.
 */
export type Allowed = "repository" | "any" | "no";

export const allowed: Record<CallName, Allowed> = {
  // The list belongs to the window: a device chooses among what is there.
  ChooseRepository: "no",
  RememberRepository: "no",
  CloseRepository: "no",
  // These act on the computer. A browser does the first two itself.
  OpenURL: "no",
  CopyText: "no",
  Quit: "no",
  // Who gets in is decided at the computer.
  PhoneAccess: "no",
  TurnOnPhone: "no",
  TurnOffPhone: "no",
  NewDeviceCode: "no",
  RevokeDevice: "no",

  LastRepository: "any",
  Repositories: "any",
  SetFocused: "any",

  OpenRepository: "repository",
  FollowRepository: "repository",
  ShowPlan: "repository",
  SyncNow: "repository",
  Prepare: "repository",
  SetUp: "repository",
  Plans: "repository",
  Plan: "repository",
  PlanChecks: "repository",
  StartCheck: "repository",
  Inbox: "repository",
  Work: "repository",
  CrewLog: "repository",
  SteerCrewmate: "repository",
  StopCrewmate: "repository",
  CrewReports: "repository",
  AllowCrewmate: "repository",
  CloseCrewmate: "repository",
  ResumeCrew: "repository",
  SetAutoResume: "repository",
  Comment: "repository",
  Ask: "repository",
  Reply: "repository",
  AnswerQuestion: "repository",
  SkipQuestion: "repository",
  Submit: "repository",
  Approve: "repository",
  SavePlan: "repository",
  SaveIntent: "repository",
  AskClaude: "repository",
  AskClaudeAgain: "repository",
  Answer: "repository",
  Answering: "repository",
  AnswerSoFar: "repository",
  StopAnswer: "repository",
  SendToFirstmate: "repository",
  StopFirstmate: "repository",
  FirstmateLog: "repository",
  FirstmateSoFar: "repository",
  FirstmateDecisions: "repository",
  DecideFirstmate: "repository",
  Done: "repository",
  AcceptFindings: "repository",
  KeepDocuments: "repository",
  RepositoryURL: "repository",
  StartWork: "repository",
};

/** mayCall is the call with this name when a device may make it, else null. The name comes from outside. */
export function mayCall(name: string, rules: Partial<Record<string, Allowed>> = allowed): { name: CallName; repository: boolean } | null {
  if (!Object.hasOwn(calls, name) || !Object.hasOwn(rules, name)) return null;
  const rule = rules[name];
  return rule === "repository" || rule === "any" ? { name: name as CallName, repository: rule === "repository" } : null;
}
