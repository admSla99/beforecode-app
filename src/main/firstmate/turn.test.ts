import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it, vi, type TestContext } from "vitest";
import * as decode from "../../../test/decode";
import { tempDir, waitFor } from "../../../test/fake";
import { newService, noGitHub } from "../../../test/service";
import { Overview } from "../overview";
import { git, newProject, plainEnvironment } from "../../../test/repository";
import { approve, by, submit, usage, plan as newPlan, edit as editPlan } from "../../../test/terminal";
import { PlanReader } from "../plans/reader";
import { PlanWriter } from "../plans/writer";
import type { Ended, Start } from "../agent/session";
import { news, type Report, type Snapshot } from "./news";
import type { CrewSide } from "../crewside";
import { FirstmateTurns } from "./turn";
import { Words } from "./words";

// The turns of the First mate on real plans, with the released bfc behind the
// tools. A function takes the place of the model: it uses the tools as Claude
// Code would, over the same checks.
beforeAll(() => plainEnvironment(tempDir()));

type Use = (tool: string, input?: object) => Promise<string>;
type Model = (use: Use, start: Start) => Promise<string>;

/** clone is a repository of Ana with the draft Payments, and an app whose model is what the test says next. */
async function clone(test: TestContext) {
  const { ana: dir, short } = await newProject(tempDir());
  const starts: Start[] = [];
  const models: Model[] = [];
  const run = async (start: Start): Promise<Ended> => {
    starts.push(start);
    const steps: Ended["steps"] = [];
    const use: Use = async (name, input = {}) => {
      steps.push({ kind: "tool_use", tool: `mcp__beforecode__${name}`, tool_id: `t${steps.length}`, input });
      const tool = start.tools.find((one) => one.name === name)!;
      const { content, isError } = (await tool.handler(input as never, {})) as { content: { text: string }[]; isError?: boolean };
      return (isError ? "ERROR " : "") + content[0].text;
    };
    const ended: Ended = { reply: "", error: "", stopped: false, session: "s-1", steps, usage: { duration_ms: 5, models: [{ model: "sonnet", input: 1, cache_read: 0, cache_write: 0, output: 1, cost_usd: 0.25 }] } };
    try {
      ended.reply = await models.shift()!(use, start);
    } catch (e) {
      ended.error = (e as Error).message;
    }
    return ended;
  };
  const none = () => Promise.reject(new Error("no such crewmate"));
  // Nobody works, unless the test says so.
  const crew: CrewSide = { status: async () => ({ repository: "", crewmates: [], finished: [], questions: [] }), log: none, reports: async () => [], steer: none, stop: none, allow: none, close: none, resume: async () => {}, start: none, ask: none, check: none, checking: async () => ({ byHand: null, delivers: false }), leave: async () => {}, changes: async () => "", work: async (_dir, work) => work };
  const { service, sent } = newService({ said: null, crew, session: run }, test.onTestFinished);
  // A wake, told apart from the queue: null when nothing started a turn.
  const [reader, words] = [new PlanReader(), new Words(new PlanReader())];
  const turns = new FirstmateTurns({ reader, overview: new Overview(reader, noGitHub), writer: new PlanWriter(reader), words, crew, decide: () => {}, grill: async () => ({}), run });
  const wake = (model?: Model) => {
    if (model) models.push(model);
    return turns.run(dir, null, new AbortController().signal);
  };
  /** say sends a message and returns the reply, or the error. */
  const say = async (message: string, model: Model) => {
    models.push(model);
    const id = await service.SendToFirstmate(dir, message);
    const end = await waitFor(() => sent.firstmate.find((e) => e.id === id && (e.kind === "answered" || e.kind === "failed")), 90_000);
    return end.reply || `FAILED ${end.error}`;
  };
  const plan = () => new PlanReader().plan(dir, short);
  return { dir, short, crew, service, sent, starts, say, wake, next: (model: Model) => void models.push(model), plan };
}

/** all runs the calls one after the other and returns what each answered. */
const all = (...calls: [string, object?][]): Model => async (use) => {
  const out: string[] = [];
  for (const [tool, input] of calls) out.push(await use(tool, input));
  return out.join("\n---\n");
};

it.concurrent("answers a message, goes on with the session, and keeps the turn where bfc reads it", async (test) => {
  const { dir, short, service, starts, say, sent } = await clone(test);
  const first = await say("What is there?", all(["list_plans"], ["read_plan", { id: short }], ["read_inbox"], ["read_crew"], ["read_repository", { what: "log" }], ["read_usage"]));
  expect(first).not.toContain("ERROR");
  expect(first).toContain("Payments");
  expect(first).toContain("AC-1: A card payment succeeds.");
  expect(starts[0]).toMatchObject({ session: "", effort: "medium", dir: expect.stringContaining("Ana") as string });
  expect(starts[0].prompt).toContain(`${short} Payments (draft)`);
  expect(starts[0].prompt).toContain("ana@example.com");
  expect(starts[0].prompt.trimEnd()).toMatch(/## Developer's message\n\nWhat is there\?$/);

  await by().comment(dir, short, "", "x");
  await submit(dir, short);
  await say("And now?", async () => "In review.");
  expect(starts[1]).toMatchObject({ session: "s-1" });
  expect(starts[1].prompt).toContain(`- ${short}: was draft, is in-review`);

  const log = await service.FirstmateLog(dir);
  expect(log.map((turn) => [turn.message, turn.events.length])).toEqual([["What is there?", 6], ["And now?", 0]]);
  expect((await usage(dir)).roles).toMatchObject([{ name: "firstmate", sessions: 2, cost_usd: 0.5 }]);
  expect(sent.firstmate.map((e) => e.kind)).toEqual(["queued", "started", "answered", "queued", "started", "answered"]);
  expect(existsSync(join(dir, ".git", "beforecode", "firstmate", "session"))).toBe(false); // that of bfc
}, 240_000);

it.concurrent("writes a plan, asks and comments as an agent, and gets wrong input back", async (test) => {
  const { dir, short, say, plan } = await clone(test);
  const ask = { id: short, to: ["ana@example.com"], question: 'Should "EUR" & \'USD\' work, or $(both)?', ref: "plan.md#AC-1", options: ["EUR only", 'EUR & "USD"'] };
  const out = (await say("A new idea: export as CSV", all(
    ["write_intent", { title: 'Export: "CSV"', labels: ["export"], body: "## The ask\n\n\"A new idea: export as CSV\"\n" }],
    ["ask_question", { ...ask, recommended: "EUR" }],
    ["ask_question", { ...ask, options: ["one"] }],
    ["ask_question", { ...ask, recommended: "EUR only" }],
    ["ask_question", ask],
    ["ask_question", { ...ask, beside: true, question: "Another?" }],
    ["comment", { id: short, text: "Seen." }],
    ["comment", { id: "bfc-none", text: "?" }],
    ["ask_question", { id: short }],
    ["write_intent", { id: short, title: "Payments again", body: "## Problem\n" }],
  ))).split("\n---\n");
  expect(out.map((one) => one.startsWith("ERROR"))).toEqual([false, true, true, false, true, false, false, true, true, false]);
  expect(out[1]).toContain('"EUR" is not one of the options');
  expect(out[4]).toContain("already asks this");
  const { messages, title } = await plan();
  expect(title).toBe("Payments again");
  expect(messages.map((m) => [m.body, m.agent, m.recommended])).toEqual([[ask.question, "claude-code", "EUR only"], ["Another?", "claude-code", null], ["Seen.", "claude-code", null]]);
  expect(messages[0].options).toEqual(ask.options);
  const made = (await new PlanReader().list(dir)).find((one) => one.title === 'Export: "CSV"')!;
  expect(made).toMatchObject({ state: "draft", labels: ["export"] });
  expect((await new PlanReader().plan(dir, made.short_id)).intent).toContain('"A new idea: export as CSV"');
}, 240_000);

describe("a Gate", () => {
  it.concurrent("needs the developer's own sentence and the plan that they saw", async (test) => {
    const { short, say, plan, dir } = await clone(test);
    const gate = (words: string, which = "submit") => all(["take_gate", { id: short, gate: which, words }]);
    expect(await say("Do not submit it.", gate("submit it"))).toContain("did not write");
    // Written before the plan.md that it would submit.
    expect(await say("Change the plan. Submit the plan.", async (use) => {
      const text = (await plan()).plan!.replace("Stripe.", "Adyen.");
      const file = join(dir, "plan.txt");
      writeFileSync(file, text);
      await editPlan(dir, short, text);
      return use("take_gate", { id: short, gate: "submit", words: "Submit the plan." });
    })).toContain("plan.md changed after");
    expect((await plan()).state).toBe("draft");

    expect(await say("Submit the plan now. Thanks!", gate("Submit the plan now."))).toContain('"state": "in-review"');
    expect(await say("Take it back", gate("Take it back", "withdraw"))).toContain('"state": "draft"');
    // Old words take nothing twice.
    expect(await say("Hm.", gate("Submit the plan now."))).toContain("a Gate was taken on the plan after");
    expect((await plan()).state).toBe("draft");
  }, 240_000);

  it.concurrent("keeps the words in the Event, and approves the own draft under Self-approval", async (test) => {
    const { short, say, dir, wake } = await clone(test);
    const config = join(dir, ".beforecode", "config.yaml");
    writeFileSync(config, readFileSync(config, "utf8").replace(/required_approvals: \d+/, "required_approvals: 0"));
    expect(await say("Schváľ ten plán, prosím.", all(["take_gate", { id: short, gate: "approve", words: "Schváľ ten plán, prosím." }]))).toContain('"state": "approved"');
    const plan = await new PlanReader().plan(dir, short);
    expect(plan).toMatchObject({ state: "approved", approvals_in_words: [{ email: "ana@example.com", agent: "claude-code", words: "Schváľ ten plán, prosím." }] });
    // It carried the Approval out itself, so that wakes nobody.
    expect(await wake()).toBeNull();
  }, 240_000);

  it.concurrent("that is final waits for the press on a button, which checks the rule again", async (test) => {
    const { short, say, plan, service, sent, dir } = await clone(test);
    const asks = (gate: string, words: string) => say(words, all(["take_gate", { id: short, gate, words }]));
    expect(await asks("done", "It is finished.")).toContain("only an in-progress plan is marked done");
    expect(await service.FirstmateDecisions(dir)).toEqual([]);

    expect(await asks("close", "Close the payments plan.")).toContain("Nothing is written until they press it");
    expect((await plan()).state).toBe("draft");
    const [card] = await service.FirstmateDecisions(dir);
    expect(card).toMatchObject({ gate: "close", short_id: short, title: "Payments", words: "Close the payments plan." });
    expect(sent.decisions.at(-1)).toEqual({ repository: dir, decisions: [card] });
    await service.DecideFirstmate(dir, card.id, false, "");
    expect(await service.FirstmateDecisions(dir)).toEqual([]);
    await expect(service.DecideFirstmate(dir, card.id, true, "")).rejects.toThrow("does not wait for you any more");
    expect((await plan()).state).toBe("draft");

    await asks("close", "Really close it.");
    const [again] = await service.FirstmateDecisions(dir);
    await service.DecideFirstmate(dir, again.id, true, "");
    expect((await plan()).state).toBe("closed");
    expect(await service.FirstmateDecisions(dir)).toEqual([]);

    await newPlan(dir, "Second", null);
    const second = (await new PlanReader().list(dir))[0].short_id;
    await say("Close the second.", all(["take_gate", { id: second, gate: "close", words: "Close the second." }]));
    await by().close(dir, second);
    const [late] = await service.FirstmateDecisions(dir);
    await expect(service.DecideFirstmate(dir, late.id, true, "")).rejects.toThrow("closed is final");
    expect(await service.FirstmateDecisions(dir)).toHaveLength(1);
  }, 240_000);
});

it.concurrent("starts work and crewmates only where it may", async (test) => {
  const { short, say } = await clone(test);
  const out = (await say("Look at why CI fails.", all(
    ["start_work", { id: short }],
    ["start_question", { goal: "Why does CI fail?", words: "Look at CI" }],
    ["close_crewmate", { crewmate: `${short}/T-1` }],
    ["resume_work", { words: "Go on" }],
    ["steer_crewmate", { crewmate: `${short}/T-1`, text: "Go on" }],
    ["run_grill", { id: "bfc-nope" }],
  ))).split("\n---\n");
  expect(out[0]).toContain("only an approved plan is worked on");
  expect(out[1]).toContain("quote whole sentences of it");
  expect(out[2]).toContain("only a crewmate for a question is closed");
  expect(out[3]).toContain("quote whole sentences of it");
  for (const one of out) expect(one).toMatch(/^ERROR /);
}, 240_000);

it.concurrent("reads the repository and runs nothing else", async (test) => {
  const { say, dir } = await clone(test);
  writeFileSync(join(dir, "new.txt"), "x\n".repeat(300));
  const out = (await say("Look", all(
    ["read_repository", { what: "status" }],
    ["read_repository", { what: "commit", target: "HEAD" }],
    ["read_repository", { what: "log", target: "--output=stolen.txt" }],
    ["read_repository", { what: "log", target: "HEAD; touch stolen.txt" }],
    ["read_repository", { what: "pull-request", target: "1; rm" }],
    ["read_repository", { what: "push" }],
  ))).split("\n---\n");
  expect(out[0]).toContain("?? new.txt");
  expect(out[1]).toContain("Set up BeforeCode");
  for (const one of out.slice(2)) expect(one).toMatch(/^ERROR /);
  expect(existsSync(join(dir, "stolen.txt"))).toBe(false);
}, 240_000);

it.concurrent("wakes for an answer that it waits for, and only once", async (test) => {
  const { dir, short, starts, say, wake } = await clone(test);
  expect(await wake()).toBeNull(); // the first look
  await say("Ask Ben", all(["ask_question", { id: short, to: ["ben@example.com"], question: "Which cards?" }]));
  expect(await wake()).toBeNull();
  const question = (await new PlanReader().plan(dir, short)).messages[0].id;
  await by().reply(dir, question, [], "not Ben"); // Ana's words answer no Question to Ben
  expect(await wake()).toBeNull();
  await git(dir, "config", "user.email", "ben@example.com");
  await by().reply(dir, question, [], "All of them.");
  await git(dir, "config", "user.email", "ana@example.com");

  // What a turn that failed was told is news again.
  await expect(wake(async () => Promise.reject(new Error("rate limited")))).rejects.toThrow("rate limited");
  expect(starts.at(-1)).toMatchObject({ effort: "low" });
  expect(starts.at(-1)!.prompt).toContain(`the Question ${question} was answered`);
  const take = all(["take_gate", { id: short, gate: "submit", words: "Ask Ben" }], ["resume_work", { words: "Ask Ben" }]);
  const refused = (await wake(take))!.split("\n---\n");
  for (const one of refused) expect(one).toMatch(/^ERROR no message of the developer/);
  expect(await wake()).toBeNull();
}, 240_000);

// Issue #66: what a wake failed with stays for a client that joins later, so it would be in the conversation of a new repository.
it.concurrent("has nothing new where there are no plans, and a message says so", async (test) => {
  const { expect } = test;
  const dir = tempDir();
  await git(dir, "init", "-q");
  const { service, sent } = newService({ said: null, autoWake: true }, test.onTestFinished);
  await service.OpenRepository(dir);
  const id = await service.SendToFirstmate(dir, "Plan it");
  await waitFor(() => sent.firstmate.some((e) => e.id === id && e.kind === "failed"));
  expect((await service.FirstmateSoFar(dir)).events).toMatchObject([{ id, error: "this repository has no plans yet" }]);
});

it.concurrent("leaves a stuck crewmate that it does not help to the developer", async (test) => {
  const { dir, short, crew, starts, wake, next, service, sent } = await clone(test);
  const config = join(dir, ".beforecode", "config.yaml");
  writeFileSync(config, readFileSync(config, "utf8").replace(/required_approvals: \d+/, "required_approvals: 0"));
  await approve(dir, short);
  await wake();
  const stuck = { id: `${short}/T-1`, short_id: short, title: "Payments", task: "T-1", text: "Add the client.", state: "stuck", report: { id: "01R", kind: "stuck" }, last_report: "Which client?" };
  crew.status = async () => decode.crew({ crewmates: [stuck], finished: [], questions: [] });
  crew.steer = async () => ({ words: "01W", state: "waiting" });
  const wakes = (service as unknown as { firstmate: { wake(dir: string): void } }).firstmate;

  wakes.wake(dir);
  await waitFor(() => starts.length === 1, 30_000);
  expect(starts[0].prompt).toContain(`Crewmate ${short}/T-1 reports stuck: Which client?`);
  const ends = (n: number) => waitFor(() => sent.firstmate.filter((e) => e.kind === "answered" || e.kind === "failed").length >= n, 90_000);
  await ends(1); // it failed, the model had nothing to say: so it is told again
  const app = () => JSON.parse(readFileSync(join(dir, ".git", "beforecode", "firstmate", "app.json"), "utf8")) as { left: string[] };
  expect(app().left).toEqual([]);

  // One that it helped is no matter of the developer yet.
  next(all(["steer_crewmate", { crewmate: `${short}/T-1`, text: "The one of Stripe." }]));
  wakes.wake(dir);
  await ends(2);
  expect(app().left).toEqual([]);

  next(async () => "It needs you.");
  wakes.wake(dir);
  await ends(3);
  expect(app().left).toEqual(["01R"]);
  await service.OpenRepository(dir);
  // The loop of the app looks again and again; a look that runs already may be the one from before.
  const { crew: reader } = service as unknown as { crew: { check(dir: string): Promise<void> } };
  await vi.waitFor(async () => {
    await reader.check(dir);
    expect(sent.crew.at(-1)?.crewmates[0]).toMatchObject({ state: "stuck", unhelped: true });
  }, { timeout: 20_000, interval: 200 });
  // It is told once.
  const told = starts.length;
  wakes.wake(dir);
  await new Promise((r) => setTimeout(r, 2000));
  expect(starts).toHaveLength(told);
}, 240_000);

it.concurrent("goes on with its session after a turn that failed", async (test) => {
  const { starts, say } = await clone(test);
  await say("One", async () => "1");
  expect(await say("Two", () => Promise.reject(new Error("You've hit your limit")))).toBe("FAILED You've hit your limit");
  await say("Three", async () => "3");
  expect(starts.map((s) => s.session)).toEqual(["", "s-1", "s-1"]);
}, 240_000);

it.concurrent("begins anew when its session is gone, and keeps going with a broken file", async (test) => {
  const { dir, starts, say } = await clone(test);
  await say("One", async () => "1");
  expect(await say("Two", async (_use, start) => {
    if (start.session) throw new Error("No conversation found with session ID");
    return "never";
  })).toContain("FAILED"); // the second try has no model left
  expect(starts.slice(1).map((s) => s.session)).toEqual(["s-1", ""]);
  expect(starts[2].prompt).toContain("## Your developer");
  appendFileSync(join(dir, ".git", "beforecode", "firstmate", "app.json"), "}}");
  expect(await say("Three", async () => "3")).toBe("3");
}, 240_000);

describe("the news", () => {
  const plan = { short: "bfc-1aaa", state: "draft", mine: true, answers: {}, rounds: [], unfinished: [], approvals: [] };
  const snapshot = (over: object = {}, rest: Partial<Snapshot> = {}): Snapshot => ({ plans: { P: { ...plan, ...over } }, inbox: [], reports: {}, finished: [], ...rest });
  const report = (kind: string, waits = false): Report => ({ crewmate: "bfc-1aaa/T-1", id: "R", kind, goal: "", text: "x", waits });
  const none: Report[] = [];
  it.each([
    ["nothing", snapshot(), none, [], false],
    ["a finished round of the Grill", snapshot({ answers: { Q: "A" }, rounds: ["Q"] }), none, [], true],
    ["an answer in a round that is open", snapshot({ answers: { Q: "A" }, unfinished: ["Q", "R"] }), none, [], false],
    ["an answer on the plan of somebody else", snapshot({ mine: false, answers: { Q: "A" } }), none, [], false],
    ["an answer that the runner takes up", snapshot({ state: "in-progress", answers: { Q: "A" } }), none, [], false],
    ["an answer to its own Question there", snapshot({ state: "in-progress", answers: { Q: "A" } }), none, ["Q"], true],
    ["an Approval", snapshot({ state: "approved", approvals: ["E"] }), none, [], true],
    ["a plan that is built", snapshot({}, { finished: ["bfc-1aaa"] }), none, [], true],
    ["something in the Inbox", snapshot({}, { inbox: ["{}"] }), none, [], false],
    ["a crewmate that is done", snapshot(), [report("done")], [], false],
    ["one at its cost limit", snapshot(), [report("limit")], [], false],
    ["one that is stuck", snapshot(), [report("stuck", true)], [], true],
    ["an answer to a question", snapshot(), [report("answer")], [], true],
  ])("of %s", (_what, now, reports, asked, wake) => {
    expect(news(snapshot(), now, reports, asked).wake).toBe(wake);
    // The first look at a clone wakes nobody, but for a crewmate that waits.
    expect(news(null, now, reports, asked).wake).toBe(reports.some((r) => r.waits));
  });
});
