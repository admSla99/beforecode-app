// The state of a plan, which is derived from its Events and never stored (ADR
// 0002 section 4, ADR 0013 section 4 and ADR 0016 of admSla99/BeforeCode).
import type { ApprovalInWords, Person } from "@shared/types";
import { samePerson, type PlanEvent } from "./format";

/** Status is what the Events of a plan say. */
export interface Status {
  /** draft, in-review, approved, in-progress, done or closed, and invalid without a valid created Event. */
  state: string;
  shortID: string;
  author: Person;
  created: string | null;
  /** The number of the open review round; 0 outside of one. */
  requiredApprovals: number;
  /** Whether the Approval of the plan author counts in the open review round. */
  selfApproval: boolean;
  /** The emails of the Approvals that count, in their order. */
  approvers: string[];
}

export const isFinal = (state: string) => state === "closed" || state === "done";

/** byPerson says whether a person decided the Gate: they took it, or an agent did on their words. */
const byPerson = (event: PlanEvent) => !event.agent || !!event.words;

/** approversOf lists who approved this plan.md, each once. */
function approversOf(approvals: PlanEvent[], planBlob: string): string[] {
  return [...new Set(approvals.filter((e) => planBlob && e.planBlob === planBlob).map((e) => e.author.email.toLowerCase()))];
}

/**
 * derive reads the state from the Events of the plan, in the order of their
 * IDs, and the object ID of its plan.md ("" without one). An Event that is not
 * allowed for its author, or does not fit the state at its point, is skipped.
 */
export function derive(plan: string, events: PlanEvent[], planBlob: string): Status {
  const status: Status = { state: "invalid", shortID: "", author: { name: "", email: "" }, created: null, requiredApprovals: 0, selfApproval: false, approvers: [] };
  const own = events.filter((e) => e.plan === plan);
  const start = own.findIndex((e) => e.type === "created");
  if (start < 0) return status;
  Object.assign(status, { state: "draft", shortID: own[start].shortID, author: own[start].author, created: own[start].at });

  /** The Approvals of the open review round; null outside of one. */
  let round: PlanEvent[] | null = null;
  let submitted = false;
  let claimed = false;
  const endRound = () => {
    round = null;
    status.requiredApprovals = 0;
    status.selfApproval = false;
  };

  for (const event of own.slice(start + 1)) {
    const byAuthor = samePerson(event.author.email, status.author.email);
    switch (event.type) {
      case "submitted":
        if (!byAuthor || round) break;
        round = [];
        submitted = true;
        status.requiredApprovals = Math.max(event.requiredApprovals ?? 1, 1);
        status.selfApproval = event.requiredApprovals === 0;
        break;
      case "claimed":
        // Whose Claim it is and what became of it does not change the state of
        // the plan: the first Claim on a Task always counts.
        if (submitted && /^T-[1-9][0-9]*$/.test(event.task)) claimed = true;
        break;
      case "withdrawn":
        if (byAuthor) endRound();
        break;
      case "changes-requested":
        if (!byAuthor) endRound();
        break;
      case "approved":
        if ((!byAuthor || status.selfApproval) && byPerson(event)) (round as PlanEvent[] | null)?.push(event);
        break;
      case "done":
        // The Approvals count for the plan.md that it names: one that was
        // changed elsewhere before the done arrived does not undo it.
        if (!byPerson(event) || !round || !claimed || approversOf(round, event.planBlob).length < status.requiredApprovals) break;
        endRound();
        return { ...status, state: "done" };
      case "closed":
        endRound();
        return { ...status, state: "closed" };
    }
  }
  if (!round) return status;
  const approvers = approversOf(round, planBlob);
  const approved = approvers.length >= status.requiredApprovals;
  return { ...status, approvers, state: !approved ? "in-review" : claimed ? "in-progress" : "approved" };
}

/** approvalsInWords lists those among the Approvals that count which an agent carried out. */
export function approvalsInWords(events: PlanEvent[], planBlob: string, approvers: string[]): ApprovalInWords[] {
  let said: ApprovalInWords[] = [];
  for (const { type, words, agent, author, planBlob: blob } of events) {
    if (type === "submitted") said = [];
    else if (type === "approved" && words && planBlob && blob === planBlob && approvers.includes(author.email.toLowerCase())) said.push({ email: author.email, agent, words });
  }
  return said;
}
