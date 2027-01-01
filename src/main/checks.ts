// The plan checks on the page of a plan, and the start of one by hand (ADR 0126).
import type { PlanChecks, PullCheck } from "@shared/types";
import type { CrewSide } from "./crewside";
import { writable } from "./plans/actions";
import { countingChecks, sameCommit, type CountingCheck } from "./plans/check";
import { readConfig } from "./plans/config";
import { hasWork, type PullRequest } from "./plans/phase";
import type { Clone, PlanReader, ReadPlan } from "./plans/reader";
import { timeOf } from "./plans/ulid";
import type { Found, Pulls } from "./pulls";

export interface ChecksOptions {
  reader: PlanReader;
  pulls: Pulls;
  crew: Pick<CrewSide, "check" | "checking">;
}

/** staleOf says why a check does not count any more, "" when it does. Without its pull request only plan.md is compared. */
function staleOf({ check, stale }: CountingCheck, pull: PullRequest | undefined): string {
  if (stale) return "plan.md changed since";
  return pull?.head && !sameCommit(check.head, pull.head) ? `the pull request is at ${pull.head.slice(0, 7)} now` : "";
}

export class Checks {
  constructor(private readonly options: ChecksOptions) {}

  async read(dir: string, id: string): Promise<PlanChecks> {
    const { reader, crew } = this.options;
    const clone = await reader.read(dir);
    const plan = reader.resolve(clone, id);
    const shortID = reader.shortID(clone, plan);
    const [known, { pulls, unread }, { byHand, delivers }] = await Promise.all([this.counting(dir, clone, plan), this.pulls(dir, clone, plan), crew.checking(dir, shortID)]);
    const runs = byHand && !byHand.error;
    const numbers = new Set([...known.keys(), ...pulls.filter((one) => one.state !== "closed").map((one) => one.number)]);
    return {
      short_id: shortID,
      unread,
      pulls: [...numbers].sort((a, b) => a - b).map((pr): PullCheck => {
        const [pull, found] = [pulls.find((one) => one.number === pr), known.get(pr)];
        const stale = found ? staleOf(found, pull) : "";
        const mine = byHand?.pr === pr ? byHand : null;
        return {
          pr,
          state: pull?.state ?? (plan.status.mergedPRs.includes(pr) ? "merged" : ""),
          check: found
            ? {
                id: found.check.id,
                at: new Date(timeOf(found.check.id)).toISOString(),
                head: found.check.head,
                stale,
                findings: found.findings.map(({ criterion, outOfScope }) => ({ criterion, out_of_scope: outOfScope })),
                unverified: found.unverified,
                summary: found.check.summary,
                acknowledged: found.acknowledged && { author: found.acknowledged.author, at: found.acknowledged.at, reason: found.acknowledged.body },
              }
            : null,
          start: pull?.state === "open" && (!found || !!stale) && !runs && !delivers,
          running: mine && runs ? { waits: mine.waits } : null,
          // Somebody may have made one since.
          error: found && !stale ? "" : (mine?.error ?? ""),
        };
      }),
    };
  }

  /** start has a pull request checked. The window only names it: whether it is one of the plan, open and without a valid check is asked here again. */
  async start(dir: string, id: string, pr: number): Promise<void> {
    const { reader, crew } = this.options;
    const clone = await reader.read(dir);
    const plan = reader.resolve(clone, id);
    const status = { ...plan.status, shortID: reader.shortID(clone, plan) };
    const final = writable(status);
    if (final) throw new Error(final);
    if (!hasWork(status.state) || plan.plan === null) throw new Error(`${status.shortID} is ${status.state}; only the pull request of an approved or in-progress plan is checked`);
    const { pulls, unread } = await this.pulls(dir, clone, plan, true);
    if (unread) throw new Error(`the pull requests could not be read: ${unread}`);
    const pull = pulls.find((one) => one.number === pr);
    if (!pull) throw new Error(`#${pr} is no pull request of ${status.shortID}`);
    if (pull.state !== "open") throw new Error(`pull request #${pr} is ${pull.state}; only an open one is checked`);
    const found = (await this.counting(dir, clone, plan)).get(pr);
    if (found && !staleOf(found, pull)) throw new Error(`pull request #${pr} has a plan check of its head and the present plan.md already`);
    await crew.check(dir, plan.id, pr);
  }

  private async counting(dir: string, clone: Clone, plan: ReadPlan): Promise<Map<number, CountingCheck>> {
    const { reader } = this.options;
    const [checks, messages] = await Promise.all([reader.checks(dir, plan), reader.messages(dir, clone, plan)]);
    return new Map(countingChecks(checks, plan.planBlob, messages).map((one) => [one.check.pr, one]));
  }

  /** pulls are those of a plan that is worked on, when the clone has a remote: no other can be checked, and each question starts gh. */
  private async pulls(dir: string, clone: Clone, plan: ReadPlan, again = false): Promise<Found> {
    const { reader, pulls } = this.options;
    if (!hasWork(plan.status.state)) return { pulls: [], unread: "" };
    const { remote } = await readConfig(await reader.root(dir, clone)).catch(() => ({ remote: "" }));
    return remote === null ? { pulls: [], unread: "" } : (await pulls.of(dir, clone, [plan], again)).get(plan.id)!;
  }
}
