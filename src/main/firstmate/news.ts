// What is new for the First mate since its last turn, and whether that starts
// one by itself (ADR 0044, 0056 and 0058 of admSla99/BeforeCode).
import type { Crew, CrewReport } from "@shared/types";
import { discussion, grillRounds } from "../plans/discussion";
import { samePerson } from "../plans/format";
import type { PlanReader } from "../plans/reader";
import type { Inbox } from "../plans/waiting";

/** SeenPlan is what the last turn knew of a plan. */
interface SeenPlan {
  short: string;
  state: string;
  /** Whether the developer wrote it. */
  mine: boolean;
  /** The answer of each answered Question. */
  answers: Record<string, string>;
  /** The first Question of each finished round of the Grill. */
  rounds: string[];
  /** The Questions of a round of the Grill that has an open one. */
  unfinished: string[];
  approvals: string[];
}

/** Snapshot is what the last turn knew. */
export interface Snapshot {
  plans: Record<string, SeenPlan>;
  /** The items of the Inbox, as text. */
  inbox: string[];
  /** The last report of each crewmate. */
  reports: Record<string, string>;
  /** The plans that the runner finished. */
  finished: string[];
}

/** Report is a report of a crewmate that the turn is told of. */
export interface Report {
  crewmate: string;
  id: string;
  kind: string;
  /** What a crewmate for a question finds out. */
  goal: string;
  text: string;
  /** The crewmate is stuck now, and this is why. */
  waits: boolean;
}

/** worked says whether the Tasks of a plan are worked on: bfc hands an answer there to its runner itself. */
const worked = (state: string) => state === "approved" || state === "in-progress";

/** takeSnapshot reads what the First mate waits on. */
export async function takeSnapshot(reader: PlanReader, dir: string, viewer: string, inbox: Omit<Inbox, "work" | "identity"> & { work: object; identity: object }, crew: Crew): Promise<Snapshot> {
  const clone = await reader.read(dir);
  const plans: Snapshot["plans"] = {};
  for (const plan of clone.plans.values()) {
    const { state, author, approvers } = plan.status;
    const messages = await reader.messages(dir, clone, plan);
    const shown = discussion(messages);
    const open = new Set(shown.filter((m) => m.answered === false).map((m) => m.id));
    const rounds = grillRounds(messages, author.email);
    const answers: Record<string, string> = {};
    for (const question of shown) {
      if (!question.answered) continue;
      const replies = shown.filter((m) => m.reply_to === question.id && (question.to.includes("ai") ? !!m.agent : false || (!m.agent && question.to.some((to) => samePerson(to, m.author.email)))));
      answers[question.id] = (replies.find((m) => !m.skipped) ?? replies[0]).id;
    }
    plans[plan.id] = {
      short: reader.shortID(clone, plan),
      state,
      mine: samePerson(author.email, viewer),
      answers,
      rounds: rounds.filter((round) => !round.some((q) => open.has(q.id))).map((round) => round[0].id),
      unfinished: rounds.filter((round) => round.some((q) => open.has(q.id))).flatMap((round) => round.map((q) => q.id)),
      approvals: worked(state) ? plan.events.filter((e) => e.type === "approved" && approvers.includes(e.author.email.toLowerCase())).map((e) => e.id) : [],
    };
  }
  const { work, identity: _identity, ...lists } = inbox;
  const items = [...Object.values(lists), ...Object.values(work)].filter(Array.isArray).flat();
  const reports = Object.fromEntries([...crew.crewmates, ...(crew.questions ?? [])].flatMap((c) => (c.report && !["working", "queued"].includes(c.state) ? [[c.id, c.report.id]] : [])));
  return { plans, inbox: items.map((item) => JSON.stringify(item)).sort(), reports, finished: (crew.finished ?? []).map((f) => f.short_id) };
}

/** newReports lists the reports that no turn was told of, and those of stuck crewmates that nobody helped yet. left are the reports that wait for the developer. */
export async function newReports(crew: Crew, before: Snapshot | null, left: string[], read: (id: string) => Promise<CrewReport[]>): Promise<Report[]> {
  const out: Report[] = [];
  for (const c of [...crew.crewmates, ...(crew.questions ?? [])]) {
    if (!c.report || c.state === "working" || c.state === "queued" || left.includes(c.report.id)) continue;
    const question = "goal" in c;
    const waits = !question && c.state === "stuck";
    if (!waits && (!before || before.reports[c.id] === c.report.id)) continue;
    const { id, kind } = c.report;
    const text = (await read(c.id)).find((r) => r.id === id)?.text ?? c.last_report ?? "";
    out.push({ crewmate: c.id, id, kind, goal: question ? c.goal : "", text, waits });
  }
  return out;
}

/** What the First mate does about a report. */
function advice({ waits, kind, goal }: Report): string {
  if (waits) return "It waits for you: help it once, or say nothing to it, and the app shows the developer that it waits for them.";
  if (kind === "limit" || kind === "spend") return "It waits for the developer, not for you: tell them what it cost or what Claude Code said.";
  if (goal) return kind === "answer" ? "Tell the developer the answer and how sure it is. It stays open: they can ask further." : "Help it once, or tell the developer why it is stuck.";
  return kind === "done" ? "Its work is merged." : "Its Task waits for a decision that is in the Inbox.";
}

/** The reports that start a turn: work that is done needs nobody, and a limit waits for the developer. */
const wakes = (report: Report) => !["done", "limit", "spend"].includes(report.kind);

/**
 * news says what changed, and whether it starts a turn by itself. Without a
 * snapshot nothing is news, except a crewmate that waits. asked are the
 * Questions that the First mate asked itself.
 */
export function news(before: Snapshot | null, now: Snapshot, reports: Report[], asked: string[]): { text: string; wake: boolean } {
  const lines: string[] = [];
  let wake = false;
  for (const [id, plan] of Object.entries(now.plans).sort(([, a], [, b]) => (a.short < b.short ? -1 : 1))) {
    const old = before?.plans[id];
    if (old?.state !== plan.state) lines.push(`${plan.short}: ${old ? `was ${old.state}, is ${plan.state}` : `new, ${plan.state}`}`);
    for (const [question, answer] of Object.entries(plan.answers)) {
      if (old?.answers[question] === answer) continue;
      lines.push(`${plan.short}: the Question ${question} was answered (${answer})`);
      // On a plan that is worked on the runner goes on with an answer, and in
      // the Grill the round has to be finished first.
      const elsewhere = worked(plan.state) ? !asked.includes(question) : plan.unfinished.includes(question);
      wake ||= plan.mine && !elsewhere;
    }
    for (const round of plan.rounds) {
      if (old?.rounds.includes(round)) continue;
      lines.push(`${plan.short}: a round of the Grill is finished`);
      wake ||= plan.mine && plan.state === "draft";
    }
    for (const approval of plan.approvals) {
      if (old?.approvals.includes(approval)) continue;
      lines.push(`${plan.short}: an Approval arrived`);
      wake ||= plan.mine;
    }
  }
  for (const [id, plan] of Object.entries(before?.plans ?? {})) if (!now.plans[id]) lines.push(`${plan.short} is gone`);
  for (const item of now.inbox) if (!before?.inbox.includes(item)) lines.push(`New in the Inbox: ${item}`);
  if (before) {
    for (const plan of now.finished) {
      if (before.finished.includes(plan)) continue;
      lines.push(`The runner finished ${plan}: every Task is merged`);
      wake = true;
    }
  } else wake = false;
  for (const report of reports) {
    const { crewmate, kind, goal, text } = report;
    lines.push(`Crewmate ${crewmate}${goal && ` (“${goal}”)`} reports ${kind}: ${text.replaceAll("\n", "\n  ")}\n  ${advice(report)}`);
    wake ||= report.waits || (!!before && wakes(report));
  }
  return { text: lines.map((line) => `- ${line}`).join("\n") || "Nothing.", wake };
}
