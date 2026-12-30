import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tempDir } from "./fake";
import { blobID, commitPlans } from "./plansRef";
import { git, planMD } from "./repository";

// Repositories of Ana with plans that are written straight into the Plans ref:
// quick to make, and with IDs that a test knows.

const at = "2026-12-01T10:00:00Z";
export const head = "a".repeat(40);

export const person = (name: string) => `author:\n  name: ${name}\n  email: ${name.toLowerCase()}@example.com\nat: ${at}\n`;

/** config is one in Local mode, with more sections. */
export const config = (more = "", approvals = 1) => `version: 13\napproval:\n  required_approvals: ${approvals}\nsync:\n  enabled: false\n${more}`;

/** id is a ULID that a test names by numbers: the plan, or something in it. */
export const id = (plan: number, n = 0) => `01KB${String(plan).padStart(6, "0")}00000000000${String(n).padStart(5, "0")}`;
export const short = (plan: number) => `bfc-p${String(plan).padStart(3, "0")}`;

type Files = Record<string, string>;

/** draft is a plan of Ana with a plan.md, and these Messages by their number. */
export function draft(plan: number, messages: Record<number, string> = {}): Files {
  const root = `plans/${id(plan)}/`;
  return {
    [`${root}intent.md`]: `---\ntitle: Plan ${plan}\nlabels: []\n---\n\nText.\n`,
    [`${root}plan.md`]: planMD,
    [`${root}events/${id(plan, 1)}.yaml`]: `type: created\nplan: ${id(plan)}\n${person("Ana")}short_id: ${short(plan)}\n`,
    ...Object.fromEntries(Object.entries(messages).map(([n, text]) => [`${root}messages/${id(plan, Number(n))}.md`, text])),
  };
}

/** asks is a Question, of the Grill unless another person asks it. */
export const asks = (to: string, by = "", text = "Per user?") => `---\n${person(by || "Ana")}${by ? "" : "agent: claude-code\n"}to: [${to}]\noptions: [Per user, Per repository]\nrecommended: Per user\n---\n\n${text}\n`;

/** working is a plan of Ana that Ben approved and works on. */
export function working(plan: number): Files {
  const blob = blobID(planMD);
  const event = (n: number, type: string, by: string, more: string) => ({ [`plans/${id(plan)}/events/${id(plan, n)}.yaml`]: `type: ${type}\nplan: ${id(plan)}\n${person(by)}${more}` });
  return {
    ...draft(plan),
    ...event(2, "submitted", "Ana", `plan_blob: ${blob}\nrequired_approvals: 1\n`),
    ...event(3, "approved", "Ben", `plan_blob: ${blob}\n`),
    ...event(4, "claimed", "Ben", "task: T-1\n"),
  };
}

/** solo is a repository of Ana with these plans, each a commit later than the one before. */
export async function solo(plans: Files[], settings = config()): Promise<string> {
  const dir = tempDir();
  await git(dir, "init", "-q", "-b", "main");
  await git(dir, "config", "user.name", "Ana");
  await git(dir, "config", "user.email", "ana@example.com");
  mkdirSync(join(dir, ".beforecode"));
  writeFileSync(join(dir, ".beforecode", "config.yaml"), settings);
  for (const [i, files] of plans.entries()) await commitPlans(dir, { ...(i ? {} : { "format-version": "2\n" }), ...files }, 1_763_500_000 + i, !i);
  return dir;
}
