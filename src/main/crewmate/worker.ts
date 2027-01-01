// What every Crewmate has in common, that of a Task and that of a question: one
// kept session in a worktree, words that reach it, stop, and what it may cost
// (ADR 0111 and 0112).
import { randomUUID } from "node:crypto";
import { appendFile, mkdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import { z } from "zod";
import { folderOf, readLimits, readRole, recordUsage } from "../agent/role";
import { runSession, type Ended, type Step } from "../agent/session";
import { define, type Tool } from "../agent/tools";
import { judge, type Session } from "../gate/gate";
import { placeIn } from "../gate/paths";
import { readKept, writeKept } from "../kept";
import { Lock } from "../loop";
import { readConfig } from "../plans/config";
import type { PlanReader } from "../plans/reader";
import { record, run } from "../tasks/evidence";
import * as prompts from "./prompts";

/** Who says something to a Crewmate, or stops it. */
export type Speaker = "developer" | "firstmate";

/** What the clone keeps of a Crewmate until its work is over. */
export interface KeptWorker {
  model: string;
  session: string;
  /** It got its one more turn for something that was missing. */
  sentBack: boolean;
  /** Why it waits, null when it does not. */
  report: object | null;
  /**
   * Who stopped it, "" when nobody did: a person, its cost limit, or credits that
   * are used up (spend). Words start it again, and after its cost limit allow does.
   */
  stopped: Speaker | "cost" | "spend" | "";
  /** Why, when no person stopped it. */
  why: string;
  /** The First mate helped it since it began, or since the developer said something. */
  helped: boolean;
}

/** begin is what is kept of one that has not done anything yet. */
export const begin = (model: string): KeptWorker => ({ model, session: "", sentBack: false, report: null, stopped: "", why: "", helped: false });

/** Said are words that no session read yet. */
export interface Said {
  id: string;
  by: Speaker;
  text: string;
  /** A session with them failed: they wait for one that something else starts. */
  tried?: boolean;
}

/** Cost is what a Crewmate cost over all its sessions, in dollars, and what the developer allowed on top of the limit. */
interface Cost {
  spent: number;
  allowed: number;
}

/** Live is a Crewmate at work. */
export interface Live<K extends KeptWorker> {
  kept: K;
  file: string;
  save: () => Promise<void>;
  /** Says words to the session that runs, null between two. It returns false when that takes none. */
  say: ((words: { id: string; text: string }) => boolean) | null;
  /** The words that the running session got. */
  given: Set<string>;
  /** Its work is being merged, so it takes no words. */
  merging: boolean;
  /** Hears when Claude Code answered: the limit of the subscription does not refuse it. */
  answers?: () => void;
}

/** Turn is one turn of a session. */
export interface Turn {
  dir: string;
  /** The gate judges by it, and its worktree is where the session works. */
  gate: Session;
  /** The role in the settings and in the usage log. */
  role: "task" | "crewmate" | "review" | "review-fix" | "pull-request" | "plan-check";
  /** What the line of the usage log names. */
  usage: { plan: string; task?: string; crewmate?: string };
  /** The session only reads: it gets no shell and writes no file. */
  reads?: boolean;
  /** The worktree may have the work of a stranger: its settings and skills do not count. */
  foreign?: boolean;
  instructions: string;
  tools: Tool[];
  /** What the turn begins with, before the words that wait. */
  begins: string;
  /** Makes the prompt of a new session from what the turn begins with. */
  whole: (begins: string) => Promise<string>;
  /** Forgets what was reported: words came after it. */
  forget: () => void;
  signal: AbortSignal;
}

/** The limit of the subscription is used up until resets, in ms, 0 when that is not known. */
export type AtLimit = { to: "limit"; resets: number; message: string };

export interface WorkerOptions {
  reader: PlanReader;
  /** Runs the session; a test gives its own. */
  run?: typeof runSession;
}

/** beside is the file next to that of a Crewmate, such as T-1.words.json. */
const beside = (file: string, what: string) => file.replace(/\.json$/, `.${what}`);
/** wordsOf has the words that no session read yet. */
export const wordsOf = (file: string) => beside(file, "words.json");
/** costOf has what the Crewmate cost. It outlives its work. */
export const costOf = (file: string) => beside(file, "cost.json");

const dollars = (amount: number) => `$${amount.toFixed(amount > 0 && amount < 0.01 ? 4 : 2)}`;
/** exact takes away what adding floating-point numbers leaves. */
const exact = (amount: number) => Math.round(amount * 1e6) / 1e6;

export abstract class Worker<K extends KeptWorker> {
  /** The Crewmates at work, by their file. */
  protected readonly live = new Map<string, Live<K>>();
  /** One at a time for each file: words that come, and the steps after which they come too late. */
  private readonly locks = new Map<string, Lock>();

  constructor(protected readonly worker: WorkerOptions) {}

  /** stuck says that it waits for help. */
  protected stuck = (kept: K) => !!kept.report;

  /** during runs work with the Crewmate of the file at work. */
  protected async during<T>(file: string, kept: K, answers: (() => void) | undefined, work: (live: Live<K>) => Promise<T>): Promise<T> {
    const saving = new Lock();
    const live: Live<K> = { kept, file, save: () => saving.run(() => writeKept(file, kept)), say: null, given: new Set(), merging: false, answers };
    this.live.set(file, live);
    try {
      return await work(live);
    } finally {
      this.live.delete(file);
    }
  }

  protected async keptOf(file: string): Promise<K | null> {
    return this.live.get(file)?.kept ?? readKept<K>(file);
  }

  protected async keep(file: string, kept: K): Promise<void> {
    await (this.live.get(file)?.save() ?? writeKept(file, kept));
  }

  /**
   * tell says something to a Crewmate. One that works reads it when the command
   * it runs ends; else the words wait for its next session, also over a restart.
   * The First mate helps one that waits only once. rule says what the words
   * never change. refusal is why it takes none, "" when it may.
   */
  protected async tell(dir: string, file: string, name: string, rule: string, text: string, by: Speaker, refusal: (kept: K | null) => string): Promise<string> {
    if (!text.trim()) throw new Error("the text is empty");
    const { left } = await this.budget(dir, file);
    return this.alone(file, async () => {
      const live = this.live.get(file);
      const kept = await this.keptOf(file);
      const why = refusal(kept);
      if (why) throw new Error(why);
      if (kept && this.stuck(kept) && by === "firstmate" && kept.helped) throw new Error(`${name} was helped once already and is stuck again; it waits for the developer`);
      if (left === 0) throw new Error(`${name}: ${await this.costs(dir, file)}. It takes no words before`);
      const words = { id: randomUUID(), by, text };
      await writeKept(wordsOf(file), [...(await this.unread(file)), words]);
      if (kept) {
        if (by === "developer") kept.helped = false;
        else if (this.stuck(kept)) kept.helped = true;
        [kept.stopped, kept.why] = ["", ""];
        await this.keep(file, kept);
      }
      if (live?.say?.({ id: words.id, text: prompts.said(rule, by, text) })) live.given.add(words.id);
      return words.id;
    });
  }

  /** halt has the Crewmate stay stopped with all it has, until words come. goes says whether it has a turn to stop. */
  protected async halt(file: string, name: string, by: Speaker, goes: () => Promise<string>): Promise<void> {
    await this.alone(file, async () => {
      const live = this.live.get(file);
      if (live?.merging) throw new Error(`the stop came too late: ${name} has finished and its work is being merged`);
      const state = live ? "yes" : await goes();
      if (state !== "yes") throw new Error(`${name} has no turn to stop${state === "stopped" ? ": it is stopped already" : ""}`);
      const kept = (await this.keptOf(file))!;
      kept.stopped = by;
      await this.keep(file, kept);
    });
  }

  /** pay lets the Crewmate cost so many dollars more, or its limit once more with 0, counted from what it cost. */
  protected async pay(dir: string, file: string, name: string, more: number): Promise<void> {
    const { max, spent } = await this.budget(dir, file);
    if (!max) throw new Error(`the Crewmates of this clone have no cost limit, so ${name} needs none allowed`);
    await this.alone(file, async () => {
      await writeKept(costOf(file), { spent, allowed: exact(spent + (more || max) - max) });
      const kept = await this.keptOf(file);
      if (kept?.stopped !== "cost") return;
      [kept.stopped, kept.why] = ["", ""];
      await this.keep(file, kept);
    });
  }

  /** budget is what the Crewmate cost and may cost. max is 0 and left null without a limit. It fails when the settings cannot be read: then none starts. */
  private async budget(dir: string, file: string): Promise<Cost & { max: number; left: number | null }> {
    const { maxCost: max } = await readLimits(dir);
    const { spent, allowed } = (await readKept<Cost>(costOf(file))) ?? { spent: 0, allowed: 0 };
    return { spent, allowed, max, left: max ? Math.max(0, exact(max + allowed - spent)) : null };
  }

  /** costs is the sentence of a Crewmate that used its cost limit up. */
  private async costs(dir: string, file: string): Promise<string> {
    const { spent, allowed, max } = await this.budget(dir, file);
    return `it reached its cost limit (${dollars(spent)} of ${dollars(max + allowed)}), and only the developer allows more`;
  }

  /** fresh says whether words wait that start a session. */
  protected async fresh(file: string): Promise<boolean> {
    return (await this.unread(file)).some((words) => !words.tried);
  }

  protected async unread(file: string): Promise<Said[]> {
    return (await readKept<Said[]>(wordsOf(file))) ?? [];
  }

  protected alone<T>(file: string, work: () => Promise<T>): Promise<T> {
    const lock = this.locks.get(file) ?? new Lock();
    this.locks.set(file, lock);
    return lock.run(work);
  }

  /**
   * refused notes a limit that ended the turn. It returns that of the
   * subscription, and marks the Crewmate as stopped by one that needs a person.
   */
  protected async refused(dir: string, { file, kept }: Live<K>, { refused, error }: Ended): Promise<AtLimit | null> {
    if (refused?.by === "usage") return { to: "limit", resets: refused.resets, message: error };
    if (refused) [kept.stopped, kept.why] = [refused.by, refused.by === "cost" ? await this.costs(dir, file) : error];
    return null;
  }

  /**
   * settle looks once more before the end of a turn counts: "stopped", "words"
   * when some came that no session read, else "". failed says that a session with
   * the words ended with an error, and would again.
   */
  protected settle({ file, kept }: Live<K>, failed: boolean, before: (words: boolean) => Promise<void> | void): Promise<"" | "stopped" | "words"> {
    return this.alone(file, async () => {
      const unread = await this.unread(file);
      if (failed && unread.length) await writeKept(wordsOf(file), unread.map((words) => ({ ...words, tried: true })));
      if (kept.stopped) return "stopped";
      const words = !failed && unread.length > 0;
      await before(words);
      return words ? "words" : "";
    });
  }

  /** note adds a line of the app to the log of the Crewmate. */
  protected async note(file: string, line: object): Promise<void> {
    const log = beside(file, "log");
    await mkdir(dirname(log), { recursive: true });
    await appendFile(log, JSON.stringify({ at: new Date().toISOString(), ...line }) + "\n").catch(() => {});
  }

  /** turn runs one turn of the kept session, or of a new one when there is none any more. */
  protected async turn(live: Live<K>, rule: string, { dir, gate, role, usage, reads = false, foreign = false, instructions, tools, begins, whole, forget, signal }: Turn): Promise<Ended> {
    const { reader } = this.worker;
    const { kept, file, save } = live;
    const folder = await folderOf(dir);
    const [config, settings] = [await readConfig(await reader.top(dir)), await readRole(dir, gate.root, role)];
    const log = beside(file, "log");
    await this.note(file, { kind: "note", text: `${kept.session ? "Goes on" : "Works"}${kept.model ? ` with ${kept.model}` : ""}.`, model: kept.model });
    let writing: Promise<unknown> = Promise.resolve();
    const write = (step: object) => (writing = writing.then(() => appendFile(log, JSON.stringify({ at: new Date().toISOString(), ...step }) + "\n")).catch(() => {}));
    /** What waits begins the turn. It counts as read once the session does something. */
    let first = await this.unread(file);
    const prompt = [begins, ...first.map((words) => prompts.said(rule, words.by, words.text))].filter(Boolean).join("\n\n");
    const read = (all: Said[]) => {
      for (const { id, by, text } of all) write({ kind: "words", id, by, text });
      const known = new Set(all.map((words) => words.id));
      writing = writing.then(() => this.alone(file, async () => writeKept(wordsOf(file), (await this.unread(file)).filter((words) => !known.has(words.id))))).catch(() => {});
    };
    const begun = () => {
      if (first.length) read(first);
      first = [];
    };
    const onStep = (step: Step) => {
      live.answers?.();
      live.answers = undefined;
      begun();
      write(step);
    };
    live.given = new Set(first.map((words) => words.id));
    /** onOpen lets words in, and gives those that came since the prompt was made. */
    const onOpen = (say: (words: { id: string; text: string }) => boolean) =>
      void this.alone(file, async () => {
        live.say = say;
        for (const { id, by, text } of await this.unread(file)) if (!live.given.has(id) && say({ id, text: prompts.said(rule, by, text) })) live.given.add(id);
      }).catch(() => {});
    const onRead = (id: string) => {
      begun();
      // What it reported before these words does not count.
      forget();
      writing = writing.then(async () => read((await this.unread(file)).filter((words) => words.id === id)));
    };

    const once = async (session: string, text: string): Promise<Ended> => {
      const began = Date.now();
      // The limit is one for each Crewmate, which the sessions after the last Task are not.
      const { left } = role === "task" || role === "crewmate" ? await this.budget(dir, file) : { left: null };
      if (left === 0) return { reply: "", error: "the cost limit is used up", stopped: false, session, steps: [], usage: null, refused: { by: "cost" } };
      const ended = await (this.worker.run ?? runSession)({
        dir: gate.root,
        mark: gate.mark,
        instructions,
        claude: config.claude,
        model: kept.model,
        effort: settings.effort,
        extra: settings.tools,
        tools,
        prompt: text + (left === null ? "" : `\n\n${prompts.costs}`) + (foreign ? "" : settings.skills),
        ...(foreign && { foreign }),
        ...(left !== null && { maxCost: left }),
        session,
        signal,
        ...(!reads && { judge: (tool: string, input: Record<string, unknown>, cwd: string) => mayUse(gate, tool, input, cwd) }),
        onStep,
        onOpen,
        onRead,
        onSession: (named) => {
          if (named === kept.session) return;
          // At once: the computer may stop before the turn ends.
          kept.session = named;
          void save().catch(() => {});
        },
      });
      live.say = null;
      if (!ended.error && !ended.stopped) begun();
      // Reading adds to what is written.
      for (let last; last !== writing; ) await (last = writing);
      const cost = ended.usage?.models.reduce((all, one) => all + one.cost_usd, 0) ?? 0;
      if (cost) await this.alone(file, async () => {
        const known = (await readKept<Cost>(costOf(file))) ?? { spent: 0, allowed: 0 };
        await writeKept(costOf(file), { ...known, spent: exact(known.spent + cost) });
      });
      if (ended.error && !ended.stopped && !ended.refused) await this.note(file, { kind: "error", text: ended.error });
      await recordUsage(folder, role, usage.plan, began, ended, usage);
      if (ended.session && ended.session !== kept.session) {
        kept.session = ended.session;
        await save();
      }
      return ended;
    };
    const ended = await once(kept.session, kept.session ? prompt : await whole(prompt));
    if (!kept.session || ended.stopped || !/no conversation found/i.test(ended.error)) return ended;
    kept.session = "";
    return once("", await whole(prompt));
  }
}

/** mayUse says why the session may not use a tool that runs commands or writes files, "" when it may. */
export async function mayUse(gate: Session, tool: string, input: Record<string, unknown>, cwd: string): Promise<string> {
  if (tool === "Bash") {
    const { allow, reason } = await judge(gate, String(input.command ?? ""), cwd);
    return allow ? "" : `${reason}. Do not reach the same effect another way, with another command, option or path. If you cannot go on without it, call report_stuck and name this command and the reason.`;
  }
  const path = String(input.file_path ?? "");
  const place = path && placeIn(gate.root, cwd, path);
  if (!place) return `${path || "the file"} is outside the worktree ${gate.root} that you work in`;
  return /(^|\/)\.git(\/|$)/i.test(place) ? `${path} belongs to git` : "";
}

/** How long one check may take, in ms. */
const checkTime = 30 * 60_000;

/** checkTool runs a check in the worktree of the gate and keeps its reading in evidence, as one that came after the ULID since. */
export const checkTool = (gate: Session, evidence: string, since: string, signal: AbortSignal): Tool =>
  define(
    "run_check",
    "Run a check of your work, such as its tests, and record what came out as Evidence. The command runs in your worktree, in bash. Its exit status decides: passed or failed.",
    { command: z.string(), rejects: z.boolean().default(false).describe("The check runs against code that a new test should reject: it passes when the command fails") },
    async ({ command, rejects }) => {
      const refusal = await mayUse(gate, "Bash", { command }, gate.root);
      if (refusal) throw new Error(refusal);
      const reading = await run({ dir: gate.root, command, rejects, signal, timeout: checkTime });
      await record(evidence, since, reading);
      return `${reading.result}${rejects ? " (rejects)" : ""}\n\n${reading.output}`;
    },
  );

/** crewFolder is where the clone keeps its Crewmates. */
export const crewFolder = async (dir: string) => join(await folderOf(dir), "crew");
