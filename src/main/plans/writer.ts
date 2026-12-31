// Writes new plans, Messages, the Gates and the documents to the Plans ref. A
// write is one commit. Events and Messages are new files; only plan.md and
// intent.md take the place of an older one. It is built on the state that its rule was
// checked on: when the plans moved meanwhile, both are done again.
import { setTimeout as sleep } from "node:timers/promises";
import type { GateResult, Message, Person } from "@shared/types";
import { Lock } from "../loop";
import { acknowledge, approve, claim, close, done, edit, handoff, noOpenQuestions, requestChanges, submit, withdraw, writable } from "./actions";
import { countingChecks, encodeCheck, type NewPlanCheck } from "./check";
import { readConfig } from "./config";
import { discussion, message } from "./discussion";
import { scan } from "./document";
import { encodeEvent, encodeHandoff, encodeMessage, parseIntent, parseMessage, rfc3339, samePerson, trim, ulid, type Evidence, type NewMessage, type PlanMessage } from "./format";
import { author, commit } from "./git";
import { computedShortID, type Clone, type PlanReader, type ReadPlan } from "./reader";
import { encodeReview, type NewReview } from "./review";
import { ids } from "./ulid";

/** How often a write is tried when others keep writing. */
const tries = 20;

const formatVersion = 2;

/** A write to one plan: its files, by their path in the directory of the plan. */
interface Change<T> {
  plan: ReadPlan | { id: string; shortID: string };
  files: Record<string, string>;
  /** What the caller gets once it is committed. */
  result: T;
}

/** A Gate that the app writes. */
export type Gate = "submit" | "approve" | "withdraw" | "request-changes";

/** An agent that writes for the person: its harness, and for a Gate the words with which they asked. */
export interface Agent {
  name: string;
  words?: string;
}

/** A Question or a comment. */
export interface Post {
  ref?: string;
  body: string;
  to?: string[];
  options?: string[];
  recommended?: string;
  /** Asks although an agent already asks the same person about the same part. */
  beside?: boolean;
}

/** Handover is what somebody who stops working on a Task leaves. */
export interface Handover {
  /** What is done and what comes next. */
  note: string;
  /** The Task is completed; else it is Paused and free again. */
  done: boolean;
  /** Reads what is recorded about the Task since this Claim. */
  evidence?: (claim: string) => Promise<Evidence>;
  /** The harness that worked, "" for a person, and its model. */
  agent?: string;
  model?: string;
  /** What the plan author has to decide first. The Task is Blocked until they answer (ADR 0047). */
  question?: Pick<Post, "body" | "options" | "recommended">;
}

/** checkOptions says why these are no answers to offer: 2 to 5 lines, each once, and one of them recommended or none (ADR 0017). */
export function checkOptions(options: string[], recommended: string): void {
  if (!options.length) return refuse(recommended && "a recommended answer needs options, and is one of them, word for word");
  if (options.length < 2 || options.length > 5) refuse(`a Question has 2 to 5 options, not ${options.length}`);
  if (options.some((option) => !trim(option) || /[\r\n]/.test(option))) refuse("each option is one line of text");
  if (new Set(options).size < options.length) refuse("an option is given twice");
  if (recommended && !options.includes(recommended)) refuse(`the recommended answer ${JSON.stringify(recommended)} is not one of the options; give it word for word`);
}

/** askedAlready lists the open Questions in which an agent asks one of these people about the same part of the plan (ADR 0056). */
function askedAlready(messages: PlanMessage[], to: string[], ref: string): PlanMessage[] {
  const within = (part: string, whole: string) => !whole || (whole === "plan.md" && part.startsWith("plan.md#"));
  const open = new Set(discussion(messages).filter((m) => m.answered === false).map((m) => m.id));
  return messages.filter((q) => open.has(q.id) && q.agent && (q.ref === ref || within(q.ref, ref) || within(ref, q.ref)) && q.to.some((one) => one !== "ai" && to.some((other) => samePerson(one, other))));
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
export function checkFormat(text: string): void {
  const version = Number(trim(text) || NaN);
  if (!Number.isInteger(version)) throw new Error(`the plans ref has an unreadable format-version ${JSON.stringify(trim(text))}`);
  if (version > formatVersion) throw new Error(`the plans ref has format-version ${version}, newer than this app writes (${formatVersion}); update the app`);
  if (version < formatVersion) throw new Error(`the plans ref has format-version ${version}, which is too old for this app; bfc migrate of the release 0.12.0 of admSla99/BeforeCode brings it to ${formatVersion}`);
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
  if (!question.agent || !author.email || !asks(author)) return `${id} is not a Grill Question; only Grill Questions can be skipped, answer it`;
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
    return this.say(dir, id, { ref, body, to });
  }

  /** say is comment for an agent too, whose Question may have options. */
  say(dir: string, id: string, { ref = "", body, to = [], options = [], recommended = "", beside = false }: Post, agent?: Agent): Promise<Message> {
    const check = async (clone: Clone, plan: ReadPlan) => {
      checkOptions(options, recommended);
      if (options.length && !to.length) refuse("options belong to a Question; say whom it is for");
      if (!agent || beside) return;
      const asked = askedAlready(await this.reader.messages(dir, clone, plan), addressees(to), ref);
      if (asked.length) refuse(`an agent already asks this, and it is open:\n${asked.map((q) => `  ${q.id} about ${q.ref || "the whole plan"}: ${q.body.split("\n", 1)[0]}`).join("\n")}\nLeave it when it is the same Question. Ask with beside: true when yours differs`);
    };
    return this.post(dir, to.length ? "ask" : "comment", (clone) => this.reader.resolve(clone, id), { to, ref, body, options, recommended, agent: agent?.name }, check);
  }

  /**
   * reply answers the Message with this ULID in its Thread; with addressees it
   * is a Question too.
   */
  reply(dir: string, messageID: string, to: string[], body: string, agent?: Agent): Promise<Message> {
    return this.post(dir, "reply", (clone) => holding(clone, messageID), { to, replyTo: messageID.toUpperCase(), body, agent: agent?.name });
  }

  /** acknowledge accepts what the plan check with this ULID found, with the reason. A newer check needs that again. */
  acknowledge(dir: string, check: string, reason: string): Promise<Message> {
    const find = (clone: Clone) => {
      const plan = [...clone.plans.values()].find((one) => one.checks.some((file) => file.id === check));
      if (!plan) throw new Error(`no plan check ${check} in any plan`);
      return plan;
    };
    return this.post(dir, "acknowledge", find, { ref: `checks/${check}`, body: reason }, async (clone, plan, viewer) => {
      forPeople();
      const counting = countingChecks(await this.reader.checks(dir, plan), plan.planBlob, await this.reader.messages(dir, clone, plan)).find((one) => one.check.id === check);
      refuse(counting ? acknowledge(this.named(clone, plan), viewer, counting) : "a newer check of the pull request took the place of this one; look at what it found");
    });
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
      if (!trim(about.body)) throw new Error(command === "acknowledge" ? "give the reason" : "the text is empty");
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

  /**
   * askRound asks the Questions of one round of the Grill in one commit. With a
   * mistake in one of them none is written.
   */
  askRound(dir: string, id: string, questions: Pick<Post, "body" | "options" | "recommended">[], agent: Agent): Promise<string[]> {
    return this.write(dir, "grill", async (clone, viewer) => {
      const plan = this.reader.resolve(clone, id);
      const { state, shortID, author: by } = this.named(clone, plan);
      refuse(state === "draft" ? "" : `${shortID} is ${state}; the Grill is for a draft`);
      const next = ids(this.now());
      const made = questions.map(({ body, options = [], recommended = "" }, i) => {
        try {
          if (!trim(body)) throw new Error("the text is empty");
          checkOptions(options, recommended);
        } catch (e) {
          throw new Error(`nothing was asked: Question ${i + 1}: ${(e as Error).message}`);
        }
        return [next(), encodeMessage({ author: viewer, at: this.at(), to: [by.email], replyTo: "", ref: "intent.md", skipped: false, body, options, recommended, agent: agent.name })] as const;
      });
      return { plan, files: Object.fromEntries(made.map(([one, text]) => [`messages/${one}.md`, text])), result: made.map(([one]) => one) };
    });
  }

  /**
   * savePlan stores plan.md of a draft in place of the one with the object ID
   * before, "" for none. A document with problems, or one that somebody changed
   * since, is refused.
   */
  savePlan(dir: string, id: string, text: string, before: string): Promise<string> {
    return this.write(dir, "edit", async (clone) => {
      const plan = this.reader.resolve(clone, id);
      const { state, shortID } = this.named(clone, plan);
      refuse(state === "draft" ? "" : `${shortID} is ${state}; only the plan.md of a draft is written here`);
      refuse(plan.planBlob === before ? "" : `somebody changed plan.md of ${shortID} meanwhile; it was not overwritten`);
      const document = `${trim(text.replaceAll("\r\n", "\n"))}\n`;
      const { problems } = scan(document);
      refuse(problems.length ? `plan.md was not saved. Fix these problems and save it again:\n${problems.join("\n")}` : "");
      return { plan, files: { "plan.md": document }, result: shortID };
    });
  }

  /** create makes a plan of the viewer with this Intent, and returns its Short ID. */
  create(dir: string, intent: string): Promise<string> {
    return this.write(dir, "new", async (clone, viewer) => {
      parseIntent(intent);
      const next = ids(this.now());
      const id = next();
      const shortID = computedShortID(id, [...clone.plans.keys()]);
      const event = encodeEvent({ type: "created", plan: id, author: viewer, at: this.at(), shortID, planBlob: "", message: "" });
      return { plan: { id, shortID }, files: { "intent.md": intent, [`events/${next()}.yaml`]: event }, result: shortID };
    });
  }

  /** saveIntent stores the Intent of a draft in place of before, the text that the writer started from. */
  saveIntent(dir: string, id: string, intent: string, before: string): Promise<string> {
    return this.write(dir, "edit", async (clone) => {
      const plan = this.reader.resolve(clone, id);
      const { state, shortID } = this.named(clone, plan);
      refuse(state === "draft" ? "" : `${shortID} is ${state}; the Intent is written on a draft`);
      refuse(plan.intent === before ? "" : `somebody changed the Intent of ${shortID} meanwhile; it was not overwritten`);
      parseIntent(intent);
      return { plan, files: { "intent.md": intent }, result: shortID };
    });
  }

  /**
   * edit stores what the plan author typed in place of before, the text that
   * they started from. It is refused as in savePlan and saveIntent, and from
   * anybody else. A draft without plan.md gets none this way.
   */
  edit(dir: string, id: string, document: "plan.md" | "intent.md", text: string, before: string): Promise<void> {
    return this.write(dir, "edit", async (clone, viewer) => {
      const plan = this.reader.resolve(clone, id);
      const status = this.named(clone, plan);
      refuse(edit(status, viewer));
      const [now, name] = document === "plan.md" ? [plan.plan, "plan.md"] : [plan.intent, "the Intent"];
      if (now === null) throw new Error(`${status.shortID} has no plan.md yet; the Grill writes it`);
      refuse(now === before ? "" : `somebody changed ${name} of ${status.shortID} meanwhile; it was not overwritten. Copy what you typed, cancel, and edit the new version`);
      // Only the end is trimmed, so that a problem names the line that was typed.
      const typed = `${text.replace(/\r\n?/g, "\n").replace(/\p{White_Space}+$/u, "")}\n`;
      const problems = document === "plan.md" ? scan(typed).problems : intentProblems(typed);
      refuse(problems.length ? `${name} was not saved. Fix this and save it again:\n${problems.join("\n")}` : "");
      return { plan, files: { [document]: typed }, result: undefined };
    });
  }

  /** claim takes a Task of an approved plan, and returns the ULID of the Claim. It does not sync. */
  claim(dir: string, id: string, task: string, agent = ""): Promise<string> {
    return this.write(dir, "claim", async (clone, viewer) => {
      const plan = this.reader.resolve(clone, id);
      refuse(claim(this.named(clone, plan), plan.plan, task));
      const event = ids(this.now(), plan.events.at(-1)?.id)();
      const text = encodeEvent({ type: "claimed", plan: plan.id, author: viewer, at: this.at(), agent, planBlob: "", message: "", task });
      return { plan, files: { [`events/${event}.yaml`]: text }, result: event };
    });
  }

  /** handoff gives back a Task that the viewer holds, and returns the ULID of the Handoff. It does not sync. */
  handoff(dir: string, id: string, task: string, { note, done, evidence, agent = "", model = "", question }: Handover): Promise<string> {
    return this.write(dir, "handoff", async (clone, viewer) => {
      const plan = this.reader.resolve(clone, id);
      const status = this.named(clone, plan);
      refuse(handoff(status, plan.plan, task, viewer));
      refuse(trim(note) ? "" : "the text is empty");
      const recorded = (await evidence?.(status.tasks.get(task)!.claim)) ?? { checks: [], not_done: [], files: [], no_checks: "" };
      refuse(done && !recorded.no_checks && recorded.checks.every((check) => check.result === "unchecked") ? "no check of this Task was run; run its checks, or give the reason why there is none" : "");
      const next = ids(this.now(), plan.events.at(-1)?.id);
      const [files, at]: [Record<string, string>, string] = [{}, this.at()];
      let text = trim(note);
      if (question) {
        checkOptions(question.options ?? [], question.recommended ?? "");
        const asked = next();
        files[`messages/${asked}.md`] = encodeMessage({ author: viewer, at, agent, to: [status.author.email], replyTo: "", ref: "", skipped: false, ...question });
        text += `\n\n## Questions\n${asked}`;
      }
      const made = next();
      files[`handoff/${made}.md`] = encodeHandoff({ author: viewer, at, agent, model, task, done, note: text, evidence: recorded });
      files[`events/${next()}.yaml`] = encodeEvent({ type: done ? "completed" : "released", plan: plan.id, author: viewer, at, agent, planBlob: "", message: "", task, handoff: made });
      return { plan, files, result: made };
    });
  }

  /** review keeps a round of the Change review, and returns its ULID. It does not sync. */
  review(dir: string, id: string, review: Omit<NewReview, "author">): Promise<string> {
    return this.write(dir, "review", async (clone, viewer) => {
      const plan = this.reader.resolve(clone, id);
      refuse(writable(this.named(clone, plan)));
      const made = ids(this.now(), [plan.events.at(-1)?.id ?? "", plan.reviews.at(-1)?.id ?? ""].sort().at(-1))();
      return { plan, files: { [`reviews/${made}.md`]: encodeReview({ ...review, author: viewer }, Math.floor(this.now() / 1000)) }, result: made };
    });
  }

  /** check keeps the result of a plan check, and returns its ULID. A plan.md that changed since is refused. It does not sync. */
  check(dir: string, id: string, check: Omit<NewPlanCheck, "author">): Promise<string> {
    return this.write(dir, "check record", async (clone, viewer) => {
      const plan = this.reader.resolve(clone, id);
      const status = this.named(clone, plan);
      refuse(writable(status) || (plan.planBlob === check.planBlob ? "" : `plan.md of ${status.shortID} changed during its check`));
      const made = ids(this.now(), [plan.events.at(-1)?.id ?? "", plan.checks.at(-1)?.id ?? ""].sort().at(-1))();
      return { plan, files: { [`checks/${made}.md`]: encodeCheck(plan.id, { ...check, author: viewer }, Math.floor(this.now() / 1000)) }, result: made };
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

  /**
   * gate takes a Gate. note is a note of an Approval, and why somebody requests
   * changes. An agent takes one only with the words of the person (ADR 0049);
   * whether they wrote them is checked before.
   */
  async gate(dir: string, id: string, command: Gate, note: string, agent?: Agent): Promise<GateResult> {
    const plan = await this.write(dir, command, async (clone, viewer) => {
      if (!agent) forPeople();
      else if (!agent.words) refuse("a Gate needs the developer's own words that ask for it");
      const found = this.reader.resolve(clone, id);
      const status = this.named(clone, found);
      const { requiredApprovals: required } = await readConfig(await this.reader.root(dir, clone));
      if (command === "submit") refuse(submit(status, viewer, found.plan));
      else if (command === "withdraw") refuse(withdraw(status, viewer));
      else if (command === "request-changes") refuse(requestChanges(status, viewer) || (trim(note) ? "" : "give the reason for the changes"));
      else {
        refuse(approve(status, viewer, found.plan, required === 0));
        refuse(noOpenQuestions(status, discussion(await this.reader.messages(dir, clone, found))));
        refuse(found.planBlob ? "" : `${status.shortID} has no plan.md to approve`);
      }
      const next = ids(this.now(), found.events.at(-1)?.id);
      const files: Record<string, string> = {};
      const event = { plan: found.id, author: viewer, at: this.at(), planBlob: command === "withdraw" ? "" : found.planBlob, message: "", agent: agent?.name, words: agent?.words };
      if (trim(note) && command !== "submit") {
        event.message = next();
        files[`messages/${event.message}.md`] = encodeMessage({ author: viewer, at: event.at, to: [], replyTo: "", ref: "", skipped: false, body: note });
      }
      const submits = command === "submit" || (command === "approve" && status.state === "draft");
      if (submits) files[`events/${next()}.yaml`] = encodeEvent({ ...event, type: "submitted", requiredApprovals: required, message: "" });
      if (command !== "submit") files[`events/${next()}.yaml`] = encodeEvent({ ...event, type: { approve: "approved", withdraw: "withdrawn", "request-changes": "changes-requested" }[command] });
      return { plan: found, files, result: found.id };
    });
    const clone = await this.reader.read(dir);
    const after = this.reader.resolve(clone, plan);
    const { state, approvers, requiredApprovals: needed } = after.status;
    return { short_id: this.reader.shortID(clone, after), state, approvals: approvers.length, required_approvals: needed, approvers };
  }

  /** close ends a plan for good, with a reason when it is not empty. */
  close(dir: string, id: string, reason = ""): Promise<void> {
    return this.end(dir, id, "closed", close, reason, {});
  }

  /** done marks a plan done for good. skipped is why it needs no plan check, "" when it has one or needs none; merged are the pull requests whose merge finished it. */
  done(dir: string, id: string, { skipped = "", merged = [] }: { skipped?: string; merged?: number[] } = {}): Promise<void> {
    return this.end(dir, id, "done", done, skipped, { skipCheck: !!trim(skipped), mergedPRs: merged });
  }

  private end(dir: string, id: string, type: "closed" | "done", rule: typeof done, note: string, more: { skipCheck?: boolean; mergedPRs?: number[] }): Promise<void> {
    return this.write(dir, type === "done" ? "done" : "close", async (clone, viewer) => {
      forPeople();
      const plan = this.reader.resolve(clone, id);
      refuse(rule(this.named(clone, plan)));
      const next = ids(this.now(), plan.events.at(-1)?.id);
      const at = this.at();
      const files: Record<string, string> = {};
      const message = trim(note) && next();
      if (message) files[`messages/${message}.md`] = encodeMessage({ author: viewer, at, to: [], replyTo: "", ref: "", skipped: false, body: note });
      files[`events/${next()}.yaml`] = encodeEvent({ type, plan: plan.id, author: viewer, at, planBlob: type === "done" ? plan.planBlob : "", message, ...more });
      return { plan, files, result: undefined };
    });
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
        if (await commit(dir, clone.commit, `bfc ${command} ${"status" in plan ? this.reader.shortID(clone, plan) : plan.shortID}`, inPlan)) return result;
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

/** intentProblems says why this is no Intent that can be read. */
function intentProblems(intent: string): string[] {
  try {
    parseIntent(intent);
    return [];
  } catch (e) {
    return [(e as Error).message];
  }
}

/** holding is the plan that has the Message with this ULID. */
function holding(clone: Clone, messageID: string): ReadPlan {
  const id = ulid(messageID);
  if (!id) throw new Error(`${JSON.stringify(messageID)} is not the ULID of a Message`);
  const plan = [...clone.plans.values()].find((one) => one.messages.some((file) => file.id === id));
  if (!plan) throw new Error(`no Message ${id} in any plan`);
  return plan;
}
