// What an approved plan does or waits for, its Tasks and the steps after the
// last one. Nothing here reads or writes. What the Runner of the app does with
// a plan stands above it (crewside.ts).
import type { Person, WorkPhase, WorkStep, WorkTask } from "@shared/types";
import { prerequisites, tasksOf } from "./actions";
import type { CountingCheck } from "./check";
import { discussion } from "./discussion";
import { samePerson, trim, type PlanHandoff, type PlanMessage } from "./format";
import { blockingOf, type ChangeReview } from "./review";
import type { Status } from "./state";

/** A pull request of a plan, as GitHub reports it. One closed without a merge does not count (ADR 0026). */
export interface PullRequest {
  number: number;
  /** Its newest commit. */
  head: string;
  state: "open" | "merged" | "closed";
}

/** PlanFacts is what the phase of a plan and what waits for a person come from. */
export interface PlanFacts {
  id: string;
  title: string;
  labels: string[];
  /** With the Short ID that the plan is shown under. */
  status: Status;
  plan: string | null;
  messages: PlanMessage[];
  handoffs: PlanHandoff[];
  checks: CountingCheck[];
  reviews: ChangeReview[];
  pulls: PullRequest[];
  /** Why the pull requests are not known, "" when they are. */
  unread: string;
  /** The plans of the clone are never pushed (Local mode), so there is no pull request. */
  local?: boolean;
}

/** hasWork says that Tasks of a plan in this state are worked on. */
export const hasWork = (state: string) => state === "approved" || state === "in-progress";

/** firstLine is the first line with a text in it. */
export const firstLine = (text: string) => text.split("\n").map(trim).find(Boolean) ?? "";

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** completed says that the plan has Tasks and that each is completed. */
export function completed({ status, plan }: Pick<PlanFacts, "status" | "plan">): boolean {
  const tasks = tasksOf(status, plan);
  return tasks.length > 0 && tasks.every((task) => task.state === "completed");
}

/** merges are the numbers of the merged pull requests, and whether all that count are merged. */
export function merges(pulls: PullRequest[]): { merged: number[]; all: boolean } {
  const merged = pulls.filter((one) => one.state === "merged").map((one) => one.number).sort((a, b) => a - b);
  return { merged, all: merged.length > 0 && !pulls.some((one) => one.state === "open") };
}

/** openPull is the newest open pull request, 0 without one. */
export const openPull = (pulls: PullRequest[]) => Math.max(0, ...pulls.filter((one) => one.state === "open").map((one) => one.number));

/** names says that the note names the Question. An agent may write its ULID in lower case. */
const names = (note: string, question: string) => note.toUpperCase().includes(question);

/**
 * blockedOn are the open Questions to the plan author that each Blocked Task
 * waits for: its last Handoff names them (ADR 0037).
 */
export function blockedOn({ status, handoffs, messages }: Pick<PlanFacts, "status" | "handoffs" | "messages">): Map<string, PlanMessage[]> {
  const open = new Set(discussion(messages).filter((m) => m.answered === false).map((m) => m.id));
  const questions = messages.filter((m) => open.has(m.id) && m.to.some((to) => samePerson(to, status.author.email)));
  const found = new Map<string, PlanMessage[]>();
  for (const [id, task] of status.tasks) {
    const note = task.state === "paused" && handoffs.find((one) => one.id === task.handoff)?.note;
    const asks = note ? questions.filter((q) => names(note, q.id)) : [];
    if (asks.length) found.set(id, asks);
  }
  return found;
}

/** noteOf is the first line of a Handoff, "" without it. */
export const noteOf = (handoffs: PlanHandoff[], id: string) => firstLine(handoffs.find((one) => one.id === id)?.note ?? "");

/** stoppedOn says that an agent gave the Task back because it could not go on, and not for a Question, open or answered. */
export function stoppedOn({ handoffs, messages }: Pick<PlanFacts, "handoffs" | "messages">, handoff: string): boolean {
  const last = handoffs.find((one) => one.id === handoff);
  return !!last?.agent && !messages.some((m) => m.to.length && names(last.note, m.id));
}

/** tasksShown are the Tasks as the window shows them. */
export const tasksShown = ({ status, plan }: Pick<PlanFacts, "status" | "plan">): WorkTask[] =>
  tasksOf(status, plan).map(({ id, text, state, holder, agent, since }, i, all) => ({
    id,
    text,
    state,
    holder: state === "open" ? null : holder,
    agent,
    since: since || null,
    waits_for: prerequisites(all, i).filter((one) => status.tasks.get(one)?.state !== "completed"),
  }));

/** stepsOf are the Change review and the pull request, once they began. */
export function stepsOf({ reviews, pulls }: Pick<PlanFacts, "reviews" | "pulls">): WorkStep[] {
  const steps: WorkStep[] = [];
  const review = reviews.at(-1);
  if (review) steps.push({ step: "change-review", state: review.verdict === "pass" ? "passed" : "blocked", round: review.round, verdict: review.verdict, number: 0 });
  const [open, merged] = [openPull(pulls), merges(pulls).merged.at(-1) ?? 0];
  if (open || merged) steps.push({ step: "pull-request", state: open ? "open" : "merged", round: 0, verdict: "", number: open || merged });
  return steps;
}

/**
 * phaseOf is the Plan phase of a plan that the Runner does not work on, null
 * for one that is neither approved nor in progress. The order is the rule: what
 * a person has to decide comes before work that goes on beside it.
 */
export function phaseOf(facts: PlanFacts): WorkPhase | null {
  const { status, handoffs, checks, reviews, pulls, unread } = facts;
  if (!hasWork(status.state)) return null;
  const says = (name: string, message: string, waits: Person[] = [status.author], more: Partial<WorkPhase> = {}): WorkPhase => ({ name, message, waits_on: waits, start: false, ...more });
  const tasks = tasksOf(status, facts.plan);
  const over = completed(facts);

  const blocked = blockedOn(facts);
  const asks = tasks.filter((task) => blocked.has(task.id)).map((task) => `${task.id} asks: “${firstLine(blocked.get(task.id)![0].body)}”`);
  if (asks.length) return says("asking", asks.join("; "));

  const found = checks.filter((one) => one.findings.length && !one.acknowledged).map((one) => `pull request #${one.check.pr} has ${plural(one.findings.length, "Finding", "Findings")}`);
  if (found.length) return says("findings", `The plan check of ${found.join(", of ")} to look at.`);

  const { merged, all } = merges(pulls);
  const named = merged.map((n) => `#${n}`).join(", ");
  if (all) return says("merged", `${merged.length === 1 ? `Pull request ${named} is` : `Pull requests ${named} are`} merged; the plan can be marked done.`, undefined, { done: true });

  const held = tasks.filter((task) => task.state === "claimed").map((task) => `${task.id} by ${task.holder.name || task.holder.email}${task.agent && ` with ${task.agent}`}`);
  if (held.length) return says("working", `In progress: ${held.join(", ")}.`, []);

  const start = { start: true };
  const review = reviews.at(-1);
  const blocking = blockingOf(review?.findings ?? []).length;
  if (blocking) return says("review-blocked", `Round ${review!.round} of the Change review has ${plural(blocking, "blocking Review finding", "blocking Review findings")}.`, undefined, start);

  const open = openPull(pulls);
  if (over && open) return says("merge", `Pull request #${open} is open and waits for its merge.`);

  const paused = tasks.filter((task) => task.state === "paused").map((task) => [`${task.id} is Paused`, noteOf(handoffs, task.handoff)].filter(Boolean).join(": "));
  if (paused.length) return says("stopped", paused.join("; "), undefined, start);

  // The change may be merged by hand, so each of these can be done.
  const done = { done: true };
  if (over && facts.local) return says("no-pull-request", "Every Task is completed. Merge the branch of the plan yourself, then mark the plan done.", undefined, done);
  if (over && unread) return says("merge", `Every Task is completed, but the pull request could not be read: ${firstLine(unread)}`, undefined, done);
  if (over) return says("no-pull-request", "Every Task is completed, but no pull request is open or merged.", undefined, { ...start, ...done });
  if (!tasks.length) return says("ready", "plan.md has no Tasks.");
  return says("ready", `Nothing works on the plan; open Tasks: ${tasks.filter((task) => task.state === "open").length} of ${tasks.length}.`, undefined, start);
}
