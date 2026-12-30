// The work of all plans of a clone, and what waits for the developer there.
import type { Work } from "@shared/types";
import type { Gh } from "./github";
import { countingChecks } from "./plans/check";
import { readConfig } from "./plans/config";
import { author } from "./plans/git";
import { completed, hasWork, phaseOf, stepsOf, tasksShown, type PlanFacts } from "./plans/phase";
import type { Clone, PlanReader, ReadPlan } from "./plans/reader";
import { inboxOf, mergeCandidate, type Inbox } from "./plans/waiting";
import { Pulls } from "./pulls";

/** How long the list has a plan after its done, in ms. */
const doneShown = 7 * 24 * 3_600_000;

export class Overview {
  readonly pulls: Pulls;

  constructor(
    private readonly reader: PlanReader,
    gh?: Gh,
    private readonly now: () => number = Date.now,
  ) {
    this.pulls = new Pulls(reader, gh, now);
  }

  /**
   * work is what goes on with each plan that is not closed, and with those done
   * in the last 7 days, the newest activity first. local leaves GitHub out.
   */
  async work(dir: string, local = false): Promise<Omit<Work, "repository" | "seq">> {
    const viewer = author(dir);
    viewer.catch(() => {}); // a folder without plans is the first thing to say
    const clone = await this.reader.read(dir);
    const since = this.now() - doneShown;
    const plans = this.reader.sorted(clone).filter(({ status }) => !["closed", "invalid"].includes(status.state) && (status.state !== "done" || Date.parse(status.finished) > since));
    const facts = await this.facts(dir, clone, plans);
    const asks = facts.filter((one) => hasWork(one.status.state) && completed(one));
    // Without a remote GitHub knows nothing of the plans.
    const alone = await readConfig(await this.reader.root(dir, clone)).then((config) => config.remote === null, () => false);
    if (alone) for (const one of asks) one.local = true;
    else if (local) for (const one of asks) one.unread = "GitHub was not asked";
    else await this.withPulls(dir, clone, asks);
    return {
      viewer: await viewer,
      plans: facts.map((one) => ({ short_id: one.status.shortID, title: one.title, state: one.status.state, phase: phaseOf(one), tasks: tasksShown(one), steps: stepsOf(one) })),
    };
  }

  /** inbox is what waits for the developer. Without GitHub no plan waits for its merge. */
  async inbox(dir: string): Promise<Inbox> {
    const asked = author(dir);
    asked.catch(() => {});
    const clone = await this.reader.read(dir);
    const viewer = await asked;
    const facts = await this.facts(dir, clone, this.reader.sorted(clone));
    const { remote } = await readConfig(await this.reader.root(dir, clone)).catch(() => ({ remote: "" }));
    if (remote !== null) await this.withPulls(dir, clone, facts.filter((one) => mergeCandidate(one, viewer)));
    return inboxOf(viewer, facts, await this.reader.selfApproval(dir, clone));
  }

  private async withPulls(dir: string, clone: Clone, facts: PlanFacts[]): Promise<void> {
    const found = await this.pulls.of(dir, clone, facts.map((one) => clone.plans.get(one.id)!));
    for (const one of facts) Object.assign(one, found.get(one.id));
  }

  /** facts reads the files of the plans, without their pull requests, except those that a done plan names. */
  private async facts(dir: string, clone: Clone, plans: ReadPlan[]): Promise<PlanFacts[]> {
    await this.reader.prepare(dir, plans);
    return Promise.all(
      plans.map(async (plan) => {
        const [messages, handoffs, reviews, checks] = await Promise.all([this.reader.messages(dir, clone, plan), this.reader.handoffs(dir, plan), this.reader.reviews(dir, plan), this.reader.checks(dir, plan)]);
        const { id, title, labels, planBlob } = plan;
        return {
          id,
          title,
          labels,
          plan: plan.plan,
          status: { ...plan.status, shortID: this.reader.shortID(clone, plan) },
          messages,
          handoffs,
          reviews,
          checks: countingChecks(checks, planBlob, messages),
          pulls: plan.status.mergedPRs.map((number) => ({ number, head: "", state: "merged" as const })),
          unread: "",
        };
      }),
    );
  }
}
