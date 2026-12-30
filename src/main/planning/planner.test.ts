import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it, type TestContext } from "vitest";
import { releasedBfc } from "../../../scripts/bfc.mjs";
import { tempDir, waitFor } from "../../../test/fake";
import { newService } from "../../../test/service";
import { git, newProject, plainEnvironment, planMD, realBfc, runBfc } from "../../../test/repository";
import type { Ended, Start } from "../agent/session";
import { PlanReader } from "../plans/reader";
import { PlanWriter } from "../plans/writer";
import { Planner } from "./planner";

// The Grill, plan.md and the answers on real plans. A function takes the place
// of the model, and the released bfc says what came of it.
const path = releasedBfc();
beforeAll(() => plainEnvironment(tempDir()));

type Use = (tool: string, input?: object) => Promise<string>;
type Model = (use: Use, start: Start) => Promise<string>;

async function clone(test: TestContext) {
  const { ana: dir, short } = await newProject(path, tempDir());
  const starts: Start[] = [];
  const models: Model[] = [];
  const run = async (start: Start): Promise<Ended> => {
    starts.push(start);
    const use: Use = async (name, input = {}) => {
      const { content, isError } = (await start.tools.find((one) => one.name === name)!.handler(input as never, {})) as { content: { text: string }[]; isError?: boolean };
      return (isError ? "ERROR " : "") + content[0].text;
    };
    const ended: Ended = { reply: "", error: "", stopped: false, session: `s-${starts.length}`, steps: [], usage: { duration_ms: 1, models: [{ model: "sonnet", input: 1, cache_read: 0, cache_write: 0, output: 1, cost_usd: 0.25 }] } };
    try {
      ended.reply = await models.shift()!(use, start);
    } catch (e) {
      ended.error = (e as Error).message;
    }
    ended.stopped = start.signal.aborted;
    return ended;
  };
  const bfc = realBfc();
  const reader = new PlanReader();
  const writer = new PlanWriter(reader);
  const planner = new Planner({ bfc, reader, writer, run });
  const plan = () => new PlanReader().plan(dir, short);
  const grill = (...next: Model[]) => {
    models.push(...next);
    return planner.grill(dir, short, new AbortController().signal);
  };
  /** open are the Questions of the Grill that wait for Ana. */
  const open = async () => (await plan()).messages.filter((m) => m.answered === false);
  const answerAll = async (text: string) => {
    for (const m of await open()) await writer.reply(dir, m.id, [], text);
  };
  const app = () => newService({ bfc, session: run }, test.onTestFinished);
  return { dir, short, starts, models, planner, writer, plan, grill, open, answerAll, app, cli: (...args: string[]) => runBfc(path, dir, args) };
}

const cards = { question: "Which cards?", options: ["All of them", "Only Visa"], recommended: "All of them" };
const asks = (...questions: object[]): Model => (use) => use("ask_round", { questions });
const nothing: Model = async () => "Nothing is left to ask.";
const saves = (document: string): Model => (use) => use("save_plan", { document });
const better = planMD.replace("Stripe.", "Adyen.");

describe("the Grill", () => {
  it.concurrent("asks at most 3 rounds, goes on with its session, and then writes plan.md", async (test) => {
    const { short, starts, plan, grill, open, answerAll, writer, dir, cli } = await clone(test);
    expect(await grill(asks(cards, { question: "Who pays the fee?" }))).toEqual({ plan: short, action: "ask", round: 1, plan_saved: false, questions: [{ id: expect.any(String) as string, ...cards }, { id: expect.any(String) as string, question: "Who pays the fee?", options: [], recommended: null }] });
    expect(starts[0]).toMatchObject({ session: "", mark: `${short}/grill`, effort: "high" });
    expect(starts[0].prompt).toContain("This turn asks round 1 of 3.");
    expect(starts[0].prompt).toContain("Cards fail.");
    // One commit has the whole round, and bfc sees a Grill Question.
    expect(await git(dir, "log", "-1", "--format=%s", "refs/beforecode/plans")).toBe(`bfc grill ${short}`);
    const [first, second] = await open();
    expect(first).toMatchObject({ agent: "claude-code", to: ["ana@example.com"], ref: "intent.md", ...{ body: cards.question, options: cards.options, recommended: cards.recommended } });
    await expect(grill()).rejects.toThrow(`has 2 open Questions of the Grill; the author answers or skips them first:\n  ${first.id}  Which cards?`);

    await writer.reply(dir, first.id, [], "Only Visa");
    await writer.skip(dir, second.id);
    expect(await grill(asks({ question: "Until when?" }))).toMatchObject({ action: "ask", round: 2 });
    expect(starts[1]).toMatchObject({ session: "s-1" });
    expect(starts[1].prompt).toContain("Answer: Only Visa");
    expect(starts[1].prompt).toContain("Skipped by the author: not decided.");
    await answerAll("May");
    expect(await grill(asks({ question: "And then?" }))).toMatchObject({ action: "ask", round: 3 });
    expect(starts[2].prompt).toContain("It is the last one");
    await answerAll("Nothing");

    // No fourth round.
    expect(await grill(saves(better))).toEqual({ plan: short, action: "write-plan", round: 0, questions: [], plan_saved: true });
    expect(starts[3]).toMatchObject({ session: "", mark: `${short}/write-plan` });
    expect(starts[3].prompt).toContain("### Round 3");
    expect((await plan()).plan).toBe(better);
    expect(await cli("usage", short)).toMatch(/grill\s+3[\s\S]*write-plan\s+1/);
    await cli("push");
    expect(await cli("doctor").catch((e: { stdout: string }) => e.stdout)).not.toMatch(/FAIL/);
  }, 240_000);

  it.concurrent("writes plan.md when nothing is left to ask, and only a good one", async (test) => {
    const { grill, plan, dir, short, starts } = await clone(test);
    const heard: string[] = [];
    expect(await grill(nothing, async (use) => {
      heard.push(await use("save_plan", { document: "## Context\n" }), await use("save_plan", { document: better.replaceAll("\n", "\r\n") }), await use("save_plan", { document: better }));
      return "Saved.";
    })).toMatchObject({ action: "write-plan", plan_saved: true });
    expect(heard[0]).toMatch(/^ERROR plan\.md was not saved[\s\S]*missing section "## Approach"/);
    expect(heard[1]).toBe("Saved. End your turn.");
    expect(heard[2]).toContain("ERROR plan.md is saved");
    expect((await plan()).plan).toBe(better);
    expect(starts).toHaveLength(2);
    // The session of a finished Grill is not kept.
    const kept = join(dir, ".git", "beforecode", "grill");
    expect(existsSync(kept) ? readdirSync(kept) : []).toEqual([]);

    await expect(grill(nothing, async () => "I could not.")).rejects.toThrow("the turn ended without saving plan.md: I could not.");
    await runBfc(path, dir, ["submit", short]);
    await expect(grill()).rejects.toThrow("is in-review; the Grill is for a draft");
  }, 240_000);

  it.concurrent("asks nothing of a round with a mistake, and only one round in a turn", async (test) => {
    const { grill, open, plan } = await clone(test);
    const heard: string[] = [];
    await grill(async (use) => {
      for (const bad of [{ ...cards, recommended: "All" }, { ...cards, options: ["One"] }, { question: " " }, { ...cards, options: ["a", "a"], recommended: "a" }]) {
        heard.push(await use("ask_round", { questions: [{ question: "Good?" }, bad] }));
      }
      expect((await plan()).messages).toEqual([]);
      heard.push(await use("ask_round", { questions: [] }), await use("ask_round", { questions: [cards] }), await use("ask_round", { questions: [cards] }));
      return "";
    });
    expect(heard.map((one) => one.startsWith("ERROR"))).toEqual([true, true, true, true, true, false, true]);
    expect(heard[0]).toContain('nothing was asked: Question 2: the recommended answer "All"');
    expect(await open()).toHaveLength(1);
  }, 240_000);

  it.concurrent("does not write over a plan.md that somebody changed meanwhile", async (test) => {
    const { grill, plan, dir, short } = await clone(test);
    const mine = planMD.replace("Stripe.", "PayPal.");
    let heard = "";
    await expect(grill(nothing, async (use) => {
      await realBfc().run(dir, ["edit", short, "--stdin", "--force"], { stdin: mine });
      return (heard = await use("save_plan", { document: better }));
    })).rejects.toThrow("without saving");
    expect(heard).toContain("somebody changed plan.md");
    expect((await plan()).plan).toBe(mine);
  }, 240_000);

  it.concurrent("begins a new session with all of the Grill when the old one is gone, and keeps it after another failure", async (test) => {
    const { grill, starts, answerAll, planner, dir, short } = await clone(test);
    await grill(asks(cards));
    await answerAll("Only Visa");
    await expect(grill(() => Promise.reject(new Error("You've hit your limit")))).rejects.toThrow("hit your limit");
    expect(await grill(() => Promise.reject(new Error("No conversation found with session ID: s-1")), asks({ question: "Until when?" }))).toMatchObject({ round: 2 });
    expect(starts.map((s) => s.session)).toEqual(["", "s-1", "s-1", ""]);
    expect(starts[3].prompt).toContain("Cards fail.");
    expect(starts[3].prompt).toContain("Answer: Only Visa");

    await answerAll("May");
    const stop = new AbortController();
    stop.abort();
    await expect(planner.grill(dir, short, stop.signal)).rejects.toThrow("stopped");
  }, 240_000);

  it.concurrent("runs once for a plan at a time", async (test) => {
    const { grill, starts, planner, dir, short } = await clone(test);
    let end = () => {};
    const first = grill(() => new Promise((r) => (end = () => r(""))), saves(better));
    await waitFor(() => starts.length === 1);
    await expect(planner.grill(dir, short, new AbortController().signal)).rejects.toThrow("runs already");
    end();
    expect(await first).toMatchObject({ plan_saved: true });
  }, 240_000);
});

describe("an answer to a Question to ai", () => {
  it.concurrent("is one reply, and its text streams", async (test) => {
    const { app, models, starts, dir, short, plan, cli } = await clone(test);
    const { service, sent } = app();
    models.push(async (use, start) => {
      start.onStep!({ kind: "text", text: "Let me look.\nAt the code." });
      start.onStep!({ kind: "tool_use", tool: "Read", input: {} });
      return (await use("reply", { text: "Because the shop uses it." })) + (await use("reply", { text: "Again." }));
    });
    const question = await service.AskClaude(dir, short, "plan.md#approach", "Why Stripe?");
    const end = await waitFor(() => sent.turn.find((e) => e.kind === "answered" || e.kind === "failed"), 90_000);
    expect(end).toMatchObject({ kind: "answered", reply: { body: "Because the shop uses it.", agent: "claude-code", reply_to: question.id } });
    expect(sent.turn.filter((e) => e.kind === "text").map((e) => e.text)).toEqual(["Let me look.", "At the code."]);
    expect(starts[0]).toMatchObject({ mark: `${short}/thread`, session: "" });
    expect(starts[0].prompt).toContain("It is about plan.md#approach.");
    expect((await plan()).messages.map((m) => [m.body, m.answered])).toEqual([["Why Stripe?", true], ["Because the shop uses it.", null]]);
    expect(await cli("usage", short)).toMatch(/thread\s+1/);

    models.push(async (use) => use("reply", { text: "Yes." }));
    await service.AskClaudeAgain(dir, short, end.reply!.id, "And refunds?");
    await waitFor(() => sent.turn.filter((e) => e.kind === "answered").length === 2, 90_000);
    // The whole Thread, and nothing asked twice.
    expect(starts[1].prompt.indexOf("Why Stripe?")).toBeLessThan(starts[1].prompt.indexOf("Because the shop uses it."));
    await expect((await clone(test)).planner.answer(dir, question.id, new AbortController().signal, () => {})).rejects.toThrow("is already answered");
  }, 240_000);

  it.concurrent("reaches a plan that is worked on, and says when there is none", async (test) => {
    const { app, models, dir, short, cli } = await clone(test);
    const config = join(dir, ".beforecode", "config.yaml");
    writeFileSync(config, readFileSync(config, "utf8").replace(/required_approvals: \d+/, "required_approvals: 0"));
    await cli("approve", short);
    const { service, sent } = app();
    models.push(async () => "I looked.", async (use) => use("reply", { text: "Yes." }));
    const question = await service.AskClaude(dir, short, "", "Is it safe?");
    expect(await waitFor(() => sent.turn.find((e) => e.kind === "failed"), 90_000)).toMatchObject({ error: "the turn ended without a reply; ask again", missingClaude: false });
    await service.Answer(dir, short, question.id);
    expect(await waitFor(() => sent.turn.find((e) => e.kind === "answered"), 90_000)).toMatchObject({ reply: { body: "Yes." } });
  }, 240_000);
});

it("runs the Grill for the First mate, and stops it with its turn", async (test) => {
  const { app, models, starts, dir, short } = await clone(test);
  const { service, sent } = app();
  let result = "";
  models.push(async (use) => (result = await use("run_grill", { id: short })), asks(cards));
  await service.SendToFirstmate(dir, "Grill it");
  await waitFor(() => sent.firstmate.some((e) => e.kind === "answered"), 90_000);
  expect(JSON.parse(result)).toMatchObject({ action: "ask", round: 1, questions: [{ question: "Which cards?" }] });

  const { open, writer } = { open: (await new PlanReader().plan(dir, short)).messages, writer: new PlanWriter(new PlanReader()) };
  await writer.reply(dir, open[0].id, [], "Visa");
  models.push(async (use) => use("run_grill", { id: short }), (_use, start) => new Promise((_r, reject) => start.signal.addEventListener("abort", () => reject(new Error("aborted")))));
  await service.SendToFirstmate(dir, "Go on");
  await waitFor(() => starts.length === 4, 90_000);
  await service.StopFirstmate();
  expect(starts[3].signal.aborted).toBe(true);
  expect(sent.firstmate.at(-1)).toMatchObject({ kind: "stopped" });
}, 240_000);

