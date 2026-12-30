// Reads the plans of a clone from the Plans ref. It changes nothing. What it
// read stays in memory, so a read after no change asks git only for the commit
// of the ref; bfc keeps the same in SQLite (ADR 0005 of admSla99/BeforeCode).
import type { Plan, PlanDetail } from "@shared/types";
import { Lock } from "../loop";
import { actions } from "./actions";
import { parseCheck, type PlanCheck } from "./check";
import { readConfig } from "./config";
import { discussion } from "./discussion";
import { refs, scan } from "./document";
import { parseEvent, parseHandoff, parseIntent, parseMessage, rfc3339, ulid, type PlanEvent, type PlanHandoff, type PlanMessage } from "./format";
import { author, blobs, entries, git, GitError, isAncestor, lastChanged, plansRef, tip, type Entry } from "./git";
import { parseReview, type ChangeReview } from "./review";
import { approvalsInWords, derive, isFinal, type Status } from "./state";

/** NoPlansError says that the folder is no clone with plans. setup.ts knows what it needs. */
export class NoPlansError extends Error {}

/** ReadPlan is what the list and the page of a plan need, without its Messages. */
export interface ReadPlan {
  id: string;
  /** The object ID of its directory, which changes with anything in it. */
  tree: string;
  title: string;
  labels: string[];
  intent: string;
  plan: string | null;
  planBlob: string;
  events: PlanEvent[];
  status: Status;
  messages: File[];
  handoffs: File[];
  reviews: File[];
  checks: File[];
}

/** File is an append-only file of a plan, named by its ULID. */
interface File {
  id: string;
  blob: string;
}

export interface Clone {
  lock: Lock;
  /** The top directory of the working tree; "" until a page needs it. */
  root: string;
  /** The commit that plans and activity were read from. */
  commit: string;
  /** The text of format-version. */
  format: string;
  plans: Map<string, ReadPlan>;
  /** The time of the last change of each plan, in Unix seconds. */
  activity: Map<string, number>;
  /** The Messages read so far, by blob; null for one that cannot be read. */
  messages: Map<string, PlanMessage | null>;
}

/** attempt is what read returns, or null when it fails. */
function attempt<T>(read: () => T): T | null {
  try {
    return read();
  } catch {
    return null;
  }
}

/** files lists the files <ULID><extension> directly in directory. */
function files(inside: Entry[], directory: string, extension: string): File[] {
  return inside.flatMap(({ path, dir, id: blob }) => {
    if (dir || !path.startsWith(directory) || !path.endsWith(extension)) return [];
    const id = ulid(path.slice(directory.length, -extension.length));
    return id ? [{ id, blob }] : [];
  });
}

const randomPart = (id: string) => id.slice(10).toLowerCase();

/** computedShortID is the Short ID of a plan whose Events name none, among the IDs of all plans. */
export function computedShortID(id: string, all: string[]): string {
  const own = randomPart(id);
  let n = 4;
  while (n < 16 && all.some((other) => other !== id && randomPart(other).startsWith(own.slice(0, n)))) n++;
  return `bfc-${own.slice(0, n)}`;
}

export class PlanReader {
  private readonly clones = new Map<string, Clone>();
  /** The texts of append-only files, by blob. */
  private readonly known = new Map<string, string>();

  /** list lists the plans of the clone in dir that are not done or closed, or all, the newest activity first. */
  async list(dir: string, all = false): Promise<Plan[]> {
    const clone = await this.read(dir);
    return this.sorted(clone).filter(({ status }) => all || !isFinal(status.state)).map((plan) => this.header(clone, plan));
  }

  /** sorted are all plans, the newest activity first. */
  sorted(clone: Clone): ReadPlan[] {
    const time = (plan: ReadPlan) => clone.activity.get(plan.id) ?? 0;
    return [...clone.plans.values()].sort((a, b) => time(b) - time(a) || (a.id < b.id ? 1 : -1));
  }

  /** plan reads the plan that id names: a Short ID, a ULID, or at least four characters of one. */
  async plan(dir: string, id: string): Promise<PlanDetail> {
    const asked = author(dir);
    asked.catch(() => {}); // a folder without plans is the first thing to say
    const clone = await this.read(dir);
    const viewer = await asked;
    const found = this.resolve(clone, id);
    const messages = discussion(await this.messages(dir, clone, found));
    const { status, plan, events, planBlob } = found;
    const header = this.header(clone, found);
    return {
      ...header,
      id: found.id,
      created: status.created,
      approvals: status.approvers.length,
      required_approvals: status.requiredApprovals,
      intent: found.intent,
      plan,
      acceptance_criteria: scan(plan ?? "").criteria.map((c) => c.id),
      refs: refs(plan ?? ""),
      messages,
      approvers: status.approvers,
      approvals_in_words: approvalsInWords(events, planBlob, status.approvers),
      // The rules name the plan by its Short ID, of an invalid one by none.
      actions: actions(status, viewer, plan, messages, await this.selfApproval(dir, clone)),
      viewer,
    };
  }

  /** top is the top directory of the working tree around dir. */
  async top(dir: string): Promise<string> {
    return this.root(dir, await this.read(dir));
  }

  /** commit is the commit of the Plans ref. */
  async commit(dir: string): Promise<string> {
    return (await this.read(dir)).commit;
  }

  /** root is the top directory of the working tree. */
  async root(dir: string, clone: Clone): Promise<string> {
    return (clone.root ||= (await git(dir, ["rev-parse", "--show-toplevel"])).toString().trim());
  }

  /** selfApproval says whether the plan author may approve now; not with a config that cannot be read. */
  async selfApproval(dir: string, clone: Clone): Promise<boolean> {
    const root = await this.root(dir, clone);
    return readConfig(root).then(({ requiredApprovals }) => requiredApprovals === 0, () => false);
  }

  shortID(clone: Clone, { id, status }: ReadPlan): string {
    return status.shortID || computedShortID(id, [...clone.plans.keys()]);
  }

  private header(clone: Clone, plan: ReadPlan): Plan {
    const { id, title, labels, status } = plan;
    return {
      short_id: this.shortID(clone, plan),
      title,
      state: status.state,
      author: status.author,
      labels,
      last_activity: rfc3339(clone.activity.get(id) ?? 0),
    };
  }

  resolve(clone: Clone, query: string): ReadPlan {
    const unknown = () => new Error(`no plan ${JSON.stringify(query)}; bfc list shows the plans`);
    const id = ulid(query);
    const all = [...clone.plans.values()];
    if (id) {
      const plan = clone.plans.get(id);
      if (!plan) throw unknown();
      return plan;
    }
    const prefix = query.toLowerCase().replace(/^bfc-/, "");
    if (prefix.length < 4) throw new Error(`plan ID ${JSON.stringify(query)} is too short: give at least 4 characters after bfc-`);
    const exact = all.filter((plan) => plan.status.shortID.toLowerCase() === `bfc-${prefix}`);
    const found = exact.length ? exact : all.filter((plan) => randomPart(plan.id).startsWith(prefix));
    if (!found.length) throw unknown();
    if (found.length > 1) {
      const lines = found.map((plan) => `\n  ${this.shortID(clone, plan)}  ${plan.id}  ${plan.title}`);
      throw new Error(`${JSON.stringify(query)} matches several plans; give a longer ID or the ULID:${lines.join("")}`);
    }
    return found[0];
  }

  /** prepare reads the files of these plans with one git, so that reading each plan then starts none. */
  async prepare(dir: string, plans: ReadPlan[]): Promise<void> {
    await this.texts(dir, plans.flatMap(({ messages, handoffs, reviews, checks }) => [...messages, ...handoffs, ...reviews, ...checks]));
  }

  /** texts are the texts of the files, by blob. One that was read stays in memory: a blob never changes. */
  private async texts(dir: string, wanted: File[]): Promise<Map<string, string>> {
    const missing = wanted.map((file) => file.blob).filter((blob) => !this.known.has(blob));
    for (const [blob, text] of await blobs(dir, missing)) this.known.set(blob, text);
    return this.known;
  }

  /** messages reads the Messages of the plan that were not read yet, and leaves out the broken ones. */
  async messages(dir: string, clone: Clone, plan: ReadPlan): Promise<PlanMessage[]> {
    const missing = plan.messages.filter((file) => !clone.messages.has(file.blob));
    const texts = await this.texts(dir, missing);
    for (const { id, blob } of missing) clone.messages.set(blob, attempt(() => parseMessage(id, texts.get(blob)!)));
    return plan.messages.flatMap(({ id, blob }) => {
      const message = clone.messages.get(blob);
      return message ? [{ ...message, id }] : []; // two files may have one text
    });
  }

  /** handoffs reads the Handoffs of the plan that an Event names, the oldest first. The others change nothing. */
  async handoffs(dir: string, plan: ReadPlan): Promise<PlanHandoff[]> {
    const named = new Set(plan.events.map((event) => event.handoff));
    const wanted = plan.handoffs.filter((file) => named.has(file.id));
    const texts = await this.texts(dir, wanted);
    return wanted.flatMap(({ id, blob }) => attempt(() => parseHandoff(id, texts.get(blob)!)) ?? []);
  }

  /** reviews reads the Change reviews of the plan, the oldest first, and leaves out the broken ones. */
  async reviews(dir: string, plan: ReadPlan): Promise<ChangeReview[]> {
    const texts = await this.texts(dir, plan.reviews);
    return plan.reviews.flatMap(({ id, blob }) => attempt(() => parseReview(id, texts.get(blob)!)) ?? []);
  }

  /** checks reads the plan checks of the plan, the oldest first, and leaves out the broken ones. */
  async checks(dir: string, plan: ReadPlan): Promise<PlanCheck[]> {
    const texts = await this.texts(dir, plan.checks);
    return plan.checks.flatMap(({ id, blob }) => attempt(() => parseCheck(plan.id, id, texts.get(blob)!)) ?? []);
  }

  /** read brings what is known of the clone in dir up to the commit of its ref, one read at a time. */
  read(dir: string): Promise<Clone> {
    let clone = this.clones.get(dir);
    if (!clone) this.clones.set(dir, (clone = { lock: new Lock(), root: "", commit: "", format: "", plans: new Map(), activity: new Map(), messages: new Map() }));
    const known = clone;
    return known.lock.run(async () => {
      const commit = await tip(dir).catch((e: Error) => {
        // git says nothing when only the ref is missing.
        throw new NoPlansError(e instanceof GitError && e.code === 1 ? "this repository has no plans yet" : e.message.replace(/^fatal: /, ""));
      });
      await this.update(dir, known, commit);
      return known;
    });
  }

  private async update(dir: string, clone: Clone, commit: string): Promise<void> {
    if (clone.commit === commit) return;
    // After another history, such as in a new clone at the same place, the
    // times are read again. The plans are compared by their trees.
    const since = clone.commit && (await isAncestor(dir, clone.commit, commit)) ? clone.commit : "";
    const [all, changed] = await Promise.all([entries(dir, commit), lastChanged(dir, since, commit)]);
    const format = all.find((entry) => entry.path === "format-version" && !entry.dir);
    if (!format) throw new Error(`the plans ref ${plansRef} has no format-version file; run bfc doctor`);

    const inside = new Map<string, Entry[]>();
    const plans = new Map<string, ReadPlan>();
    const unread: { id: string; tree: string; inside: Entry[] }[] = [];
    for (const entry of all) {
      const [top, name, ...rest] = entry.path.split("/");
      if (top !== "plans" || !name) continue;
      if (rest.length) {
        inside.get(name)?.push({ ...entry, path: rest.join("/") });
        continue;
      }
      const id = ulid(name);
      if (!id || !entry.dir) continue;
      const known = clone.plans.get(id);
      if (known?.tree === entry.id) {
        plans.set(id, known);
        continue;
      }
      inside.set(name, []);
      unread.push({ id, tree: entry.id, inside: inside.get(name)! });
    }

    const found = unread.map((plan) => ({
      ...plan,
      events: files(plan.inside, "events/", ".yaml"),
      messages: files(plan.inside, "messages/", ".md"),
      handoffs: files(plan.inside, "handoff/", ".md"),
      reviews: files(plan.inside, "reviews/", ".md"),
      checks: files(plan.inside, "checks/", ".md"),
      intent: plan.inside.find((e) => e.path === "intent.md" && !e.dir)?.id ?? "",
      planBlob: plan.inside.find((e) => e.path === "plan.md" && !e.dir)?.id ?? "",
    }));
    const texts = await blobs(
      dir,
      [format.id, ...found.flatMap((plan) => [...plan.events.map((file) => file.blob), plan.intent, plan.planBlob].filter(Boolean))],
    );
    for (const { id, tree, events: eventFiles, messages, handoffs, reviews, checks, intent: intentBlob, planBlob } of found) {
      const intent = texts.get(intentBlob) ?? "";
      const events = eventFiles.flatMap((file) => attempt(() => parseEvent(file.id, texts.get(file.blob)!)) ?? []);
      const { title, labels } = attempt(() => parseIntent(intent)) ?? { title: "(unreadable intent.md)", labels: [] };
      plans.set(id, { id, tree, title, labels, intent, plan: planBlob ? texts.get(planBlob)! : null, planBlob, events, messages, handoffs, reviews, checks, status: derive(id, events, planBlob) });
    }
    const activity = new Map(since ? clone.activity : []);
    for (const [name, time] of changed) {
      const id = ulid(name);
      if (id) activity.set(id, Math.max(time, activity.get(id) ?? 0));
    }
    // Only now, so that a read that failed is done again.
    Object.assign(clone, { commit, format: texts.get(format.id)!, plans, activity });
  }
}
