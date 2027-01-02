// The things that wait for the developer in a repository, each once, for the
// notifications (ADR 0137). It is what the list has under "Waits for you".
import type { Work } from "@shared/types";
import type { Inbox } from "./plans/waiting";

export interface Thing {
  /** The same as long as it is the same thing. */
  key: string;
  /** What it is, in words that say nothing of the plan. */
  kind: string;
  /** The Short ID of its plan. */
  plan: string;
  /** Whether it is decided on a card in the conversation, and not on the page of the plan. */
  card: boolean;
  /** Whether it may go by itself within a minute, such as a merge that the app is about to see. */
  brief: boolean;
}

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

export function thingsOf(inbox: Inbox, work: Work): Thing[] {
  const things = new Map<string, Thing>();
  const add = (key: string, kind: string, plan: string, { card = false, brief = false } = {}) => things.has(key) || things.set(key, { key, kind, plan, card, brief });
  const asked = new Set(inbox.questions.map((q) => q.id));
  for (const q of inbox.questions) add(`question ${q.id}`, "Question", q.short_id, { card: true });
  for (const f of inbox.findings) add(`finding ${f.check}`, "Finding", f.short_id, { card: true });
  for (const m of inbox.merges) add(`merge ${m.plan}`, "Pull request to merge", m.short_id, { card: true });
  for (const r of inbox.reviews) add(`review ${r.plan}`, "Plan to review", r.short_id);
  for (const s of inbox.submits) add(`submit ${s.plan}`, "Draft to submit", s.short_id);
  // One that waits for a Question to the developer is that Question.
  for (const b of inbox.blocked) if (!b.questions.some((id) => asked.has(id))) add(`blocked ${b.plan} ${b.task}`, "Blocked Task", b.short_id);

  const named = new Set([...inbox.questions, ...inbox.findings, ...inbox.merges, ...inbox.reviews, ...inbox.submits, ...inbox.blocked].map((one) => one.short_id));
  for (const { short_id, phase } of work.plans) {
    if (!phase || named.has(short_id) || phase.name === "queued" || !phase.waits_on.some((person) => same(person.email, work.viewer.email))) continue;
    add(`phase ${short_id} ${phase.name}`, phase.name === "merge" ? "Pull request to merge" : "Plan waits for you", short_id, { brief: true });
  }
  return [...things.values()];
}
