// The Grill of a draft, writing its plan.md, and the answers of the AI in the
// Discussion. Each is one turn of a session with tools of its own.
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Message, PlanDetail } from "@shared/types";
import { z } from "zod";
import { folderOf, readRole, recordUsage } from "../agent/role";
import { runSession, type Ended, type Step } from "../agent/session";
import { define, harness, type Tool } from "../agent/tools";
import type { Bfc } from "../bfc";
import { readConfig } from "../plans/config";
import { grillRounds } from "../plans/discussion";
import { isFinal } from "../plans/state";
import type { PlanReader } from "../plans/reader";
import type { PlanWriter } from "../plans/writer";
import * as prompts from "./prompts";

/** How many rounds a Grill has at most (ADR 0017). */
const maxRounds = 3;

const me = { name: harness };

export interface PlannerOptions {
  bfc: Bfc;
  reader: PlanReader;
  writer: PlanWriter;
  /** Runs the session; a test gives its own. */
  run?: typeof runSession;
}

/** Grilled is what a turn of the Grill came to. */
export interface Grilled {
  plan: string;
  action: "ask" | "write-plan";
  /** The round that was asked, 0 for writing plan.md. */
  round: number;
  questions: { id: string; question: string; options: string[]; recommended: string | null }[];
  plan_saved: boolean;
}

/** Work is one session on a plan. */
interface Work {
  role: "grill" | "write-plan" | "thread";
  plan: PlanDetail;
  instructions: string;
  prompt: string;
  tools: Tool[];
  session?: string;
  signal: AbortSignal;
  onStep?: (step: Step) => void;
}

export class Planner {
  /** The plans whose Grill runs. */
  private readonly grilling = new Set<string>();

  constructor(private readonly options: PlannerOptions) {}

  private async session(dir: string, { role, plan, session = "", ...work }: Work): Promise<Ended> {
    const { bfc, reader } = this.options;
    const root = await reader.top(dir);
    const [config, settings, folder] = await Promise.all([readConfig(root), readRole(bfc, dir, root, role), folderOf(dir)]);
    const began = Date.now();
    const ended = await (this.options.run ?? runSession)({
      ...work,
      dir: root,
      mark: `${plan.short_id}/${role}`,
      prompt: work.prompt + settings.skills,
      claude: config.claude,
      model: config.model,
      effort: settings.effort,
      extra: settings.tools,
      session,
    });
    await recordUsage(folder, role, plan.short_id, began, ended);
    return ended;
  }

  /**
   * grill runs the next turn of the Grill of a draft: it asks a round, or writes
   * plan.md after the last one and when nothing is left to ask (ADR 0028).
   */
  async grill(dir: string, id: string, signal: AbortSignal): Promise<Grilled> {
    const plan = await this.options.reader.plan(dir, id);
    if (this.grilling.has(plan.id)) throw new Error(`the Grill of ${plan.short_id} runs already`);
    this.grilling.add(plan.id);
    try {
      if (plan.state !== "draft") throw new Error(`${plan.short_id} is ${plan.state}; the Grill is for a draft`);
      const rounds = this.rounds(plan);
      const open = rounds.flat().map((one) => plan.messages.find((m) => m.id === one)!).filter((m) => !m.answered);
      if (open.length) throw new Error(`${plan.short_id} has ${open.length} open Question${open.length > 1 ? "s" : ""} of the Grill; the author answers or skips them first:\n${open.map((m) => `  ${m.id}  ${m.body.split("\n", 1)[0]}`).join("\n")}`);
      if (rounds.length < maxRounds) {
        const questions = await this.ask(dir, plan, rounds, signal);
        if (questions.length) return { plan: plan.short_id, action: "ask", round: rounds.length + 1, questions, plan_saved: false };
      }
      await this.write(dir, plan, rounds, signal);
      return { plan: plan.short_id, action: "write-plan", round: 0, questions: [], plan_saved: true };
    } finally {
      this.grilling.delete(plan.id);
    }
  }

  /** rounds are the rounds of the Grill, each the IDs of its Questions. */
  private rounds(plan: PlanDetail): string[][] {
    const messages = plan.messages.map((m) => ({ ...m, replyTo: m.reply_to, recommended: m.recommended ?? "" }));
    return grillRounds(messages, plan.author.email).map((round) => round.map((q) => q.id));
  }

  private async ask(dir: string, plan: PlanDetail, rounds: string[][], signal: AbortSignal): Promise<Grilled["questions"]> {
    let asked: Grilled["questions"] = [];
    const question = z.object({ question: z.string(), options: z.array(z.string()).default([]), recommended: z.string().optional().describe("One of the options, word for word") });
    const tool = define("ask_round", "Ask the Questions of this round, all in one call, in their order. With a mistake in one of them none is asked.", { questions: z.array(question).min(1).max(12) }, async ({ questions }) => {
      if (asked.length) throw new Error("this turn has asked its round; end your turn");
      const made = await this.options.writer.askRound(dir, plan.id, questions.map(({ question: body, options, recommended }) => ({ body, options, recommended })), me);
      asked = questions.map(({ question: text, options, recommended }, i) => ({ id: made[i], question: text, options, recommended: recommended ?? null }));
      return `Asked ${made.length}. The author answers them in the app. End your turn.`;
    });
    const round = rounds.length + 1;
    const last = round === maxRounds ? " It is the last one: ask now what still matters most." : "";
    const what = `This turn asks round ${round} of ${maxRounds}.${last}`;
    const whole = `${prompts.aboutPlan(plan)}\n\n${prompts.aboutGrill(plan, rounds)}\n\n${what}`;
    await this.goOn(dir, plan, { role: "grill", plan, instructions: prompts.grill, tools: [tool], signal }, whole, `The author answered.\n\n${prompts.aboutGrill(plan, rounds)}\n\n${what}`, () => asked.length > 0);
    return asked;
  }

  private async write(dir: string, plan: PlanDetail, rounds: string[][], signal: AbortSignal): Promise<void> {
    const { reader, writer } = this.options;
    const clone = await reader.read(dir);
    const before = reader.resolve(clone, plan.id).planBlob;
    let saved = false;
    const tool = define("save_plan", "Save plan.md, the whole document. It says what is wrong with it and saves nothing then.", { document: z.string().describe("Markdown, without front matter") }, async ({ document }) => {
      if (saved) throw new Error("plan.md is saved; end your turn");
      await writer.savePlan(dir, plan.id, document, before);
      saved = true;
      return "Saved. End your turn.";
    });
    const now = await reader.plan(dir, plan.id);
    const prompt = `${prompts.aboutPlan(now)}\n\n${prompts.aboutGrill(now, rounds)}\n\nThe Grill is finished. Write plan.md now.`;
    // A session of its own: the prompt has all that the Grill came to.
    const ended = await this.session(dir, { role: "write-plan", plan, instructions: prompts.writePlan, prompt, tools: [tool], signal });
    if (saved) return void (await rm(await this.kept(dir, plan.id), { force: true }));
    if (ended.stopped) throw new Error("stopped");
    throw new Error(ended.error || `the turn ended without saving plan.md: ${ended.reply}`);
  }

  /** kept is the file with the session of the Grill of a plan. */
  private async kept(dir: string, id: string): Promise<string> {
    return join(await folderOf(dir), "grill", `${id}.app-session`);
  }

  /** goOn runs a turn in the session of the Grill of the plan, or in a new one with all of it when there is none any more. */
  private async goOn(dir: string, plan: PlanDetail, work: Omit<Work, "prompt">, whole: string, more: string, acted: () => boolean): Promise<void> {
    const file = await this.kept(dir, plan.id);
    const session = (await readFile(file, "utf8").catch(() => "")).trim();
    let ended = await this.session(dir, { ...work, session, prompt: session ? more : whole });
    if (session && !acted() && !ended.stopped && /no conversation found/i.test(ended.error)) ended = await this.session(dir, { ...work, prompt: whole });
    // What was asked is on the plan, whatever came after.
    if (ended.stopped && !acted()) throw new Error("stopped");
    if (ended.error && !acted()) throw new Error(ended.error);
    if (ended.session && !ended.error) {
      await mkdir(join(file, ".."), { recursive: true });
      await writeFile(file, ended.session);
    }
  }

  /** answer replies to an open Question to ai. onText hears of the text of the agent as it comes. */
  async answer(dir: string, questionID: string, signal: AbortSignal, onText: (text: string) => void): Promise<Message> {
    const { reader, writer } = this.options;
    const clone = await reader.read(dir);
    const id = questionID.toUpperCase();
    const holds = [...clone.plans.values()].find((one) => one.messages.some((file) => file.id === id));
    if (!holds) throw new Error(`no Message ${questionID} in any plan`);
    const plan = await reader.plan(dir, holds.id);
    const question = plan.messages.find((m) => m.id === id);
    if (!question?.to.includes("ai")) throw new Error(`${id} is no Question to ai`);
    if (question.answered) throw new Error(`the Question ${id} is already answered`);
    if (isFinal(plan.state)) throw new Error(`${plan.short_id} is ${plan.state}; ${plan.state} is final`);

    const replies: Message[] = [];
    const tool = define("reply", "Answer the Question, once.", { text: z.string().describe("Markdown") }, async ({ text }) => {
      if (replies.length) throw new Error("the Question is answered; stop");
      replies.push(await writer.reply(dir, id, [], text, me));
      return "Written. Stop.";
    });
    const prompt = `${prompts.aboutPlan(plan)}\n\n${prompts.aboutThread(plan, question)}`;
    const onStep = (step: Step) => step.kind === "text" && step.text!.split("\n").forEach(onText);
    const ended = await this.session(dir, { role: "thread", plan, instructions: prompts.answer, prompt, tools: [tool], signal, onStep });
    if (replies.length) return replies[0];
    if (ended.stopped) throw new Error("stopped");
    throw new Error(ended.error ? `the Claude Code turn failed: ${ended.error}` : "the turn ended without a reply; ask again");
  }
}
