import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { load } from "js-yaml";
import { usageOf } from "../src/main/firstmate/usage";
import { tasksOf } from "../src/main/plans/actions";
import { parseCheck } from "../src/main/plans/check";
import { parseEvent, parseHandoff, parseMessage } from "../src/main/plans/format";
import { PlanReader } from "../src/main/plans/reader";
import { parseReview } from "../src/main/plans/review";
import { derive } from "../src/main/plans/state";
import { syncPlans } from "../src/main/plans/sync";
import { PlanWriter } from "../src/main/plans/writer";
import { prepare } from "../src/main/setup";
import { git } from "./repository";

// What somebody does in a clone beside the app that a test tries: a colleague
// in theirs, or a second app in this one. Each call knows nothing of the last.

/** by is a writer that has read nothing yet. */
export const by = () => new PlanWriter(new PlanReader());

/** approve approves a plan, and with one's own draft under Self-approval submits it too. */
export const approve = (dir: string, id: string) => by().approve(dir, id, "");
export const submit = (dir: string, id: string) => by().submit(dir, id);

/** sync brings the plans of a clone and of its remote together. */
export const sync = async (dir: string) => void (await syncPlans(await git(dir, "rev-parse", "--show-toplevel")));

/** joined takes the plans of the remote into a new clone. */
export async function joined(dir: string): Promise<void> {
  if (await prepare(dir)) throw new Error("the remote has no plans");
}

/** plan makes a plan with this title and, unless it is null, this plan.md, and returns its Short ID. */
export async function plan(dir: string, title: string, document: string | null): Promise<string> {
  const id = await by().create(dir, `---\ntitle: ${title}\nlabels: []\n---\n\n## Problem\n`);
  if (document !== null) await by().savePlan(dir, id, document, "");
  return id;
}

/** edit replaces the plan.md of a draft, whatever is there. */
export async function edit(dir: string, id: string, document: string): Promise<void> {
  const reader = new PlanReader();
  await by().savePlan(dir, id, document, reader.resolve(await reader.read(dir), id).planBlob);
}

/** personal writes the developer's own settings of the role crewmate. */
export function personal(dir: string, settings: string): void {
  const file = join(dir, ".git", "beforecode", "config.yaml");
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `roles:\n  crewmate:\n    ${settings}\n`);
}

export const usage = (dir: string, id = "") => usageOf(join(dir, ".git", "beforecode"), id);

interface RawFile {
  id: string;
  /** The front matter as YAML has it. */
  front: Record<string, unknown>;
  body: string;
}

/** rawFiles reads the Markdown files of a plan in one directory without the code of the app. */
async function rawFiles(dir: string, plan: string, inside: string): Promise<RawFile[]> {
  const ref = "refs/beforecode/plans";
  const listed = (await git(dir, "ls-tree", "--name-only", ref, `plans/${plan}/${inside}/`)).split("\n").filter(Boolean);
  return Promise.all(
    listed.map(async (path) => {
      const [, front, body] = /^---\n([^]*?)\n---\n([^]*)$/.exec(await git(dir, "show", `${ref}:${path}`))!;
      return { id: path.slice(-29, -3), front: load(front) as Record<string, unknown>, body: body.trim() };
    }),
  );
}

/** What of a plan its files say. The files are read as YAML, so that a test sees what is written, not what the app makes of it. */
export async function shown(dir: string, id: string) {
  const reader = new PlanReader();
  const plan = reader.resolve(await reader.read(dir), id);
  // Only the newest check of a pull request counts.
  const newest = (all: RawFile[]) => [...new Map(all.map((one) => [one.front.pr, one])).values()];
  const [handoffs, reviews, checks, messages] = await Promise.all(["handoff", "reviews", "checks", "messages"].map((inside) => rawFiles(dir, plan.id, inside)));
  return {
    id: plan.id,
    state: plan.status.state,
    tasks: tasksOf(plan.status, plan.plan).map(({ id, text, state, holder, agent }) => ({ id, text, state, holder: state === "open" ? undefined : holder, agent: agent || undefined })),
    handoffs: handoffs.map(({ id, front, body }) => {
      const { task, done, agent = "", model, author: _author, at: _at, ...evidence } = front as { task: string; done: boolean; agent?: string; model?: string } & Record<string, unknown>;
      return { id, task, done, agent, model, note: body, evidence: evidence as { checks?: object[]; not_done?: string[]; files?: object[]; no_checks?: string } };
    }),
    reviews: reviews.map(({ front, body }) => ({ ...(front as { round: number; verdict: string; model: string; head_sha: string; findings: object[] }), summary: body })),
    checks: newest(checks).map(({ front, body }) => {
      const { criteria, ...rest } = front as { pr: number; head_sha: string; plan_blob: string; criteria: Record<string, string>; out_of_scope: string[] };
      return { ...rest, criteria: Object.entries(criteria).map(([id, status]) => ({ id, status })), stale: rest.plan_blob !== plan.planBlob, summary: body };
    }),
    messages: messages.map(({ id, front, body }) => ({ id, body, ...{ to: [], agent: "", ref: "", options: [], ...(front as { to?: string[]; agent?: string; ref?: string; options?: string[] }) } })),
  };
}

/**
 * faults are the files of the plans that nobody can read, and the Events that
 * change nothing, because they do not fit where they stand: what a program that
 * writes plans must not leave.
 */
export async function faults(dir: string): Promise<string[]> {
  const ref = "refs/beforecode/plans";
  const found: string[] = [];
  const events = new Map<string, ReturnType<typeof parseEvent>[]>();
  for (const path of (await git(dir, "ls-tree", "-r", "--name-only", ref, "plans/")).split("\n").filter(Boolean)) {
    const [, plan, inside, name] = path.split("/");
    if (!name) continue;
    const [id, text] = [name.replace(/\.\w+$/, ""), await git(dir, "show", `${ref}:${path}`)];
    try {
      if (inside === "events") events.set(plan, [...(events.get(plan) ?? []), parseEvent(id, text)]);
      else if (inside === "messages") parseMessage(id, text);
      else if (inside === "handoff") parseHandoff(id, text);
      else if (inside === "reviews") parseReview(id, text);
      else if (inside === "checks") parseCheck(plan, id, text);
      else throw new Error("it belongs nowhere");
    } catch (e) {
      found.push(`${path}: ${(e as Error).message}`);
    }
  }
  for (const [plan, all] of events) {
    const blob = await git(dir, "rev-parse", `${ref}:plans/${plan}/plan.md`).catch(() => "");
    const after = (n: number) => JSON.stringify(derive(plan, all.slice(0, n), blob), (_, value: unknown) => (value instanceof Map ? [...value] : value));
    all.forEach((event, i) => {
      // An Approval of an older plan.md counts no more.
      if (after(i) === after(i + 1) && !(event.type === "approved" && event.planBlob !== blob)) found.push(`${event.type} ${event.id} of ${plan} changes nothing`);
    });
  }
  return found;
}
