// The Change reviews of a plan, reviews/<ULID>.md (ADR 0040 of
// admSla99/BeforeCode), and its rigor (ADR 0046 there).
import type { Person } from "@shared/types";
import { dump } from "js-yaml";
import { fields, map, rfc3339, splitFrontMatter, text, trim } from "./format";

/** How often the findings of a review are fixed before a person decides. */
export const fixRounds = 3;

export interface ReviewFinding {
  severity: "blocking" | "advice";
  /** "" and 0 when it has no place. */
  file: string;
  line: number;
  text: string;
}

export interface NewReview {
  author: Person;
  agent: string;
  model: string;
  /** Counts the reviews since the last that passed, from 1. */
  round: number;
  /** failed: nobody judged. */
  verdict: "pass" | "blocking" | "failed";
  /** The commits of the branch of the plan and of its base that were read. */
  head: string;
  base: string;
  planBlob: string;
  findings: ReviewFinding[];
  summary: string;
}

export interface ChangeReview extends NewReview {
  id: string;
  at: string;
}

export const blockingOf = (findings: ReviewFinding[]) => findings.filter((one) => one.severity === "blocking");

/** encodeReview is the text of the file. */
export function encodeReview({ author, agent, model, round, verdict, head, base, planBlob, findings, summary }: NewReview, seconds: number): string {
  const front = {
    author,
    ...(agent && { agent }),
    ...(model && { model }),
    round,
    verdict,
    head_sha: head,
    base_sha: base,
    plan_blob: planBlob,
    findings: findings.map(({ severity, file, line, text }) => ({ severity, ...(file && { file }), ...(line && { line }), text })),
  };
  // at is a time, which a quoted text is not (ADR 0013).
  return `---\nat: ${rfc3339(seconds)}\n${dump(front, { lineWidth: -1, noRefs: true })}---\n\n${trim(summary.replaceAll("\r\n", "\n"))}\n`;
}

/** parseReview reads the file, and fails when it is no valid review. */
export function parseReview(id: string, data: string): ChangeReview {
  const parts = splitFrontMatter(data.replaceAll("\r\n", "\n"));
  if (!parts) throw new Error("front matter is missing");
  const from = fields(parts.front);
  const by = map(from, "author");
  const need = (name: string) => {
    const value = text(from, name);
    if (!value) throw new Error(`${name} is missing`);
    return value;
  };
  const round = Number(need("round"));
  if (!Number.isInteger(round) || round < 1) throw new Error("round must be 1 or more");
  const listed = from.findings ?? [];
  if (!Array.isArray(listed)) throw new Error("findings is not a list");
  const findings = listed.map((one: Record<string, unknown>): ReviewFinding => {
    const severity = text(one, "severity");
    if (severity !== "blocking" && severity !== "advice") throw new Error(`severity ${JSON.stringify(severity)} is not blocking or advice`);
    if (!trim(text(one, "text"))) throw new Error("a finding has no text");
    return { severity, file: text(one, "file"), line: Number(text(one, "line") || 0), text: text(one, "text") };
  });
  const verdict = need("verdict");
  const said = blockingOf(findings).length ? "blocking" : "pass";
  if (verdict !== said && !(verdict === "failed" && !findings.length)) throw new Error(`the verdict ${verdict} does not follow from the findings`);
  if (!text(by, "email")) throw new Error("author.email is missing");
  return {
    id,
    author: { name: text(by, "name"), email: text(by, "email") },
    at: need("at"),
    agent: text(from, "agent"),
    model: text(from, "model"),
    round,
    verdict: verdict as ChangeReview["verdict"],
    head: need("head_sha"),
    base: need("base_sha"),
    planBlob: need("plan_blob"),
    findings,
    summary: trim(parts.body),
  };
}

/** nextRound is that of the next review: the blocking ones since the last that passed, and one. One that failed judged nothing. */
export const nextRound = (reviews: ChangeReview[]) => reviews.slice(reviews.findLastIndex((one) => one.verdict === "pass") + 1).filter((one) => one.verdict === "blocking").length + 1;

export type Rigor = "quick" | "default" | "careful";
const rigors = ["quick", "default", "careful"];

/** rigorOf is how much proof the plan needs: its Intent wins over the config of the repository. */
export function rigorOf(intent: string, config: string): Rigor {
  let own = "";
  try {
    own = text(fields(splitFrontMatter(intent.replaceAll("\r\n", "\n"))!.front), "rigor");
  } catch {
    // an Intent that cannot be read sets none
  }
  return ([own, config].find((one) => rigors.includes(one)) as Rigor | undefined) ?? "default";
}
