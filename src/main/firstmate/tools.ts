// The tools of the First mate: what it does with plans, crewmates and the
// repository. It has no shell. A tool checks its input and the rules itself; a
// refusal goes back to the agent as an error, and nothing is written then. The
// Grill, the runner and the crewmates are still those of bfc (steps 4b to 6).
import { execFile } from "node:child_process";
import type { SdkMcpToolDefinition } from "@anthropic-ai/claude-agent-sdk/core";
import * as decode from "@shared/decode";
import type { Decision } from "@shared/types";
import { z } from "zod";
import type { Bfc } from "../bfc";
import { close, done } from "../plans/actions";
import { samePerson } from "../plans/format";
import { author } from "../plans/git";
import type { PlanReader } from "../plans/reader";
import type { PlanWriter } from "../plans/writer";
import { quotes, type Words } from "./words";

/** The name of the server of the tools, and the harness that the Events and Messages name. */
export const server = "beforecode";
export const harness = "claude-code";

/** What bfc reads to know that the First mate, not its developer, steers a crewmate. */
const asFirstmate = { BFC_RUN: "firstmate", BFC_SESSION: "firstmate" };

/** How long a round of the Grill may take, in ms. */
const grillTime = 30 * 60_000;

/** The most that one answer of a tool may have: each later turn pays for it again. */
const maxAnswer = 30_000;

/** Turn is what the tools know of the turn that uses them. */
export interface Turn {
  dir: string;
  /** The message of the developer that it answers; null for a wake. */
  message: string | null;
  reader: PlanReader;
  writer: PlanWriter;
  words: Words;
  bfc: Bfc;
  /** Shows the developer a card on which they decide. */
  decide: (decision: Omit<Decision, "id">) => void;
  /** The Questions it asked, the plans it approved and the crewmates it said something to. */
  did: { asked: string[]; approved: string[]; helped: string[] };
}

const id = z.string().describe("The Short ID of the plan, such as bfc-7k2m");
const crewmate = z.string().describe("The ID of the crewmate, such as bfc-7k2m/T-1 or crew-ab12");
const words = z.string().describe("The developer's own whole sentences that ask for it, word for word");

/** shown is a value as the agent reads it. */
function shown(value: unknown): string {
  const text = typeof value === "string" ? value : JSON.stringify(value, null, 1);
  return text.length > maxAnswer ? `${text.slice(0, maxAnswer)}\n… cut after ${maxAnswer} characters` : text;
}

/** outside runs git or gh without a shell, and says what went wrong. */
const outside = (dir: string, command: string, args: string[]) =>
  new Promise<string>((resolve, reject) => {
    execFile(command, args, { cwd: dir, windowsHide: true, timeout: 60_000, maxBuffer: 64 * 1024 * 1024 }, (error, out, err) => (error ? reject(new Error(err.trim() || error.message)) : resolve(out)));
  });

/** What read_repository reads, as arguments of git or gh. */
const reads: Record<string, { command: "git" | "gh"; args: (target: string, lines: number) => string[]; needs?: string; end?: boolean }> = {
  status: { command: "git", args: () => ["status", "--short", "--branch"] },
  log: { command: "git", args: (target, lines) => ["log", "--oneline", "--decorate", `-n${lines}`, ...(target ? [target] : []), "--"] },
  diff: { command: "git", args: (target) => ["diff", "--no-ext-diff", "--no-textconv", ...(target ? [target] : []), "--"] },
  commit: { command: "git", args: (target) => ["show", "--no-ext-diff", "--no-textconv", target || "HEAD", "--"] },
  "pull-requests": { command: "gh", args: () => ["pr", "list"] },
  "pull-request": { command: "gh", args: (target) => ["pr", "view", target, "--comments"], needs: "the number of the pull request" },
  "pull-request-checks": { command: "gh", args: (target) => ["pr", "checks", target], needs: "the number of the pull request" },
  "pull-request-diff": { command: "gh", args: (target) => ["pr", "diff", target], needs: "the number of the pull request" },
  "ci-runs": { command: "gh", args: () => ["run", "list"] },
  "ci-run": { command: "gh", args: (target) => ["run", "view", target], needs: "the ID of the run" },
  "ci-log": { command: "gh", args: (target) => ["run", "view", target, "--log-failed"], needs: "the ID of the run", end: true },
};

async function readRepository(dir: string, what: string, target: string, lines: number): Promise<string> {
  const read = reads[what];
  if (target.startsWith("-") || /[\0\r\n]/.test(target)) throw new Error(`${JSON.stringify(target)} is no target: name a commit, a branch, a range or a number`);
  if (read.needs && !/^\d+$/.test(target)) throw new Error(`target is missing: ${read.needs}`);
  const all = (await outside(dir, read.command, read.args(target, lines))).trimEnd().split("\n");
  if (all.length <= lines) return all.join("\n") || "Nothing.";
  // The end of a log says why it failed.
  const some = read.end ? all.slice(-lines) : all.slice(0, lines);
  return `${some.join("\n")}\n… ${read.end ? "the last" : "the first"} ${lines} of ${all.length} lines`;
}

/** define makes a tool whose input is checked, and whose failure is an answer. */
function define<Shape extends z.ZodRawShape>(name: string, description: string, shape: Shape, run: (input: z.infer<z.ZodObject<Shape>>) => Promise<unknown>, readOnly = false): SdkMcpToolDefinition<Shape> {
  const handler = async (input: unknown) => {
    try {
      return { content: [{ type: "text" as const, text: shown(await run(z.object(shape).parse(input))) }] };
    } catch (e) {
      return { content: [{ type: "text" as const, text: shown((e as Error).message) }], isError: true };
    }
  };
  return { name, description, inputSchema: shape, handler, annotations: { readOnlyHint: readOnly } } as SdkMcpToolDefinition<Shape>;
}

/** toolsOf are the tools of one turn. */
export function toolsOf(turn: Turn): SdkMcpToolDefinition<z.ZodRawShape>[] {
  const { dir, reader, writer, bfc, did } = turn;
  const me = { name: harness };
  const plan = async (query: string) => {
    const clone = await reader.read(dir);
    const found = reader.resolve(clone, query);
    return { found, short: reader.shortID(clone, found), status: { ...found.status, shortID: reader.shortID(clone, found) } };
  };
  /** asked fails unless the message of this turn has the words. */
  const asked = (said: string, what: string) => {
    if (turn.message === null) throw new Error(`no message of the developer started this turn, and only their words ${what}`);
    if (!quotes(turn.message, said)) throw new Error(`the developer did not write ${JSON.stringify(said)} in this message: quote whole sentences of it, word for word`);
  };

  return [
    define("list_plans", "List the plans that are not done or closed, the newest activity first. all: true lists every plan.", { all: z.boolean().default(false) }, ({ all }) => reader.list(dir, all), true),
    define(
      "read_plan",
      "Read one plan whole: Intent, plan.md, Tasks with their state, Handoffs, checks, Messages, open Questions, and what the developer may do with it now. Read it in this turn before you say anything about it.",
      { id },
      async (input) => {
        const { refs: _refs, viewer: _viewer, ...rest } = JSON.parse(await bfc.run(dir, ["show", (await plan(input.id)).found.id, "--json", "--no-prs"])) as Record<string, unknown>;
        return rest;
      },
      true,
    ),
    define("read_inbox", "Read what waits on the developer: Questions, plans to review, submit or merge, Findings, Blocked Tasks.", {}, async () => JSON.parse(await bfc.run(dir, ["inbox", "--json"])) as unknown, true),
    define(
      "write_intent",
      "Write the Intent of a new plan, or with id replace that of a draft. The body begins with '## The ask' and the developer's words, word for word in quotes; your short reading follows.",
      { id: id.optional(), title: z.string().min(1).describe("One line"), labels: z.array(z.string().regex(/^[a-z0-9-]+$/)).default([]), body: z.string().min(1).describe("Markdown, without front matter") },
      async ({ id: query, title, labels, body }) => {
        if (/[\r\n]/.test(title.trim())) throw new Error("the title is one line");
        const found = query ? await plan(query) : null;
        if (found && found.status.state !== "draft") throw new Error(`${found.short} is ${found.status.state}; the Intent is written on a draft`);
        // A new plan: the first word that bfc prints is its Short ID.
        const short = found?.short ?? (await bfc.run(dir, ["new", "--no-edit", title.trim()])).split(/\s+/)[0];
        const text = `---\ntitle: ${JSON.stringify(title.trim())}\nlabels: ${JSON.stringify(labels)}\n---\n\n${body.replaceAll("\r\n", "\n").trim()}\n`;
        await bfc.run(dir, ["edit", short, "--intent", "--stdin"], { stdin: text });
        return `Wrote the Intent of ${short}. It is a draft.`;
      },
    ),
    define(
      "ask_question",
      "Ask a Question on a plan. Ask for decisions only, and nothing that is asked there already. Give 2 to 5 options when it has likely answers, and recommend one of them word for word.",
      {
        id,
        to: z.array(z.string()).min(1).describe("Email addresses, or ai"),
        question: z.string(),
        ref: z.string().optional().describe("The part of the plan: intent.md, plan.md, plan.md#<heading anchor> or plan.md#AC-<n>"),
        options: z.array(z.string()).optional(),
        recommended: z.string().optional(),
        beside: z.boolean().optional().describe("true when an agent asks the same person about this part already, and your Question is another"),
      },
      async ({ id: query, question, ...rest }) => {
        const asks = await writer.say(dir, query, { ...rest, body: question }, me);
        did.asked.push(asks.id);
        return `Asked: ${asks.id}`;
      },
    ),
    define("comment", "Write a comment on a plan. It asks nobody.", { id, text: z.string(), ref: z.string().optional() }, async ({ id: query, text, ref }) => `Written: ${(await writer.say(dir, query, { body: text, ref }, me)).id}`),
    define("run_grill", "Start or continue the Grill of a draft: it asks the next round of Questions, at most 3 rounds, and then writes plan.md. This takes some minutes.", { id }, async (input) => {
      const { short, status } = await plan(input.id);
      if (status.state !== "draft") throw new Error(`${short} is ${status.state}; the Grill is for a draft`);
      return bfc.run(dir, ["grill", short, "--json"], { timeout: grillTime });
    }),
    define(
      "take_gate",
      "Take a Gate that the developer asks for. submit, approve, withdraw and request-changes happen at once. close and done are final: the app shows the developer a button, and nothing happens before they press it. 'OK' or 'looks good' alone is no Approval. Under Self-approval approve also submits the developer's own draft.",
      { id, gate: z.enum(["submit", "approve", "withdraw", "request-changes", "close", "done"]), words },
      async ({ id: query, gate, words: said }) => {
        const { found, short, status } = await plan(query);
        if (turn.message === null) throw new Error("no message of the developer started this turn, so nobody can have asked for a Gate");
        await turn.words.check(dir, said, found.id);
        if (gate === "close" || gate === "done") {
          const refusal = (gate === "close" ? close : done)(status);
          if (refusal) throw new Error(refusal);
          turn.decide({ gate, plan: found.id, short_id: short, title: found.title, words: said });
          return `The developer sees a button to ${gate === "close" ? "close" : "finish"} ${short}. Nothing is written until they press it. Say so in one sentence, and do not ask again.`;
        }
        const after = await writer.gate(dir, found.id, gate, gate === "request-changes" ? said : "", { ...me, words: said.trim() });
        if (gate === "approve") did.approved.push(found.id);
        return after;
      },
    ),
    define("start_work", "Start the runner on an approved plan: its crewmates then work on the Tasks in the background. Do it as soon as a plan that the developer wrote is approved. For a plan of somebody else, words must ask for it.", { id, words: words.optional() }, async ({ id: query, words: said }) => {
      const { short, status } = await plan(query);
      if (status.state !== "approved" && status.state !== "in-progress") throw new Error(`${short} is ${status.state}; only an approved plan is worked on`);
      if (!samePerson((await author(dir)).email, status.author.email)) asked(said ?? "", `start the work on the plan of ${status.author.email}`);
      return bfc.run(dir, ["run", short, "--background"]);
    }),
    define(
      "read_crew",
      "Read what the crewmates do. Without an ID: all of them, with their state, their last report and what they cost. With one: the end of its session, and for a question its reports.",
      { crewmate: crewmate.optional(), entries: z.number().int().min(1).max(100).default(20) },
      async ({ crewmate: one, entries }) => {
        if (!one) return JSON.parse(await bfc.run(dir, ["crew", "status", "--json"])) as unknown;
        const log = await bfc.json(dir, ["crew", "log", one, "--json"], decode.crewLog);
        const reports = one.startsWith("crew-") ? await bfc.json(dir, ["crew", "show", one, "--json"], decode.crewReports) : undefined;
        return { reports, entries: log.entries.slice(-entries) };
      },
      true,
    ),
    define(
      "steer_crewmate",
      "Say something to a crewmate: the developer's words, or how a stuck one goes on, once. It starts a stopped or stuck one again. Never widen its Task: another scope or criterion is an edit of the plan.",
      { crewmate, text: z.string().min(1) },
      async ({ crewmate: one, text }) => {
        const out = await bfc.run(dir, ["crew", "steer", one, "-m", text, "--json"], { env: asFirstmate });
        did.helped.push(one);
        return out;
      },
    ),
    define("stop_crewmate", "End the turn of a crewmate; its Task and its work are kept. Do it when the developer asks, or when it works against the plan, and say so.", { crewmate }, ({ crewmate: one }) => bfc.run(dir, ["crew", "stop", one, "--json"], { env: asFirstmate })),
    define(
      "start_question",
      "Start a crewmate that finds something out, when the answer needs a command or a longer look, such as why CI fails. It may run and try things in a copy of its own, and nothing leaves it. Its report wakes you. Never for a change: that needs a plan.",
      { goal: z.string().min(1).describe("What it finds out, in one sentence"), words, plan: id.optional().describe("The plan the question is about") },
      async ({ goal, words: said, plan: query }) => {
        asked(said, "start a crewmate for a question; offer it to them");
        return bfc.run(dir, ["crew", "spawn", "--goal", goal, "--words", said, ...(query ? ["--plan", (await plan(query)).short] : []), "--json"]);
      },
    ),
    define("close_crewmate", "Close a crewmate for a question once the developer goes on to something else. Its reports are kept.", { crewmate }, ({ crewmate: one }) => {
      if (!one.startsWith("crew-")) throw new Error("only a crewmate for a question is closed; that of a Task ends with its Task");
      return bfc.run(dir, ["crew", "close", one]);
    }),
    define("resume_work", "Go on with all work that waits at the limit of the Claude subscription. Only when the developer asks for it.", { words }, ({ words: said }) => {
      asked(said, "resume the work; tell them that it waits");
      return bfc.run(dir, ["crew", "resume", "--json"]);
    }),
    define(
      "read_repository",
      "Read the state of the repository or of GitHub, when no plan and no file says it. target is a commit, branch or range for log, diff and commit, and the number for a pull request or CI run. ci-log has only the failed steps.",
      { what: z.enum(Object.keys(reads) as [string, ...string[]]), target: z.string().default(""), lines: z.number().int().min(1).max(400).default(100) },
      ({ what, target, lines }) => readRepository(dir, what, target, lines),
      true,
    ),
    define("read_usage", "Read what the sessions of the agents used and cost, for one plan or for all.", { id: id.optional() }, async (input) => bfc.run(dir, ["usage", ...(input.id ? [(await plan(input.id)).short] : [])]), true),
  ] as unknown as SdkMcpToolDefinition<z.ZodRawShape>[];
}
