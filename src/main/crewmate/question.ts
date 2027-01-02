// A Crewmate that finds something out (ADR 0060 of admSla99/BeforeCode). It has
// no plan and no Claim, because it changes nothing: its worktree is a laboratory
// that nothing leaves. What it leaves are its reports.
import { randomInt } from "node:crypto";
import { appendFile, mkdir, readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { folderOf } from "../agent/role";
import { define, type Tool } from "../agent/tools";
import type { Session } from "../gate/gate";
import { readKept, writeKept } from "../kept";
import { readConfig } from "../plans/config";
import { ids } from "../plans/ulid";
import { branchOf, defaultStart, hasLaboratory, laboratory, removeLaboratory } from "../tasks/worktree";
import * as prompts from "./prompts";
import { begin, crewFolder, Worker, type AtLimit, type KeptWorker, type Live, type Speaker } from "./worker";

/** How long an answered one stays open without activity, in ms. */
const closesAfter = 7 * 24 * 3_600_000;

/** Finding is a report of a Crewmate for a question. None is ever changed or deleted. */
export interface Finding {
  id: string;
  at: string;
  kind: "answer" | "stuck";
  /** How sure the answer is, "" when it is stuck. */
  sure: "high" | "medium" | "low" | "";
  text: string;
}

/** Asked is what the developer wants to know. */
export interface Asked {
  /** What it finds out, in one sentence. */
  goal: string;
  /** The words with which the developer asked. */
  words: string;
  /** The plan it is about, "" for none. */
  plan?: string;
}

interface Kept extends KeptWorker {
  goal: string;
  words: string;
  /** The ULID of the plan, "" for none. */
  plan: string;
  /** When it was asked, and when it reported last. */
  at: string;
  last: string;
  /** When it was closed, "" while it is open. */
  closed: string;
  report: Finding | null;
}

/** "yes" goes on; "waits" and "helped" are stuck, before and after a help of the First mate. */
export type QuestionState = "yes" | "answered" | "waits" | "helped" | "stopped" | "cost" | "spend" | "closed";

/** Question is one of them as it is now. */
export interface Question extends Required<Asked> {
  id: string;
  at: string;
  state: QuestionState;
  /** Why it is stopped when no person stopped it. */
  why: string;
  /** Who stopped it, "" when nobody did: a person, or "cost" or "spend". */
  stopped: string;
  report: Finding | null;
}

export type Found = { to: "answered" } | { to: "waits" } | { to: "stopped" } | AtLimit;

/** The letters of an ID, without those that look alike. */
const letters = "23456789abcdefghjkmnpqrstuvwxyz";
export const isID = (id: string) => /^crew-[2-9a-z]{4}$/.test(id);

export class Questions extends Worker<Kept> {
  /** An answer is no reason to help. */
  protected override stuck = (kept: Kept) => kept.report?.kind === "stuck";

  /** ask makes the Crewmate and returns its ID. work has it begin. */
  async ask(dir: string, { goal, words, plan = "" }: Asked): Promise<string> {
    const { reader } = this.worker;
    if (!goal.trim() || /[\r\n]/.test(goal.trim())) throw new Error("say in one line what the Crewmate finds out");
    if (!words.trim()) throw new Error("the words with which the developer asked are missing");
    const about = plan && reader.resolve(await reader.read(dir), plan).id;
    const { model } = await readConfig(await reader.top(dir));
    const at = new Date().toISOString();
    for (;;) {
      const id = `crew-${Array.from({ length: 4 }, () => letters[randomInt(letters.length)]).join("")}`;
      const file = await this.file(dir, id);
      // The old BeforeCode has its own in the same place.
      if ((await readKept(file)) || (await hasLaboratory(dir, id))) continue;
      await writeKept(file, { ...begin(model), goal: goal.trim(), words: words.trim(), plan: about, at, last: at, closed: "", report: null } satisfies Kept);
      return id;
    }
  }

  /** work looks into the question until it is answered or waits, or signal is aborted. It goes on where it left off. */
  async work(dir: string, id: string, signal: AbortSignal, answers?: () => void): Promise<Found> {
    const file = await this.file(dir, id);
    const kept = await this.known(file, id);
    if (kept.closed) throw new Error(`${id} is closed`);
    return this.during(file, kept, answers, (live) => this.go(dir, id, live, signal));
  }

  private async go(dir: string, id: string, live: Live<Kept>, signal: AbortSignal): Promise<Found> {
    const { kept, file, save } = live;
    const root = await laboratory(dir, id, await this.start(dir, kept.plan));
    let next = !kept.session || (await this.unread(file)).length ? "" : prompts.goOnQuestion;
    kept.report = null;
    await save();
    for (;;) {
      if (signal.aborted) return { to: "stopped" };
      let finding: Pick<Finding, "kind" | "sure" | "text"> | null = null;
      const gate: Session = { mark: `crew/${id}`, root, folder: await folderOf(dir), ours: true, question: true };
      const ended = await this.turn(live, prompts.questionRule, {
        dir,
        gate,
        role: "crewmate",
        usage: { plan: await this.shortID(dir, kept.plan), crewmate: id },
        instructions: prompts.researcher,
        tools: tools((one) => (finding = one)),
        begins: next,
        whole: async (prompt) => [prompts.aboutQuestion(kept, kept.plan ? await this.worker.reader.plan(dir, kept.plan) : null, await this.findings(dir, id)), prompt].filter(Boolean).join("\n\n"),
        forget: () => (finding = null),
        signal,
      });
      let found = finding as Pick<Finding, "kind" | "sure" | "text"> | null;
      const refused = !found && !signal.aborted && !!ended.refused;
      const limit = refused ? await this.refused(dir, live, ended) : null;
      const failed = !found && !!ended.error && !signal.aborted && !limit && kept.stopped !== "cost";
      if (failed && !refused) found = { kind: "stuck", sure: "", text: `The session ended with an error: ${ended.error}` };
      if (!found && !signal.aborted && !refused && kept.sentBack) found = { kind: "stuck", sure: "", text: "The turn ended without a report." };
      // Also when it was stopped, so that no report is lost.
      if (found) kept.report = await this.report(file, found);
      await save();
      if (signal.aborted) return { to: "stopped" };
      if (limit) return limit;
      const goesOn = await this.settle(live, failed, async () => {
        if (found) [kept.last, kept.sentBack] = [kept.report!.at, false];
        await save();
      });
      if (goesOn === "stopped") return { to: "stopped" };
      if (goesOn) {
        kept.report = null;
        next = "";
      } else if (found) return { to: found.kind === "answer" ? "answered" : "waits" };
      else {
        kept.sentBack = true;
        next = prompts.sendBackQuestion;
      }
      await save();
    }
  }

  /** say says something to it, or asks it further after an answer, and returns the ID of the words. */
  async say(dir: string, id: string, text: string, by: Speaker): Promise<string> {
    const file = await this.file(dir, id);
    await this.known(file, id);
    return this.tell(dir, file, id, prompts.questionRule, text, by, (kept) => (kept?.closed ? `${id} is closed and its worktree is gone, so it takes no words; ask a new question` : ""));
  }

  /** stop has it stay stopped until words come. Who runs its session ends that then. */
  async stop(dir: string, id: string, by: Speaker): Promise<void> {
    const file = await this.file(dir, id);
    await this.known(file, id);
    await this.halt(file, id, by, () => this.state(dir, id));
  }

  /** allow lets it cost so many dollars more, or its limit once more. It is for the developer alone. */
  async allow(dir: string, id: string, more = 0): Promise<void> {
    await this.pay(dir, await this.file(dir, id), id, more);
  }

  async state(dir: string, id: string): Promise<QuestionState> {
    const file = await this.file(dir, id);
    return this.stateOf(file, await this.known(file, id));
  }

  private async stateOf(file: string, kept: Kept): Promise<QuestionState> {
    if (kept.closed) return "closed";
    if (kept.stopped === "cost") return "cost";
    if ((!kept.stopped && !kept.report) || (await this.fresh(file))) return "yes";
    if (kept.stopped) return kept.stopped === "spend" ? "spend" : "stopped";
    return kept.report!.kind === "answer" ? "answered" : kept.helped ? "helped" : "waits";
  }

  /** list is every one of the clone that is open, the oldest first. */
  async list(dir: string): Promise<Question[]> {
    return (await this.all(dir)).filter((one) => one.state !== "closed");
  }

  private async all(dir: string): Promise<Question[]> {
    const names = await readdir(join(await crewFolder(dir), "questions")).catch(() => []);
    const found = await Promise.all(names.map((name) => name.replace(/\.json$/, "")).filter(isID).map(async (id) => {
      const file = await this.file(dir, id);
      const kept = await this.keptOf(file);
      if (!kept) return [];
      const { goal, words, plan, at, why, stopped, report } = kept;
      return [{ id, goal, words, plan, at, why, stopped, report, state: await this.stateOf(file, kept) }];
    }));
    return found.flat().sort((a, b) => (a.at < b.at ? -1 : 1));
  }

  /** findings are all its reports, the oldest first, also of one that is closed. */
  async findings(dir: string, id: string): Promise<Finding[]> {
    const text = await readFile(reportsOf(await this.file(dir, id)), "utf8").catch(() => "");
    return text.split("\n").filter(Boolean).map((line) => JSON.parse(line) as Finding);
  }

  /** close removes its worktree with every change in it. Its reports, its log and what it cost stay. */
  async close(dir: string, id: string): Promise<void> {
    const file = await this.file(dir, id);
    await this.alone(file, async () => {
      const kept = await this.known(file, id);
      if (this.live.has(file) || (await this.stateOf(file, kept)) === "yes") throw new Error(`${id} works; stop it first`);
      if (!kept.closed) await writeKept(file, { ...kept, closed: new Date().toISOString() });
    });
    await removeLaboratory(dir, id);
  }

  /** closeOld closes those that answered and were not asked further for 7 days, and removes what an earlier close had to leave. */
  async closeOld(dir: string, now = Date.now()): Promise<void> {
    for (const { id, state, report } of await this.all(dir)) {
      const old = state === "answered" && now - Date.parse(report!.at) > closesAfter;
      if (old || (state === "closed" && (await hasLaboratory(dir, id)))) await this.close(dir, id).catch(() => {}); // the next time
    }
  }

  private async file(dir: string, id: string): Promise<string> {
    if (!isID(id)) throw new Error(`${JSON.stringify(id)} is not the ID of a Crewmate for a question, such as crew-7k2m`);
    return join(await crewFolder(dir), "questions", `${id}.json`);
  }

  private async known(file: string, id: string): Promise<Kept> {
    const kept = await this.keptOf(file);
    if (!kept) throw new Error(`this clone has no Crewmate ${id}`);
    return kept;
  }

  /** start is the commit that it begins at: that of the branch of the plan, else of the default branch. */
  private async start(dir: string, plan: string): Promise<string> {
    const { reader } = this.worker;
    const { remote } = await readConfig(await reader.top(dir));
    const clone = plan && (await reader.read(dir));
    return (clone && (await branchOf(dir, reader, clone, reader.resolve(clone, plan), remote))) || defaultStart(dir);
  }

  private async shortID(dir: string, plan: string): Promise<string> {
    if (!plan) return "";
    const clone = await this.worker.reader.read(dir);
    return this.worker.reader.shortID(clone, this.worker.reader.resolve(clone, plan));
  }

  /** report adds a report to those of the Crewmate. */
  private async report(file: string, found: Pick<Finding, "kind" | "sure" | "text">): Promise<Finding> {
    const finding = { id: ids(Date.now())(), at: new Date().toISOString(), ...found };
    await mkdir(join(file, ".."), { recursive: true });
    await appendFile(reportsOf(file), JSON.stringify(finding) + "\n");
    return finding;
  }
}

const reportsOf = (file: string) => file.replace(/\.json$/, ".reports.jsonl");

function tools(report: (finding: Pick<Finding, "kind" | "sure" | "text">) => void): Tool[] {
  const ended = "Reported. End your turn now.";
  return [
    define(
      "report_answer",
      "You found it out. The worktree goes away later, so what matters has to be in here.",
      {
        answer: z.string().min(1).describe("The answer first, in a few sentences"),
        sure: z.enum(["high", "medium", "low"]).describe("How sure you are"),
        evidence: z.string().min(1).describe("The paths, the commands with what they showed, and how to reproduce it"),
        not_checked: z.string().min(1).describe("What you did not look at, or none"),
      },
      async ({ answer, sure, evidence, not_checked: notChecked }) => {
        report({ kind: "answer", sure, text: `${answer.trim()}\n\n## Evidence\n${evidence.trim()}\n\n## Not checked\n${notChecked.trim()}` });
        return ended;
      },
    ),
    define("report_stuck", "You cannot find it out. Say what you tried and what is missing.", { text: z.string().min(1) }, async ({ text }) => {
      report({ kind: "stuck", sure: "", text });
      return ended;
    }),
  ];
}
