// Marks plans done: on the press of the developer, or by itself once their pull
// requests are merged (ADR 0026 and 0035 of admSla99/BeforeCode).
import type { Overview } from "./overview";
import { countingChecks, type CountingCheck } from "./plans/check";
import { readConfig } from "./plans/config";
import { merges, type PullRequest } from "./plans/phase";
import type { Clone, PlanReader, ReadPlan } from "./plans/reader";
import type { PlanWriter } from "./plans/writer";

/** sameCommit says that both name one commit; one may be the beginning of the other. */
function sameCommit(a: string, b: string): boolean {
  const [short, long] = [a.toLowerCase(), b.toLowerCase()].sort((x, y) => x.length - y.length);
  return short.length >= 7 && long.startsWith(short);
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/**
 * missing says what keeps a plan from done where a plan check is required: for
 * each open or merged pull request no check, one of an older plan.md or commit,
 * and what it found and nobody acknowledged.
 */
export function missing(pulls: PullRequest[], checks: CountingCheck[]): string[] {
  return pulls.filter((pull) => pull.state !== "closed").flatMap(({ number, head }) => {
    const found = checks.find((one) => one.check.pr === number);
    if (!found) return [`pull request #${number} has no plan check`];
    const [the, waits] = [`the plan check of pull request #${number}`, [] as string[]];
    if (!found.acknowledged) {
      if (found.findings.length) waits.push(plural(found.findings.length, "Finding", "Findings"));
      if (found.unverified.length) waits.push(`${plural(found.unverified.length, "criterion", "criteria")} it could not verify (${found.unverified.join(", ")})`);
    }
    return [
      ...(found.stale ? [`${the} checked an older plan.md`] : []),
      ...(sameCommit(found.check.head, head) ? [] : [`${the} checked commit ${found.check.head.slice(0, 7)}, not its head ${head.slice(0, 7)}`]),
      ...(waits.length ? [`${the} has ${waits.join(" and ")} that nobody acknowledged`] : []),
    ];
  });
}

export class Finish {
  constructor(private readonly options: { reader: PlanReader; writer: PlanWriter; pulls: Overview["pulls"] }) {}

  /**
   * done marks the plan done for the developer. Where the repository requires a
   * plan check it refuses without one, and says what is missing. With a reason
   * it is done all the same, and the reason is kept.
   */
  async done(dir: string, id: string, reason = ""): Promise<void> {
    const { reader, writer } = this.options;
    const clone = await reader.read(dir);
    const plan = reader.resolve(clone, id);
    if (!reason.trim() && plan.status.state === "in-progress" && (await readConfig(await reader.root(dir, clone))).checkRequired) {
      const { pulls, unread } = (await this.options.pulls.of(dir, clone, [plan], true)).get(plan.id)!;
      const short = reader.shortID(clone, plan);
      if (unread) throw new Error(`${short} needs a passing plan check before it is done (check.required), but ${unread}`);
      const why = await this.missing(dir, clone, plan, pulls);
      if (why.length) throw new Error(`${short} needs a passing plan check before it is done (check.required):\n${why.map((one) => `  ${one}`).join("\n")}`);
    }
    await writer.done(dir, plan.id, { skipped: reason });
  }

  /**
   * merged marks each plan in progress done whose pull requests are all merged,
   * under done.on_merge: auto, and says whether there was one. It is no work of
   * an agent, so an app that one started takes none.
   */
  async merged(dir: string): Promise<boolean> {
    const { reader, writer } = this.options;
    const clone = await reader.read(dir);
    const config = await readConfig(await reader.root(dir, clone));
    if (!config.autoDone || process.env.CLAUDECODE) return false;
    const working = [...clone.plans.values()].filter((plan) => plan.status.state === "in-progress");
    const found = await this.options.pulls.of(dir, clone, working, true);
    let any = false;
    for (const plan of working) {
      const { pulls } = found.get(plan.id)!;
      const { merged, all } = merges(pulls);
      if (!all || (config.checkRequired && (await this.missing(dir, clone, plan, pulls)).length)) continue;
      // The rule is checked again when it is written: somebody may have taken it back.
      any = (await writer.done(dir, plan.id, { merged }).then(() => true, () => false)) || any;
    }
    return any;
  }

  private async missing(dir: string, clone: Clone, plan: ReadPlan, pulls: PullRequest[]): Promise<string[]> {
    const { reader } = this.options;
    return missing(pulls, countingChecks(await reader.checks(dir, plan), plan.planBlob, await reader.messages(dir, clone, plan)));
  }
}
