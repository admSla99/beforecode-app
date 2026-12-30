// What waits for one person over all plans, and the Tasks (the Inbox). Nothing
// here reads or writes.
import type { InboxData, InboxPlan, InboxTask, InboxWork, Person } from "@shared/types";
import { approve, noOpenQuestions, submit, tasksOf } from "./actions";
import { discussion } from "./discussion";
import { samePerson, type PlanMessage } from "./format";
import { blockedOn, completed, hasWork, noteOf, openPull, stoppedOn, type PlanFacts } from "./phase";
import { isFinal } from "./state";

/** A Task that waits for a person, with the first line of its Handoff. */
interface Blocked extends InboxPlan {
  task: string;
  text: string;
  note: string;
  /** The Questions it waits for, none when its agent stopped on something else. */
  questions: string[];
}

/** Inbox is InboxData with what the First mate reads beside it. */
export interface Inbox extends InboxData {
  blocked: Blocked[];
  questions: (InboxData["questions"][number] & {
    /** The Tasks that wait for the answer. */
    blocks: string[];
  })[];
}

/** waits says that something of a plan in this state can wait for somebody. */
const waits = (state: string) => !isFinal(state) && state !== "invalid";

const byNumber = (a: string, b: string) => Number(a.slice(2)) - Number(b.slice(2));

/** isGrillQuestion says that an agent asks the plan author, which only the Grill and a blocked agent do. */
const isGrillQuestion = (m: PlanMessage, author: Person) => !!m.agent && m.to.some((to) => samePerson(to, author.email));

/** mergeCandidate says that the plan of the person waits only for its merge, if a pull request is open. */
export const mergeCandidate = (facts: PlanFacts, person: Person) =>
  facts.status.state === "in-progress" && samePerson(facts.status.author.email, person.email) && completed(facts) && facts.reviews.at(-1)?.verdict === "pass";

/** inboxOf is what waits for the person among the plans, in their order. selfApproval is the policy that is in force now. */
export function inboxOf(person: Person, all: PlanFacts[], selfApproval: boolean): Inbox {
  const inbox: Inbox = { identity: person, findings: [], reviews: [], submits: [], questions: [], merges: [], blocked: [], work: workOf(person, all) };
  for (const facts of all) {
    const { status, plan, messages, handoffs, checks, pulls } = facts;
    if (!waits(status.state)) continue;
    const ref = { plan: facts.id, short_id: status.shortID, title: facts.title };
    const mine = samePerson(status.author.email, person.email);
    if (mine) {
      for (const { check, findings, acknowledged } of checks) {
        if (!acknowledged) inbox.findings.push(...findings.map(({ criterion, outOfScope }) => ({ ...ref, pr: check.pr, check: check.id, criterion, out_of_scope: outOfScope })));
      }
    }
    if (mergeCandidate(facts, person) && openPull(pulls)) inbox.merges.push({ ...ref, pr: openPull(pulls) });

    const shown = discussion(messages);
    const open = shown.filter((m) => m.answered === false);
    const toMe = open.filter((m) => m.to.some((to) => samePerson(to, person.email)));
    if (status.state === "in-review" && !approve(status, person, plan, false) && !noOpenQuestions(status, shown)) inbox.reviews.push(ref);
    if (!toMe.length && !submit(status, person, plan)) inbox.submits.push({ ...ref, approve: selfApproval && !open.length });

    const blocked = blockedOn(facts);
    for (const id of [...status.tasks.keys()].sort(byNumber)) {
      const task = status.tasks.get(id)!;
      const [asks, last] = [blocked.get(id) ?? [], handoffs.find((one) => one.id === task.handoff)];
      if (task.state !== "paused" || !last) continue;
      const stopped = stoppedOn(facts, task.handoff);
      if (!(mine && asks.length) && !(stopped && (mine || samePerson(last.author.email, person.email)))) continue;
      const text = tasksOf(status, plan).find((one) => one.id === id)?.text ?? "";
      inbox.blocked.push({ ...ref, task: id, text: text.split("\n", 1)[0], note: noteOf(handoffs, task.handoff), questions: asks.map((q) => q.id) });
    }
    for (const { id, author, at, to, ref: about, body, options, recommended } of messages.filter((m) => toMe.some((one) => one.id === m.id))) {
      const blocks = [...blocked].filter(([, asks]) => asks.some((q) => q.id === id)).map(([task]) => task).sort(byNumber);
      const grill = isGrillQuestion(messages.find((m) => m.id === id)!, status.author);
      inbox.questions.push({ ...ref, id, author, at, to, ref: about, body, blocks, options, recommended, grill });
    }
  }
  return inbox;
}

/** workOf are the plans where the person holds a Task, and the Tasks that nobody holds. */
function workOf(person: Person, all: PlanFacts[]): InboxWork {
  const work: InboxWork = { yours: [], ready: [], paused: [], alone: true };
  for (const facts of all) {
    const { status } = facts;
    if (!waits(status.state)) continue;
    const people = [status.author, ...[...status.tasks.values()].map((task) => task.holder)];
    if (people.some((one) => !samePerson(one.email, person.email))) work.alone = false;
    if (!hasWork(status.state)) continue;
    const ref = { plan: facts.id, short_id: status.shortID, title: facts.title };
    const tasks = tasksOf(status, facts.plan);
    const shown = (state: string): InboxTask[] => tasks.filter((task) => task.state === state).map((task) => ({ id: task.id, text: task.text, state, holder: state === "open" ? null : task.holder, agent: task.agent }));
    if (tasks.some((task) => task.state === "claimed" && samePerson(task.holder.email, person.email))) {
      work.yours.push({ ...ref, labels: facts.labels, state: status.state, done: shown("completed"), now: shown("claimed"), next: shown("open") });
    }
    work.ready.push(...shown("open").map((task) => ({ ...ref, task })));
    work.paused.push(...shown("paused").map((task) => ({ ...ref, task, note: noteOf(facts.handoffs, status.tasks.get(task.id)!.handoff) })));
  }
  return work;
}
