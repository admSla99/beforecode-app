// Which Tasks of a plan can go on (ADR 0037, 0038 and 0047 of
// admSla99/BeforeCode). Nothing here reads or writes.
import { tasksOf } from "../plans/actions";
import { discussion } from "../plans/discussion";
import { samePerson, type PlanHandoff, type PlanMessage } from "../plans/format";
import { isFree, type Status } from "../plans/state";

export interface Next {
  id: string;
  text: string;
  state: "open" | "claimed" | "paused" | "completed";
  claim: string;
  holder: string;
  /** The Tasks that it waits for: those of its after: line, else the one above it. */
  after: string[];
  /** Why nobody goes on with it although it is free, "" when somebody may. */
  waits: "" | "question" | "person";
}

/** hasWork says that Tasks of a plan in this state are worked on. */
export const hasWork = (state: string) => state === "approved" || state === "in-progress";

/**
 * tasksAhead lists the Tasks of the plan with what each waits for. A Paused one
 * is Blocked while a Question to the plan author is open that its last Handoff
 * names. When an agent gave it back without a Question, it waits until a person
 * starts the plan after that Handoff: at the ULID started, "" for never.
 */
export function tasksAhead(status: Status, plan: string | null, handoffs: PlanHandoff[], messages: PlanMessage[], started: string): Next[] {
  const all = tasksOf(status, plan);
  const questions = discussion(messages).filter((m) => m.to.length);
  const waits = (state: Next["state"], id: string): Next["waits"] => {
    const last = state === "paused" && handoffs.find((one) => one.id === id);
    if (!last) return "";
    const named = questions.filter((q) => last.note.toUpperCase().includes(q.id));
    if (named.some((q) => !q.answered && q.to.some((to) => samePerson(to, status.author.email)))) return "question";
    return named.length || !last.agent || last.id < started ? "" : "person";
  };
  return all.map(({ id, text, after, state, claim, holder, handoff, afterLine }, i) => ({
    id,
    text,
    state,
    claim,
    holder: holder.email,
    after: !afterLine ? all.slice(Math.max(0, i - 1), i).map((one) => one.id) : after === "none" ? [] : after.split(",").map((one) => one.trim()).filter(Boolean),
    waits: waits(state, handoff),
  }));
}

/** mayStart says that the Task is free and that each one it waits for is completed, by those that are. */
export const mayStart = (task: Next, completed: ReadonlySet<string>) => isFree(task.state) && !task.waits && task.after.every((id) => completed.has(id));
