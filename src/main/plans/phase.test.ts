import { describe, expect, it } from "vitest";
import type { CountingCheck } from "./check";
import type { PlanHandoff, PlanMessage } from "./format";
import { phaseOf, stepsOf, type PlanFacts, type PullRequest } from "./phase";
import type { ChangeReview } from "./review";
import type { Status, TaskState } from "./state";
import { inboxOf } from "./waiting";

// Examples of our own beside the recorded ones: one plan of Ana with T-1 and T-2, and what each thing in it changes.
const [ana, ben] = [{ name: "Ana", email: "ana@example.com" }, { name: "Ben", email: "ben@example.com" }];
const at = "2026-12-01T10:00:00Z";
const doc = "## Context\n\n## Approach\n\n## Affected areas\n\n## Out of scope\n\n## Tasks\n\n- T-1: The client.\n- T-2: The wire.\n\n## Acceptance criteria\n\n- AC-1: It works.\n";

function plan(states: Record<string, TaskState>, more: Partial<Omit<PlanFacts, "status">> = {}, status: Partial<Status> = {}): PlanFacts {
  const tasks = new Map(Object.entries(states).map(([id, state]) => [id, { state, claim: "C", holder: ben, agent: "", handoff: state === "claimed" ? "" : `H-${id}`, since: at }]));
  return {
    id: "01", title: "Pay", labels: [], plan: doc, messages: [], handoffs: [], checks: [], reviews: [], pulls: [], unread: "", ...more,
    status: { state: tasks.size ? "in-progress" : "approved", shortID: "bfc-1aaa", author: ana, created: at, requiredApprovals: 1, selfApproval: false, approvers: [ben.email], tasks, finished: "", mergedPRs: [], skippedCheck: "", ...status },
  };
}
const over = { "T-1": "completed", "T-2": "completed" } as const;
const question = (id: string, more: Partial<PlanMessage> = {}): PlanMessage => ({ id, author: ana, at, agent: "claude-code", to: [ana.email], replyTo: "", ref: "", options: [], recommended: "", skipped: false, body: "\nWhich key?\nThis or that?", ...more });
const handoff = (task: string, note: string, more: Partial<PlanHandoff> = {}): PlanHandoff => ({ id: `H-${task}`, author: ben, at, agent: "claude-code", task, done: false, note, evidence: "", ...more });
const review = (verdict: ChangeReview["verdict"], severities: ("blocking" | "advice")[] = [], round = 1): ChangeReview => ({ id: `R${round}`, at, author: ana, agent: "", model: "", round, verdict, head: "a", base: "b", planBlob: "p", findings: severities.map((severity) => ({ severity, file: "", line: 0, text: "Hm." })), summary: "" });
const check = (found: number, acknowledged = false): CountingCheck => ({
  check: { id: "K", author: ana, agent: "", pr: 7, head: "a", base: "b", planBlob: "p", criteria: {}, outOfScope: [], summary: "" },
  stale: false, findings: Array.from({ length: found }, () => ({ criterion: "AC-1", outOfScope: "" })), unverified: [], acknowledged: acknowledged ? question("A", { agent: "" }) : null,
});
const pull = (number: number, state: PullRequest["state"]): PullRequest => ({ number, state, head: "a" });

describe("the phase of a plan", () => {
  const Q = "01K9XG9X6ZJ9DDWN41NJ9F09G7";
  const answer = question("02", { agent: "", to: [], replyTo: Q, body: "This." });
  it.each<[string, PlanFacts, string, string, boolean | "done" | "both", "waits" | "nobody"]>([
    ["nothing began", plan({}), "ready", "Nothing works on the plan; open Tasks: 2 of 2.", true, "waits"],
    ["it has no Tasks", plan({}, { plan: "## Tasks\n" }), "ready", "plan.md has no Tasks.", false, "waits"],
    ["somebody holds a Task", plan({ "T-1": "claimed" }), "working", "In progress: T-1 by Ben.", false, "nobody"],
    ["a Task waits for an answer", plan({ "T-1": "paused" }, { messages: [question(Q)], handoffs: [handoff("T-1", `It asks.\n${Q.toLowerCase()}`)] }), "asking", "T-1 asks: “Which key?”", false, "waits"],
    ["the answer is there", plan({ "T-1": "paused" }, { messages: [question(Q), answer], handoffs: [handoff("T-1", `\nIt asks.\n${Q}`)] }), "stopped", "T-1 is Paused: It asks.", true, "waits"],
    ["an answer comes before the work on another Task", plan({ "T-1": "paused", "T-2": "claimed" }, { messages: [question(Q)], handoffs: [handoff("T-1", Q)] }), "asking", "T-1 asks: “Which key?”", false, "waits"],
    ["a check found something", plan(over, { checks: [check(1)], pulls: [pull(7, "open")] }), "findings", "The plan check of pull request #7 has 1 Finding to look at.", false, "waits"],
    ["somebody accepted it", plan(over, { checks: [check(2, true)], pulls: [pull(7, "open")] }), "merge", "Pull request #7 is open and waits for its merge.", false, "waits"],
    ["all is merged", plan(over, { pulls: [pull(9, "merged"), pull(8, "closed"), pull(7, "merged")] }), "merged", "Pull requests #7, #9 are merged; the plan can be marked done.", "done", "waits"],
    ["one is merged and one open", plan(over, { pulls: [pull(7, "merged"), pull(9, "open")] }), "merge", "Pull request #9 is open and waits for its merge.", false, "waits"],
    ["the review found something", plan(over, { reviews: [review("pass"), review("blocking", ["blocking", "advice", "blocking"], 2)], pulls: [pull(7, "open")] }), "review-blocked", "Round 2 of the Change review has 2 blocking Review findings.", true, "waits"],
    ["it did so while a Task is open again", plan({ "T-1": "completed" }, { reviews: [review("blocking", ["blocking"])] }), "review-blocked", "Round 1 of the Change review has 1 blocking Review finding.", true, "waits"],
    ["the review passed and there is no pull request", plan(over, { reviews: [review("pass", ["advice"])], pulls: [pull(7, "closed")] }), "no-pull-request", "Every Task is completed, but no pull request is open or merged.", "both", "waits"],
    ["GitHub is not there", plan(over, { unread: "gh is not installed\nmore" }), "merge", "Every Task is completed, but the pull request could not be read: gh is not installed", "done", "waits"],
    ["there is no remote", plan(over, { local: true }), "no-pull-request", "Every Task is completed. Merge the branch of the plan yourself, then mark the plan done.", "done", "waits"],
  ])("when %s", (_, facts, name, message, start, waits) => {
    expect(phaseOf(facts)).toEqual({ name, message, waits_on: waits === "waits" ? [ana] : [], start: start === true || start === "both", ...((start === "done" || start === "both") && { done: true }) });
  });

  it.each(["draft", "in-review", "done", "closed", "invalid"])("is none when it is %s", (state) => {
    expect(phaseOf(plan({}, {}, { state }))).toBeNull();
  });

  it("has the Change review and the pull request once they began", () => {
    expect(stepsOf(plan(over))).toEqual([]);
    expect(stepsOf(plan(over, { reviews: [review("pass"), review("failed", [], 2)], pulls: [pull(7, "merged"), pull(9, "merged")] }))).toEqual([
      { step: "change-review", state: "blocked", round: 2, verdict: "failed", number: 0 },
      { step: "pull-request", state: "merged", round: 0, verdict: "", number: 9 },
    ]);
  });
});

describe("the Inbox", () => {
  const drafted = (messages: PlanMessage[]) => plan({}, { messages }, { state: "draft" });
  it("offers a draft once no Question waits for its author, and with its Approval once none is open", () => {
    const submits = (messages: PlanMessage[], selfApproval = true) => inboxOf(ana, [drafted(messages)], selfApproval).submits.map((one) => one.approve);
    expect(submits([])).toEqual([true]);
    expect(submits([], false)).toEqual([false]);
    expect(submits([question("Q")])).toEqual([]);
    expect(submits([question("Q", { to: [ben.email] })])).toEqual([false]);
    expect(inboxOf(ben, [drafted([])], true).submits).toEqual([]);
  });

  it("has a Task that an agent gave back, for the author and for whose agent it was, and none that a person put down", () => {
    const facts = (more: Partial<PlanHandoff>) => [plan({ "T-1": "paused" }, { handoffs: [handoff("T-1", "The build fails.", more)] })];
    const eve = { name: "Eve", email: "eve@example.com" };
    for (const [person, some] of [[ana, 1], [ben, 1], [eve, 0]] as const) expect(inboxOf(person, facts({}), false).blocked).toHaveLength(some);
    expect(inboxOf(ana, facts({}), false).blocked[0]).toMatchObject({ task: "T-1", text: "The client.", note: "The build fails.", questions: [] });
    expect(inboxOf(ana, facts({ agent: "" }), false).blocked).toEqual([]);
  });

  it("says when nobody else works on the plans", () => {
    expect(inboxOf(ana, [plan({})], false).work.alone).toBe(true);
    expect(inboxOf(ana, [plan({ "T-1": "completed" })], false).work.alone).toBe(false);
    expect(inboxOf(ana, [plan({ "T-1": "completed" }, {}, { state: "done" })], false).work.alone).toBe(true);
  });
});
