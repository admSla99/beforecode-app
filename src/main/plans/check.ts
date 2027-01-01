// The plan checks of a plan, checks/<ULID>.md (ADR 0013 section 6 and ADR 0035
// of admSla99/BeforeCode).
import type { Person } from "@shared/types";
import { dump } from "js-yaml";
import { scan } from "./document";
import { fields, map, rfc3339, splitFrontMatter, text, texts, trim, type PlanMessage } from "./format";

export const statuses = ["met", "not-met", "cannot-verify"] as const;
export type CriterionStatus = (typeof statuses)[number];

export interface NewPlanCheck {
  author: Person;
  agent: string;
  /** The number of the pull request, and its commits that were read. */
  pr: number;
  head: string;
  base: string;
  /** The plan.md that it was checked against. */
  planBlob: string;
  criteria: Record<string, CriterionStatus>;
  outOfScope: string[];
  summary: string;
}

export interface PlanCheck extends NewPlanCheck {
  id: string;
}

/** matching is the result in the order of plan.md. It fails and lists every problem when a criterion is missing or not one of plan.md. */
export function matching(plan: string, criteria: Record<string, CriterionStatus>): Record<string, CriterionStatus> {
  const wanted = scan(plan).criteria.map((one) => one.id);
  const problems = [
    ...Object.keys(criteria).filter((id) => !wanted.includes(id)).sort().map((id) => `${id} is not an acceptance criterion of plan.md`),
    ...wanted.filter((id) => !criteria[id]).map((id) => `${id} of plan.md has no result`),
  ];
  if (problems.length) throw new Error(problems.join("\n"));
  return Object.fromEntries(wanted.map((id) => [id, criteria[id]]));
}

/** encodeCheck is the text of the file. */
export function encodeCheck(plan: string, { author, agent, pr, head, base, planBlob, criteria, outOfScope, summary }: NewPlanCheck, seconds: number): string {
  const front = { author, ...(agent && { agent }), plan, pr, head_sha: head, base_sha: base, plan_blob: planBlob, criteria, out_of_scope: outOfScope };
  return `---\nat: ${rfc3339(seconds)}\n${dump(front, { lineWidth: -1, noRefs: true })}---\n\n${trim(summary.replaceAll("\r\n", "\n"))}\n`;
}

/** parseCheck reads the file, and fails when it is no valid check of the plan. */
export function parseCheck(plan: string, id: string, data: string): PlanCheck {
  const parts = splitFrontMatter(data.replaceAll("\r\n", "\n"));
  if (!parts) throw new Error("front matter is missing");
  const from = fields(parts.front);
  const need = (name: string) => {
    const value = text(from, name);
    if (!value) throw new Error(`${name} is missing`);
    return value;
  };
  if (need("plan").toUpperCase() !== plan) throw new Error("it names another plan");
  const by = map(from, "author");
  const pr = Number(need("pr"));
  if (!Number.isInteger(pr) || pr < 1) throw new Error("pr must be the number of a pull request");
  const criteria = map(from, "criteria") as Record<string, CriterionStatus>;
  for (const [name, status] of Object.entries(criteria)) if (!/^AC-[1-9][0-9]*$/.test(name) || !statuses.includes(status)) throw new Error(`${name}: ${JSON.stringify(status)} is no result of a criterion`);
  need("at");
  return { id, author: { name: text(by, "name"), email: text(by, "email") }, agent: text(from, "agent"), pr, head: need("head_sha"), base: need("base_sha"), planBlob: need("plan_blob"), criteria, outOfScope: texts(from, "out_of_scope"), summary: trim(parts.body) };
}

/** A Finding is an acceptance criterion that is not met, or a change that the plan does not call for; the other is "". */
export interface Finding {
  criterion: string;
  outOfScope: string;
}

/** CountingCheck is the newest check of a pull request, the one that counts. */
export interface CountingCheck {
  check: PlanCheck;
  /** It read another plan.md than the current one. */
  stale: boolean;
  findings: Finding[];
  /** The criteria that it could not verify. They are no Findings. */
  unverified: string[];
  /** A person accepted what it says. A newer check needs that again. */
  acknowledged: PlanMessage | null;
}

/** sameCommit says that both name one commit; one may be the beginning of the other. */
export function sameCommit(a: string, b: string): boolean {
  const [short, long] = [a.toLowerCase(), b.toLowerCase()].sort((x, y) => x.length - y.length);
  return short.length >= 7 && long.startsWith(short);
}

/** countingChecks are the newest check of each pull request, by its number. */
export function countingChecks(checks: PlanCheck[], planBlob: string, messages: PlanMessage[]): CountingCheck[] {
  const newest = new Map(checks.map((check) => [check.pr, check])); // the oldest come first
  return [...newest.values()].sort((a, b) => a.pr - b.pr).map((check) => {
    const having = (status: CriterionStatus) => Object.entries(check.criteria).filter(([, one]) => one === status).map(([id]) => id);
    return {
      check,
      stale: check.planBlob !== planBlob,
      findings: [...having("not-met").map((criterion) => ({ criterion, outOfScope: "" })), ...check.outOfScope.map((outOfScope) => ({ criterion: "", outOfScope }))],
      unverified: having("cannot-verify"),
      acknowledged: messages.find((m) => m.ref === `checks/${check.id}` && !m.agent && !m.to.length && !m.replyTo) ?? null,
    };
  });
}
