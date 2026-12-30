// The Discussion of a plan: which Questions are answered (ADR 0002 section 7
// and ADR 0019 of admSla99/BeforeCode).
import type { Message } from "@shared/types";
import { samePerson, type PlanMessage } from "./format";

/** answers says whether the direct reply answers the Question: one of its people did, or for "ai" an agent. */
const answers = (question: PlanMessage, reply: PlanMessage) =>
  question.to.some((to) => (to === "ai" && !!reply.agent) || (!reply.agent && samePerson(to, reply.author.email)));

/** message is a Message as the window shows it, when it is no Question. */
export const message = (m: PlanMessage): Message => ({
  id: m.id,
  author: m.author,
  at: m.at,
  agent: m.agent,
  to: m.to,
  reply_to: m.replyTo,
  ref: m.ref,
  options: m.options,
  recommended: m.recommended || null,
  skipped: m.skipped,
  body: m.body,
  answered: null,
  skipped_by: null,
});

/**
 * grillRounds are the rounds of the Grill of the plan author, each the Questions
 * that were asked before the next answer (ADR 0017).
 */
export function grillRounds(messages: PlanMessage[], author: string): PlanMessage[][] {
  const rounds: PlanMessage[][] = [];
  const answered = new Set<string>();
  let next = true; // an answer came after the last Question
  for (const m of messages) {
    if (m.agent && m.to.some((to) => samePerson(to, author))) {
      if (next) rounds.push([]);
      next = false;
      rounds.at(-1)!.push(m);
    } else if (m.replyTo && !m.agent && samePerson(m.author.email, author) && !answered.has(m.replyTo) && rounds.some((round) => round.some((q) => q.id === m.replyTo))) {
      answered.add(m.replyTo);
      next = true;
    }
  }
  return rounds;
}

/** discussion is the Messages, in the order of their IDs, as the window shows them. */
export function discussion(messages: PlanMessage[]): Message[] {
  const replies = Map.groupBy(messages, (m) => m.replyTo);
  return messages.map((m) => {
    const all = m.to.length ? (replies.get(m.id) ?? []).filter((reply) => answers(m, reply)) : [];
    // A real answer replaces a skip.
    const answer = all.find((reply) => !reply.skipped) ?? all[0];
    return { ...message(m), answered: m.to.length ? !!answer : null, skipped_by: answer?.skipped ? answer.author : null };
  });
}
