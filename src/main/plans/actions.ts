// What the viewer may do with a plan now, and why not.
import type { Action, Message, Person } from "@shared/types";
import type { CountingCheck } from "./check";
import { scan } from "./document";
import { samePerson } from "./format";
import { isFinal, isFree, type Status } from "./state";

/** A rule is "" when the action is allowed, else the reason why not. */
type Rule = string;

export function submit(status: Status, viewer: Person, plan: string | null): Rule {
  const { state, shortID, author } = status;
  if (state !== "draft") return `${shortID} is ${state}; only a draft can be submitted`;
  if (!samePerson(viewer.email, author.email)) return `only the plan author (${author.email}) can submit ${shortID}`;
  if (plan === null) return `${shortID} has no plan.md yet; the Grill writes it`;
  const { problems } = scan(plan);
  return problems.length ? `${shortID} cannot be submitted; plan.md has to be fixed:\n${problems.map((p) => `  plan.md ${p}`).join("\n")}` : "";
}

export function approve(status: Status, viewer: Person, plan: string | null, selfApproval: boolean): Rule {
  const { state, shortID, author } = status;
  const own = samePerson(viewer.email, author.email);
  // Under Self-approval the Approval of the own draft submits it too.
  if (selfApproval && state === "draft" && own) return submit(status, viewer, plan);
  if (state === "approved") return `${shortID} is approved; it has all the Approvals it needs`;
  if (state !== "in-review") return `${shortID} is ${state}; only a plan in review can be approved`;
  if (own && !status.selfApproval) return `${shortID} is your own plan; someone other than the plan author must approve it`;
  return status.approvers.includes(viewer.email.toLowerCase()) ? `you already approved this version of ${shortID}` : "";
}

export function noOpenQuestions({ shortID }: Status, messages: Message[]): Rule {
  const open = messages.filter((m) => m.answered === false);
  if (!open.length) return "";
  const lines = open.map((q) => `\n  ${q.id}  to ${q.to.join(", ")}  ${q.body.split("\n", 1)[0]}`);
  return `${shortID} has ${open.length} open Question${open.length > 1 ? "s" : ""} to answer before approving:${lines.join("")}`;
}

export function requestChanges({ state, shortID, author }: Status, viewer: Person): Rule {
  if (!["in-review", "approved", "in-progress"].includes(state)) return `${shortID} is ${state}; changes can be requested only for a plan in review or approved`;
  return samePerson(viewer.email, author.email) ? `${shortID} is your own plan; to take it back for changes, withdraw it` : "";
}

export const writable = ({ state, shortID }: Status): Rule => (isFinal(state) ? `${shortID} is ${state}; ${state} is final` : "");

/** withdraw takes the own plan back out of review. */
export function withdraw({ state, shortID, author }: Status, viewer: Person): Rule {
  if (!["in-review", "approved", "in-progress"].includes(state)) return `${shortID} is ${state}; only a plan in review or approved can be withdrawn`;
  return samePerson(viewer.email, author.email) ? "" : `only the plan author (${author.email}) can withdraw ${shortID}; to send it back, request changes`;
}

export const close = (status: Status): Rule =>
  writable(status) || (status.state === "invalid" ? `${status.shortID} is invalid; it has no valid created event to close` : "");

export const done = (status: Status): Rule =>
  writable(status) || (status.state === "in-progress" ? "" : `${status.shortID} is ${status.state}; only an in-progress plan is marked done`);

/** edit is for plan.md and the Intent in the words of the plan author; the First mate and the Grill have rules of their own. */
export function edit({ state, shortID, author }: Status, viewer: Person): Rule {
  if (state !== "draft") return `${shortID} is ${state}; only a draft can be edited`;
  return samePerson(viewer.email, author.email) ? "" : `only the plan author (${author.email}) can edit ${shortID}`;
}

/** acknowledge accepts what the plan check found: the plan author does, once. */
export function acknowledge(status: Status, viewer: Person, { check, findings, unverified, acknowledged }: CountingCheck): Rule {
  const { shortID, author } = status;
  const which = `the check of pull request #${check.pr} on ${shortID}`;
  if (writable(status)) return writable(status);
  if (!samePerson(viewer.email, author.email)) return `only the plan author (${author.email}) can accept what a check of ${shortID} found`;
  if (acknowledged) return `${which} is already accepted`;
  return findings.length || unverified.length ? "" : `${which} has nothing to accept`;
}

/** actions lists what the viewer may do. selfApproval is the policy that is in force now. */
export function actions(status: Status, viewer: Person, plan: string | null, messages: Message[], selfApproval: boolean): Action[] {
  const rules: Record<string, Rule> = {
    submit: submit(status, viewer, plan),
    approve: approve(status, viewer, plan, selfApproval) || noOpenQuestions(status, messages),
    "request-changes": requestChanges(status, viewer),
    close: close(status),
    done: done(status),
    comment: writable(status),
    edit: edit(status, viewer),
  };
  return Object.entries(rules).map(([name, reason]) => ({ name, allowed: !reason, reason }));
}

/** tasksOf lists the Tasks of plan.md in its order, each with what became of it. */
export const tasksOf = (status: Status, plan: string | null) =>
  scan(plan ?? "").tasks.map(({ id, text, after, afterLine }) => ({ id, text, after, afterLine, ...(status.tasks.get(id) ?? { state: "open" as const, claim: "", holder: { name: "", email: "" }, agent: "", handoff: "", since: "" }) }));

/** prerequisites are the Tasks that the one at i waits for: those of its after: line, else the one above it. */
export function prerequisites(tasks: { id: string; after: string; afterLine: number }[], i: number): string[] {
  const { after, afterLine } = tasks[i];
  if (!afterLine) return tasks.slice(Math.max(0, i - 1), i).map((one) => one.id);
  return after === "none" ? [] : after.split(",").map((one) => one.trim()).filter(Boolean);
}

const notATask = (shortID: string, task: string) => `${task} is not a Task of plan.md of ${shortID}`;

export function claim(status: Status, plan: string | null, id: string): Rule {
  const { state, shortID } = status;
  if (state !== "approved" && state !== "in-progress") return `${shortID} is ${state}; only an approved or in-progress plan has Tasks to claim`;
  const task = tasksOf(status, plan).find((one) => one.id === id);
  if (!task) return notATask(shortID, id);
  if (task.state === "completed") return `${id} of ${shortID} is completed`;
  return isFree(task.state) ? "" : `${id} of ${shortID} is held by ${task.holder.email}`;
}

/** handoff is for the holder of a Task, while it is claimed. */
export function handoff(status: Status, plan: string | null, id: string, viewer: Person): Rule {
  const final = writable(status);
  if (final) return final;
  const task = tasksOf(status, plan).find((one) => one.id === id);
  if (!task) return notATask(status.shortID, id);
  if (task.state !== "claimed") return `${id} of ${status.shortID} is ${task.state}; only a claimed Task is handed off, by its holder`;
  return samePerson(viewer.email, task.holder.email) ? "" : `${id} of ${status.shortID} is held by ${task.holder.name} <${task.holder.email}>; only the holder hands it off`;
}
