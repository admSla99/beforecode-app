// Writes Messages and the Gates of the app to the Plans ref. A write is one
// commit that only adds files. It is built on the state that its rule was
// checked on: when the plans moved meanwhile, both are done again.
import { setTimeout as sleep } from "node:timers/promises";
import type { GateResult, Message, Person } from "@shared/types";
import { Lock } from "../loop";
import { approve, noOpenQuestions, submit, writable } from "./actions";
import { readConfig } from "./config";
import { discussion, message } from "./discussion";
import { encodeEvent, encodeMessage, parseMessage, rfc3339, samePerson, trim, ulid, type NewMessage, type PlanMessage } from "./format";
import { author, commit } from "./git";
import { LeftToBfc, type Clone, type PlanReader, type ReadPlan } from "./reader";
import { ids } from "./ulid";

/** How often a write is tried when others keep writing. */
const tries = 20;

const formatVersion = 2;

/** A write to one plan: its files, by their path in the directory of the plan. */
interface Change<T> {
  plan: ReadPlan;
  files: Record<string, string>;
  /** What the caller gets once it is committed. */
  result: T;
}

/** refuse throws the reason why not, unless there is none. */
function refuse(reason: string): void {
  if (reason) throw new Error(reason);
}

/** forPeople refuses what only a person does in an app that an agent started (ADR 0011). */
function forPeople(): void {
  refuse(process.env.CLAUDECODE ? "this action is for a person, not an agent; ask the person to run it" : "");
}

/** checkFormat refuses to write a format that this app does not know (ADR 0002 section 2). */
function checkFormat(text: string): void {
  const version = Number(trim(text) || NaN);
  if (!Number.isInteger(version)) throw new Error(`the plans ref has an unreadable format-version ${JSON.stringify(trim(text))}; run bfc doctor`);
  if (version > formatVersion) throw new Error(`the plans ref has format-version ${version}, newer than this app writes (${formatVersion}); update the app`);
  if (version < formatVersion) throw new Error(`the plans ref has format-version ${version}, which this app (${formatVersion}) does not write; run bfc migrate to upgrade it`);
}

/** addressees checks whom a Question is for: email addresses, or ai. */
function addressees(to: string[]): string[] {
  return to.map((one) => {
    const address = one.trim();
    if (address.toLowerCase() === "ai") return "ai";
    if (!/^[^\s@<>()[\]\\,;:"]+@[^\s@<>()[\]\\,;:"]+$/.test(address)) throw new Error(`${JSON.stringify(one)} is neither an email address nor ai`);
    return address;
  });
}

/** checkRef checks the form of a ref; whether the part is there does not matter (ADR 0002 section 7). */
function checkRef(ref: string): void {
  if (["", "intent.md", "plan.md"].includes(ref) || /^plan\.md#(?:AC-[1-9][0-9]*|[\p{Ll}\p{Lo}\p{N}_-]+)$/u.test(ref)) return;
  if (ref.startsWith("checks/") && ulid(ref.slice(7)) === ref.slice(7)) return;
  throw new Error(`ref ${JSON.stringify(ref)} is not intent.md, plan.md, plan.md#<heading anchor> (such as plan.md#affected-areas), plan.md#AC-<n> or checks/<check ULID>`);
}

/** checkSkip says why the viewer cannot skip the Question: only a person whom the Grill asks can, while it is open (ADR 0019). */
function checkSkip(messages: PlanMessage[], id: string, author: Person, viewer: Person): string {
  const question = messages.find((m) => m.id === id);
  if (!question) return `no Message ${id} in this plan`;
  const asks = (person: Person) => question.to.some((to) => samePerson(to, person.email));
  if (!question.agent || !author.email || !asks(author)) return `${id} is not a Grill Question; only Grill Questions can be skipped, answer it with bfc reply`;
  if (!asks(viewer)) return `${id} is addressed to ${question.to.join(", ")}, not to ${viewer.email}; only they can skip it`;
  return discussion(messages).find((m) => m.id === id)?.answered ? `${id} is already answered or skipped` : "";
}

export class PlanWriter {
  private readonly writing = new Lock();

  constructor(
    private readonly reader: PlanReader,
    private readonly now: () => number = Date.now,
  ) {}

  /** comment writes a Message about ref, or with "" about the whole plan; with addressees it is a Question to them. */
  comment(dir: string, id: string, ref: string, body: string, to: string[] = []): Promise<Message> {
    return this.post(dir, to.length ? "ask" : "comment", (clone) => this.reader.resolve(clone, id), { to, ref, body });
  }

  /**
   * reply answers the Message with this ULID in its Thread; with addressees it
   * is a Question too. While the Tasks of the plan are worked on it is left to
   * bfc: an answer may start its runner again.
   */
  reply(dir: string, messageID: string, to: string[], body: string): Promise<Message> {
    const check = async (_clone: Clone, { status }: ReadPlan) => {
      if (status.state === "approved" || status.state === "in-progress") throw new LeftToBfc("an answer may start the runner");
    };
    return this.post(dir, "reply", (clone) => holding(clone, messageID), { to, replyTo: messageID.toUpperCase(), body }, check);
  }

  /** skip skips an open Question of the Grill. */
  skip(dir: string, messageID: string): Promise<Message> {
    const check = async (clone: Clone, plan: ReadPlan, viewer: Person) => {
      forPeople();
      refuse(checkSkip(await this.reader.messages(dir, clone, plan), messageID.toUpperCase(), plan.status.author, viewer));
    };
    return this.post(dir, "reply --skip", (clone) => holding(clone, messageID), { replyTo: messageID.toUpperCase(), skipped: true, body: "Skipped in the Grill." }, check);
  }

  private post(
    dir: string,
    command: string,
    find: (clone: Clone) => ReadPlan,
    { to = [], ...about }: Partial<NewMessage> & { body: string },
    check?: (clone: Clone, plan: ReadPlan, viewer: Person) => Promise<void>,
  ): Promise<Message> {
    return this.write(dir, command, async (clone, viewer) => {
      if (!trim(about.body)) throw new Error("the text is empty");
      checkRef(about.ref ?? "");
      const people = addressees(to);
      const plan = find(clone);
      await check?.(clone, plan, viewer);
      refuse(writable(this.named(clone, plan)));
      const id = ids(this.now())();
      const text = encodeMessage({ replyTo: "", ref: "", skipped: false, ...about, to: people, author: viewer, at: this.at() });
      return { plan, files: { [`messages/${id}.md`]: text }, result: message(parseMessage(id, text)) };
    });
  }

  /** submit sends the draft of the viewer to review. */
  submit(dir: string, id: string): Promise<GateResult> {
    return this.gate(dir, id, "submit", "");
  }

  /** approve approves plan.md as it is, with a note when it is not empty. Under Self-approval it submits the own draft too. */
  approve(dir: string, id: string, note: string): Promise<GateResult> {
    return this.gate(dir, id, "approve", note);
  }

  private async gate(dir: string, id: string, command: "submit" | "approve", note: string): Promise<GateResult> {
    const plan = await this.write(dir, command, async (clone, viewer) => {
      forPeople();
      const found = this.reader.resolve(clone, id);
      const status = this.named(clone, found);
      const { requiredApprovals: required } = await readConfig(await this.reader.root(dir, clone));
      if (command === "submit") refuse(submit(status, viewer, found.plan));
      else {
        refuse(approve(status, viewer, found.plan, required === 0));
        refuse(noOpenQuestions(status, discussion(await this.reader.messages(dir, clone, found))));
        refuse(found.planBlob ? "" : `${status.shortID} has no plan.md to approve; run bfc doctor`);
      }
      const next = ids(this.now(), found.events.at(-1)?.id);
      const files: Record<string, string> = {};
      const event = { plan: found.id, author: viewer, at: this.at(), planBlob: found.planBlob, message: "" };
      if (command === "approve" && trim(note)) {
        event.message = next();
        files[`messages/${event.message}.md`] = encodeMessage({ author: viewer, at: event.at, to: [], replyTo: "", ref: "", skipped: false, body: note });
      }
      if (status.state === "draft") files[`events/${next()}.yaml`] = encodeEvent({ ...event, type: "submitted", requiredApprovals: required, message: "" });
      if (command === "approve") files[`events/${next()}.yaml`] = encodeEvent({ ...event, type: "approved" });
      return { plan: found, files, result: found.id };
    });
    const clone = await this.reader.read(dir);
    const after = this.reader.resolve(clone, plan);
    const { state, approvers, requiredApprovals: needed } = after.status;
    return { short_id: this.reader.shortID(clone, after), state, approvals: approvers.length, required_approvals: needed, approvers };
  }

  /** named is the Status of the plan, under a Short ID also when it is invalid. */
  private named(clone: Clone, plan: ReadPlan) {
    return { ...plan.status, shortID: this.reader.shortID(clone, plan) };
  }

  private at(): string {
    return rfc3339(Math.floor(this.now() / 1000));
  }

  /** write commits what build makes of the plans as they are, one write at a time. */
  private write<T>(dir: string, command: string, build: (clone: Clone, viewer: Person) => Promise<Change<T>>): Promise<T> {
    return this.writing.run(async () => {
      for (let left = tries; left > 0; left--) {
        // A copy: a read that comes meanwhile brings the clone further.
        const clone = { ...(await this.reader.read(dir)) };
        checkFormat(clone.format);
        const { plan, files, result } = await build(clone, await author(dir));
        const inPlan = Object.fromEntries(Object.entries(files).map(([path, text]) => [`plans/${plan.id}/${path}`, text]));
        if (await commit(dir, clone.commit, `bfc ${command} ${this.reader.shortID(clone, plan)}`, inPlan)) return result;
        await sleep(Math.random() * 50);
      }
      throw new Error("others keep writing to the plans; nothing was written, try again");
    });
  }

  /** idle waits until no write runs. */
  idle(): Promise<void> {
    return this.writing.run(async () => {});
  }
}

/** holding is the plan that has the Message with this ULID. */
function holding(clone: Clone, messageID: string): ReadPlan {
  const id = ulid(messageID);
  if (!id) throw new Error(`${JSON.stringify(messageID)} is not the ULID of a Message`);
  const plan = [...clone.plans.values()].find((one) => one.messages.some((file) => file.id === id));
  if (!plan) throw new Error(`no Message ${id} in any plan; bfc show <id> lists the open Questions of a plan`);
  return plan;
}
