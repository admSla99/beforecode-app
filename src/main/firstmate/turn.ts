// A turn of the First mate: what it is told, its session, and what is kept of
// it in the clone. The log and the usage are the files of bfc, so that the
// conversation goes on where bfc left it and bfc usage counts every turn.
import { appendFile, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import * as decode from "@shared/decode";
import type { Decision } from "@shared/types";
import type { Bfc } from "../bfc";
import { readConfig } from "../plans/config";
import { rfc3339, samePerson } from "../plans/format";
import { author, git } from "../plans/git";
import type { PlanReader } from "../plans/reader";
import { ids } from "../plans/ulid";
import type { PlanWriter } from "../plans/writer";
import { news, newReports, takeSnapshot, type Snapshot } from "./news";
import { skillsOf } from "./prompt";
import { runSession, type Ended } from "./session";
import { toolsOf, type Turn } from "./tools";
import type { Words } from "./words";

/** What stands in the log in place of a message for a turn that none started. */
const wakeMessage = "Continue from the changes in my plans; answer only what needs my attention.";

/** What the log says of a turn that was stopped, as bfc wrote it. */
const interrupted = "context canceled";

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
  bfc: Bfc;
  reader: PlanReader;
  writer: PlanWriter;
  words: Words;
  /** Shows the developer a card on which they decide. */
  decide: (dir: string, decision: Omit<Decision, "id">) => void;
  /** Runs the session; a test gives its own. */
  run?: typeof runSession;
}

export class FirstmateTurns {
  constructor(private readonly options: FirstmateOptions) {}

  /** folder is where the clone keeps the First mate. */
  private async folder(dir: string): Promise<string> {
    const common = (await git(dir, ["rev-parse", "--path-format=absolute", "--git-common-dir"])).toString().trim();
    return join(common, "beforecode", "firstmate");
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
   * null when nothing started a turn. It fails like the turn does, and with a
   * NoPlansError in a folder without plans.
   */
  async run(dir: string, message: string | null, signal: AbortSignal): Promise<string | null> {
    const { bfc, reader, writer, words } = this.options;
    const clone = await reader.read(dir);
    const folder = await this.folder(dir);
    const [before, root, viewer, inbox, crew] = await Promise.all([
      this.kept(folder),
      reader.root(dir, clone),
      author(dir),
      bfc.run(dir, ["inbox", "--json"]).then((out) => JSON.parse(out) as Record<string, unknown>),
      bfc.json(dir, ["crew", "status", "--json"], decode.crew),
    ]);
    const snapshot = await takeSnapshot(reader, dir, viewer.email, inbox, crew);
    const reports = await newReports(crew, before.snapshot, before.left, (id) => bfc.json(dir, ["crew", "show", id, "--json"], decode.crewReports));
    const { text: changes, wake } = news(before.snapshot, snapshot, reports, before.asked);
    if (message === null && !wake) {
      // The first look is what later ones compare with. A change since a turn
      // stays news for the next one.
      if (!before.snapshot) await this.keep(folder, { ...before, snapshot });
      return null;
    }

    const did: Turn["did"] = { asked: [], approved: [], helped: [] };
    const tools = toolsOf({ dir, message, reader, writer, words, bfc, did, decide: (decision) => this.options.decide(dir, decision) });
    const [config, role] = await Promise.all([readConfig(root), this.role(dir)]);
    const skills = role.skills === "off" ? "" : await skillsOf(root, role.skills);
    const said = `## Developer's message\n\n${message ?? wakeMessage}${skills}`;
    const fresh = async () => `${await this.about(dir, viewer, inbox)}\n\n## New from the crewmates\n\n${reports.length ? changes.split("\n- ").filter((line) => /^(- )?Crewmate /.test(line)).join("\n- ") : "Nothing."}\n\n${said}`;
    const start = async (session: string) =>
      (this.options.run ?? runSession)({
        dir: root,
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
    const after: Kept = {
      session: failed ? before.session : ended.session,
      // What a failed turn was told is news for the next one.
      snapshot: failed ? before.snapshot : await this.withOwn(snapshot, did.approved, dir),
      asked: [...before.asked, ...did.asked].slice(-50),
      left: [...before.left, ...(failed ? [] : reports.filter((r) => r.waits && !did.helped.includes(r.crewmate)).map((r) => r.id))].slice(-50),
    };
    await this.keep(folder, after);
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
  private async about(dir: string, viewer: { name: string; email: string }, inbox: Record<string, unknown>): Promise<string> {
    const plans = (await this.options.reader.list(dir)).filter((plan) => samePerson(plan.author.email, viewer.email));
    const lines = plans.slice(0, 12).map((plan) => `- ${plan.short_id} ${plan.title} (${plan.state})`);
    if (plans.length > lines.length) lines.push(`- … and ${plans.length - lines.length} more: list_plans`);
    const waiting = JSON.stringify(inbox);
    return `## Your developer\n\n${viewer.name} <${viewer.email}>\n\n## Their plans that are not done or closed\n\n${lines.join("\n") || "None. A new idea starts with write_intent."}\n\n## What waits on them\n\n${waiting.length < 6000 ? waiting : "Read it with read_inbox."}`;
  }

  /** role reads the developer's settings of the First mate. Its tools never include one that runs commands (session.ts). */
  private async role(dir: string): Promise<{ effort: string; tools: string[]; skills: string[] | "off" | null }> {
    const { roles } = JSON.parse(await this.options.bfc.run(dir, ["config", "--json"])) as { roles: { role: string; settings: Record<string, { value: unknown }> }[] };
    const settings = roles.find((one) => one.role === "firstmate")?.settings ?? {};
    const skills = settings.skills?.value;
    return {
      effort: String(settings.effort?.value ?? "medium"),
      tools: [...((settings.tools?.value as string[] | undefined) ?? []), ...(skills === "all" ? ["Skill"] : [])],
      // All of the repository, those named, or none: with "all" Claude Code has them itself.
      skills: Array.isArray(skills) ? (skills as string[]) : skills === "off" || skills === "all" ? "off" : null,
    };
  }

  /** record adds the turn to the conversation and to the usage of the clone. */
  private async record(folder: string, began: number, message: string | null, ended: Ended): Promise<void> {
    await mkdir(folder, { recursive: true });
    const at = new Date(began).toISOString();
    const turn = { at, message: message ?? wakeMessage, reply: ended.reply, events: ended.steps, ...((ended.stopped || ended.error) && { error: ended.stopped ? interrupted : ended.error }) };
    await appendFile(join(folder, "log.jsonl"), JSON.stringify(turn) + "\n");
    const usage = { id: ids(Date.now())(), at: rfc3339(Math.floor(began / 1000)), role: "firstmate", duration_ms: ended.usage?.duration_ms ?? Date.now() - began, reported: !!ended.usage, models: ended.usage?.models };
    await appendFile(join(folder, "..", "usage.jsonl"), JSON.stringify(usage) + "\n");
  }
}
