// The files of the Plans ref: Events, Messages and the front matter of
// intent.md (ADR 0002 and 0013 of admSla99/BeforeCode).
import type { Person } from "@shared/types";
import { dump, FAILSAFE_SCHEMA, load } from "js-yaml";

/** PlanEvent is an Event, with the fields that decide the state of a plan or show in it. */
export interface PlanEvent {
  id: string;
  type: string;
  plan: string;
  author: Person;
  at: string;
  agent: string;
  words: string;
  shortID: string;
  planBlob: string;
  /** null when the Event has none, which counts as 1; 0 is Self-approval. */
  requiredApprovals: number | null;
  task: string;
  /** The Handoff that a released or completed Event names, "" without a valid one. */
  handoff: string;
  /** Of a done Event: the Message with the reason why no plan check was needed, and the merged pull requests that finished the plan. */
  skipCheck: boolean;
  message: string;
  mergedPRs: number[];
}

/** PlanMessage is a Message as its file has it. */
export interface PlanMessage {
  id: string;
  author: Person;
  at: string;
  agent: string;
  to: string[];
  replyTo: string;
  ref: string;
  options: string[];
  recommended: string;
  skipped: boolean;
  body: string;
}

/** ulid is text as a ULID in upper case, or null. */
export const ulid = (text: string) => (/^[0-7][0-9A-HJKMNP-TV-Z]{25}$/i.test(text) ? text.toUpperCase() : null);

/** trim cuts white space as Unicode defines it, which String.trim does not exactly. */
export const trim = (text: string) => text.replace(/^\p{White_Space}+|\p{White_Space}+$/gu, "");

export const samePerson = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** splitFrontMatter splits a Markdown file at its "---" lines, or returns null without front matter. */
export function splitFrontMatter(text: string): { front: string; body: string } | null {
  if (!text.startsWith("---\n")) return null;
  const rest = text.slice(4);
  if (rest.startsWith("---\n")) return { front: "", body: rest.slice(4) };
  const end = rest.indexOf("\n---\n");
  if (end >= 0) return { front: rest.slice(0, end + 1), body: rest.slice(end + 5) };
  return rest.endsWith("\n---") ? { front: rest.slice(0, -3), body: "" } : null;
}

type Fields = Record<string, unknown>;

/**
 * fields reads YAML that is a map. Every scalar stays the text it is in the
 * file: an object ID such as 1234e5… is no number.
 */
export function fields(yaml: string): Fields {
  const value = load(yaml, { schema: FAILSAFE_SCHEMA }) ?? {};
  if (typeof value !== "object" || Array.isArray(value)) throw new Error("not a map");
  return value as Fields;
}

export function text(from: Fields, name: string): string {
  const value = from[name] ?? "";
  if (typeof value !== "string") throw new Error(`${name} is not a text`);
  return value;
}

export function texts(from: Fields, name: string): string[] {
  const value = from[name] ?? [];
  if (!Array.isArray(value)) throw new Error(`${name} is not a list`);
  return value.map((_, i) => text(value as unknown as Fields, String(i)));
}

export function map(from: Fields, name: string): Fields {
  const value = from[name] ?? {};
  if (typeof value !== "object" || Array.isArray(value)) throw new Error(`${name} is not a map`);
  return value as Fields;
}

export function integer(from: Fields, name: string): number | null {
  const value = text(from, name);
  if (value === "") return null;
  if (!/^[-+]?\d+$/.test(value)) throw new Error(`${name} is not a whole number`);
  return Number(value);
}

/** common reads the fields that Events and Messages share. */
function common(from: Fields): { author: Person; at: string; agent: string } {
  const by = map(from, "author");
  const author = { name: text(by, "name"), email: text(by, "email") };
  if (!author.email) throw new Error("author.email is missing");
  const at = text(from, "at");
  const time = /^\d{4}-\d\d-\d\d[Tt ]\d\d:\d\d:\d\d(\.\d+)?([Zz]|[-+]\d\d:\d\d)$/.test(at) ? Date.parse(at) : NaN;
  if (Number.isNaN(time)) throw new Error("at is missing");
  return { author, at: rfc3339(Math.floor(time / 1000)), agent: text(from, "agent") };
}

/** rfc3339 is Unix seconds as 2026-11-16T21:30:00Z. */
export const rfc3339 = (seconds: number) => new Date(seconds * 1000).toISOString().replace(".000Z", "Z");

/** parseEvent reads events/<id>.yaml, and fails when it is no valid Event. */
export function parseEvent(id: string, data: string): PlanEvent {
  const from = fields(data);
  const type = text(from, "type");
  const plan = ulid(text(from, "plan"));
  if (!type || !plan) throw new Error("type or plan is missing");
  return {
    id,
    type,
    plan,
    ...common(from),
    words: text(from, "words"),
    shortID: text(from, "short_id"),
    planBlob: text(from, "plan_blob"),
    requiredApprovals: integer(from, "required_approvals"),
    task: text(from, "task"),
    handoff: ulid(text(from, "handoff")) ?? "",
    skipCheck: /^true$/i.test(text(from, "skip_check")),
    message: text(from, "message"),
    mergedPRs: texts(from, "merged_prs").map(Number),
  };
}

/** parseMessage reads messages/<id>.md, and fails when it is no valid Message. */
export function parseMessage(id: string, data: string): PlanMessage {
  const parts = splitFrontMatter(data.replaceAll("\r\n", "\n"));
  if (!parts) throw new Error("front matter is missing");
  const from = fields(parts.front);
  return {
    id,
    ...common(from),
    to: texts(from, "to"),
    replyTo: text(from, "reply_to"),
    ref: text(from, "ref"),
    options: texts(from, "options"),
    recommended: text(from, "recommended"),
    skipped: /^true$/i.test(text(from, "skipped")),
    body: trim(parts.body),
  };
}

/** encodeIntent is the text of a new intent.md. */
export const encodeIntent = (title: string, labels: string[], body: string) => `---\ntitle: ${JSON.stringify(title.trim())}\nlabels: ${JSON.stringify(labels)}\n---\n\n${trim(body.replaceAll("\r\n", "\n"))}\n`;

/** parseIntent reads the title and the labels of intent.md, and fails when it has no valid front matter. */
export function parseIntent(data: string): { title: string; labels: string[] } {
  const parts = splitFrontMatter(data);
  if (!parts) throw new Error("front matter is missing");
  const from = fields(parts.front);
  const title = trim(text(from, "title"));
  if (!title || /[\r\n]/.test(title)) throw new Error("title must be one line");
  const labels = texts(from, "labels");
  if (!labels.every((label) => /^[a-z0-9-]+$/.test(label))) throw new Error("a label must use only a-z, 0-9 and -");
  if (!["", "quick", "default", "careful"].includes(text(from, "rigor"))) throw new Error("rigor must be quick, default or careful");
  return { title, labels };
}

/** scalar is a text or a list of texts on one line of YAML, quoted where it would read as something else. */
const scalar = (value: string | string[]) => dump(value, { flowLevel: 0, lineWidth: -1 }).trimEnd();

/** lines writes the fields that have a value, one on each line. */
const lines = (values: Record<string, string | string[] | number | boolean>) =>
  Object.entries(values)
    .filter(([, value]) => value !== "" && value !== false && !(Array.isArray(value) && !value.length))
    .map(([name, value]) => `${name}: ${typeof value === "string" || Array.isArray(value) ? scalar(value) : value}\n`)
    .join("");

/** written is the author and the time; at is no quoted text, because it is a time (ADR 0002). */
const written = (by: Person, at: string) => `author:\n  name: ${scalar(by.name)}\n  email: ${scalar(by.email)}\nat: ${at}\n`;

export type NewEvent = Pick<PlanEvent, "type" | "plan" | "author" | "at" | "planBlob"> & {
  /** Only of a submitted Event; 0 is Self-approval. */
  requiredApprovals?: number;
  /** The ULID of its note, or "". */
  message: string;
  /** Of a Gate that an agent carried out: the harness, and the words that asked for it. */
  agent?: string;
  words?: string;
  /** Of the created Event. */
  shortID?: string;
  /** Of an Event of a Task. */
  task?: string;
  handoff?: string;
  /** Of a done Event: its note says why no plan check was needed; the merged pull requests that finished the plan. */
  skipCheck?: boolean;
  mergedPRs?: number[];
};

/** encodeEvent is the text of an events/<ULID>.yaml. */
export const encodeEvent = (e: NewEvent) =>
  lines({ type: e.type, plan: e.plan }) + written(e.author, e.at) + lines({ agent: e.agent ?? "", words: e.words ?? "", short_id: e.shortID ?? "", plan_blob: e.planBlob, ...(e.requiredApprovals === undefined ? {} : { required_approvals: e.requiredApprovals }), message: e.message, task: e.task ?? "", handoff: e.handoff ?? "", skip_check: e.skipCheck ?? false }) + (e.mergedPRs?.length ? `merged_prs: [${e.mergedPRs.join(", ")}]\n` : "");

export type NewMessage = Pick<PlanMessage, "author" | "at" | "to" | "replyTo" | "ref" | "skipped" | "body"> & Partial<Pick<PlanMessage, "agent" | "options" | "recommended">>;

/** encodeMessage is the text of a messages/<ULID>.md. */
export const encodeMessage = (m: NewMessage) =>
  `---\n${written(m.author, m.at)}${lines({ agent: m.agent ?? "", to: m.to, reply_to: m.replyTo, ref: m.ref, options: m.options ?? [], recommended: m.recommended ?? "", skipped: m.skipped })}---\n\n${trim(m.body.replaceAll("\r\n", "\n"))}\n`;

/** Check is a reading of a command that the app ran, or a claim that nobody checked (ADR 0039). */
export interface Check {
  command: string;
  result: "passed" | "failed" | "unchecked";
  /** Run against code that a new test should reject: it passes when the command fails. */
  rejects: boolean;
  output: string;
}

/** Evidence is what a completing Handoff records about its Task. */
export interface Evidence {
  checks: Check[];
  not_done: string[];
  /** Files kept in the clone, by name and hash. */
  files: { name: string; sha256: string }[];
  /** Why there is no reading, "" when there is one. */
  no_checks: string;
}

export interface NewHandoff {
  author: Person;
  at: string;
  agent: string;
  model: string;
  task: string;
  done: boolean;
  note: string;
  evidence: Evidence;
}

export interface PlanHandoff {
  id: string;
  author: Person;
  at: string;
  /** The harness that worked, "" for a person. */
  agent: string;
  task: string;
  done: boolean;
  note: string;
  /** Its Evidence, as YAML; "" without one. */
  evidence: string;
}

/** parseHandoff reads who left the note of a handoff/<id>.md and when, and fails when it is no valid Handoff. */
export function parseHandoff(id: string, data: string): PlanHandoff {
  const parts = splitFrontMatter(data.replaceAll("\r\n", "\n"));
  if (!parts) throw new Error("front matter is missing");
  const from = fields(parts.front);
  const [{ author, at, agent }, task, note] = [common(from), text(from, "task"), trim(parts.body)];
  if (!/^T-[1-9][0-9]*$/.test(task) || !note) throw new Error("the Task or the note is missing");
  return { id, author, at, agent, task, done: /^true$/i.test(text(from, "done")), note, evidence: evidenceOf(from) };
}

function evidenceOf(from: Fields): string {
  const recorded = Object.fromEntries(["checks", "not_done", "no_checks"].flatMap((name) => (from[name] === undefined ? [] : [[name, from[name]]])));
  return Object.keys(recorded).length ? dump(recorded, { lineWidth: -1, noRefs: true }).trimEnd() : "";
}

/** encodeHandoff is the text of a handoff/<ULID>.md. */
export function encodeHandoff({ evidence, ...h }: NewHandoff): string {
  const recorded = Object.fromEntries(Object.entries(evidence).filter(([, value]) => value.length > 0));
  const more = Object.keys(recorded).length ? dump(recorded, { lineWidth: -1, noRefs: true }) : "";
  return `---\n${written(h.author, h.at)}${lines({ agent: h.agent, model: h.model, task: h.task })}done: ${h.done}\n${more}---\n\n${trim(h.note.replaceAll("\r\n", "\n"))}\n`;
}
