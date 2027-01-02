// A turn of the First mate: what it is told, its session, and what is kept of
// it in the clone.
import { appendFile, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Decision, FirstmateTurn } from "@shared/types";
import { folderOf, readRole, recordUsage } from "../agent/role";
import { runSession, type Ended } from "../agent/session";
import type { CrewSide } from "../crewside";
import type { Overview } from "../overview";
import { readConfig } from "../plans/config";
import { samePerson } from "../plans/format";
import { author } from "../plans/git";
import { NoPlansError, type PlanReader } from "../plans/reader";
import type { PlanWriter } from "../plans/writer";
import { news, newReports, takeSnapshot, type Snapshot } from "./news";
import { instructions } from "./prompt";
import { toolsOf, type Turn } from "./tools";
import type { Words } from "./words";

/** What stands in the log in place of a message for a turn that none started. */
const wakeMessage = "Continue from the changes in my plans; answer only what needs my attention.";

/** What the log says of a turn that was stopped, for the window. */
const interrupted = "context canceled";

/** conversation is the kept turns of the First mate of the clone, the oldest first. A turn that was cut off in the middle of the line is left out. */
export async function conversation(dir: string): Promise<FirstmateTurn[]> {
  const text = await readFile(join(await folderOf(dir), "firstmate", "log.jsonl"), "utf8").catch((e: NodeJS.ErrnoException) => {
    if (e.code !== "ENOENT") throw e;
    return "";
  });
  return text.split("\n").flatMap((line) => {
    try {
      if (!line.trim()) return [];
      const { at, message, reply, events, error } = JSON.parse(line) as Partial<FirstmateTurn>;
      return { at: at ?? "", message: message ?? "", reply: reply ?? "", error: error ?? "", events: (events ?? []).map((one) => ({ kind: one.kind, text: one.text ?? "", tool: one.tool ?? "", input: one.input ?? {} })) };
    } catch {
      return [];
    }
  });
}

/** Kept is what the app knows of the First mate of a clone between its turns. */
interface Kept {
  session: string;
  snapshot: Snapshot | null;
  /** The newest Questions that it asked. */
  asked: string[];
  /** The reports of stuck crewmates that it did not help: they wait for the developer. */
  left: string[];
}

const nothing: Kept = { session: "", snapshot: null, asked: [], left: [] };

export interface FirstmateOptions {
  reader: PlanReader;
  writer: PlanWriter;
  words: Words;
  overview: Pick<Overview, "inbox">;
  crew: CrewSide;
  /** Runs the next turn of the Grill of a plan. */
  grill: (dir: string, id: string, signal: AbortSignal) => Promise<unknown>;
  /** Shows the developer a card on which they decide. */
  decide: (dir: string, decision: Omit<Decision, "id">) => void;
  /** Runs the session; a test gives its own. */
  run?: typeof runSession;
}

export class FirstmateTurns {
  constructor(private readonly options: FirstmateOptions) {}

  /** folder is where the clone keeps the First mate. */
  private async folder(dir: string): Promise<string> {
    return join(await folderOf(dir), "firstmate");
  }

  private async kept(folder: string): Promise<Kept> {
    try {
      return { ...nothing, ...(JSON.parse(await readFile(join(folder, "app.json"), "utf8")) as Partial<Kept>) };
    } catch {
      return nothing; // a new clone, or a file that is broken: nothing in it is lost for good
    }
  }

  private async keep(folder: string, kept: Kept): Promise<void> {
    await mkdir(folder, { recursive: true });
    const next = join(folder, `app-${process.pid}.json`);
    await writeFile(next, JSON.stringify(kept));
    await rename(next, join(folder, "app.json"));
  }

  /** left are the reports of stuck crewmates that wait for the developer. */
  async left(dir: string): Promise<string[]> {
    return (await this.kept(await this.folder(dir))).left;
  }

  /**
   * run answers the message, or with null what is new. It returns the reply, or
   * null when nothing started a turn. It fails like the turn does, and a
   * message with a NoPlansError in a folder without plans, where nothing is new.
   */
  async run(dir: string, message: string | null, signal: AbortSignal): Promise<string | null> {
    const { reader, writer, words, overview, crew: side } = this.options;
    const clone = await reader.read(dir).catch((e: unknown) => {
      if (message === null && e instanceof NoPlansError) return null;
      throw e;
    });
    if (!clone) return null;
    const folder = await this.folder(dir);
    const [before, root, viewer, inbox, crew] = await Promise.all([
      this.kept(folder),
      reader.root(dir, clone),
      author(dir),
      overview.inbox(dir),
      side.status(dir),
    ]);
    const snapshot = await takeSnapshot(reader, dir, viewer.email, inbox, crew);
    const reports = await newReports(crew, before.snapshot, before.left, (id) => side.reports(dir, id));
    const { text: changes, wake } = news(before.snapshot, snapshot, reports, before.asked);
    if (message === null && !wake) {
      // The first look is what later ones compare with. A change since a turn
      // stays news for the next one.
      if (!before.snapshot) await this.keep(folder, { ...before, snapshot });
      return null;
    }

    const did: Turn["did"] = { asked: [], approved: [], helped: [] };
    const tools = toolsOf({ dir, message, reader, writer, words, overview, crew: side, did, grill: (id) => this.options.grill(dir, id, signal), decide: (decision) => this.options.decide(dir, decision) });
    const [config, role] = await Promise.all([readConfig(root), readRole(dir, root, "firstmate")]);
    const said = `## Developer's message\n\n${message ?? wakeMessage}${role.skills}`;
    const fresh = async () => `${await this.about(dir, viewer, inbox)}\n\n## New from the crewmates\n\n${reports.length || /^- The runner finished /m.test(changes) ? changes.split("\n- ").filter((line) => /^(- )?(Crewmate |The runner finished )/.test(line)).join("\n- ") : "Nothing."}\n\n${said}`;
    const start = async (session: string) =>
      (this.options.run ?? runSession)({
        dir: root,
        mark: "firstmate",
        instructions,
        claude: config.claude,
        model: config.model,
        // Nobody waits for a turn that no message started.
        effort: message === null ? "low" : role.effort,
        extra: role.tools,
        tools,
        prompt: session ? `## What changed since your last turn\n\n${changes}\n\n${said}` : await fresh(),
        session,
        signal,
      });

    const began = Date.now();
    let ended = await start(before.session);
    // A session that is gone is no loss: the plans have everything. After any
    // other failure, such as at the limit of the subscription, it goes on.
    if (before.session && !ended.steps.length && !ended.stopped && /no conversation found/i.test(ended.error)) ended = await start("");
    await this.record(folder, began, message, ended);

    const failed = ended.stopped || !!ended.error;
    const unhelped = failed ? [] : reports.filter((r) => r.waits && !did.helped.includes(r.crewmate));
    const after: Kept = {
      session: failed ? before.session : ended.session,
      // What a failed turn was told is news for the next one.
      snapshot: failed ? before.snapshot : await this.withOwn(snapshot, did.approved, dir),
      asked: [...before.asked, ...did.asked].slice(-50),
      left: [...before.left, ...unhelped.map((r) => r.id)].slice(-50),
    };
    await this.keep(folder, after);
    for (const { crewmate } of unhelped) await side.leave(dir, crewmate).catch((e) => console.error(`could not leave ${crewmate} to the developer:`, e));
    if (ended.stopped) throw new Error("stopped");
    if (ended.error) throw new Error(ended.error);
    return ended.reply;
  }

  /** withOwn adds the Approvals that the turn carried out itself: it needs no wake to learn of them. */
  private async withOwn(snapshot: Snapshot, approved: string[], dir: string): Promise<Snapshot> {
    const { plans } = await this.options.reader.read(dir);
    for (const id of approved) {
      const [seen, now] = [snapshot.plans[id], plans.get(id)];
      if (seen && now) seen.approvals = now.events.filter((e) => e.type === "approved").map((e) => e.id);
    }
    return snapshot;
  }

  /** about is what a new session is told of the developer and their plans. */
  private async about(dir: string, viewer: { name: string; email: string }, inbox: object): Promise<string> {
    const plans = (await this.options.reader.list(dir)).filter((plan) => samePerson(plan.author.email, viewer.email));
    const lines = plans.slice(0, 12).map((plan) => `- ${plan.short_id} ${plan.title} (${plan.state})`);
    if (plans.length > lines.length) lines.push(`- … and ${plans.length - lines.length} more: list_plans`);
    const waiting = JSON.stringify(inbox);
    return `## Your developer\n\n${viewer.name} <${viewer.email}>\n\n## Their plans that are not done or closed\n\n${lines.join("\n") || "None. A new idea starts with write_intent."}\n\n## What waits on them\n\n${waiting.length < 6000 ? waiting : "Read it with read_inbox."}`;
  }

  /** record adds the turn to the conversation and to the usage of the clone. */
  private async record(folder: string, began: number, message: string | null, ended: Ended): Promise<void> {
    await mkdir(folder, { recursive: true });
    const at = new Date(began).toISOString();
    const turn = { at, message: message ?? wakeMessage, reply: ended.reply, events: ended.steps, ...((ended.stopped || ended.error) && { error: ended.stopped ? interrupted : ended.error }) };
    await appendFile(join(folder, "log.jsonl"), JSON.stringify(turn) + "\n");
    await recordUsage(join(folder, ".."), "firstmate", "", began, ended);
  }
}
