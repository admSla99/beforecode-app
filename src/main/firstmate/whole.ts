// All that the clone has of one plan, for an agent that talks about it.
import { tasksOf } from "../plans/actions";
import { countingChecks } from "../plans/check";
import { readConfig } from "../plans/config";
import type { PlanReader } from "../plans/reader";
import { rigorOf } from "../plans/review";

/** wholePlan is the plan with its documents, Tasks, Handoffs, reviews, checks and Discussion, and what the viewer may do with it now. */
export async function wholePlan(reader: PlanReader, dir: string, id: string) {
  const clone = await reader.read(dir);
  const plan = reader.resolve(clone, id);
  const { refs: _refs, viewer: _viewer, ...shown } = await reader.plan(dir, plan.id);
  const [handoffs, reviews, checks, messages, config] = await Promise.all([
    reader.handoffs(dir, plan),
    reader.reviews(dir, plan),
    reader.checks(dir, plan),
    reader.messages(dir, clone, plan),
    readConfig(await reader.root(dir, clone)).catch(() => null),
  ]);
  const { status } = plan;
  return {
    ...shown,
    rigor: rigorOf(plan.intent, config?.rigor ?? ""),
    tasks: tasksOf(status, plan.plan).map(({ id, text, state, holder, agent, since }) => ({ id, text, state, ...(state !== "open" && { holder, agent, since }) })),
    handoffs,
    reviews: reviews.map(({ planBlob: _planBlob, ...review }) => review),
    // Only the newest check of a pull request counts.
    checks: countingChecks(checks, plan.planBlob, messages).map(({ check: { planBlob: _planBlob, ...check }, stale, findings, unverified, acknowledged }) => ({ ...check, of_an_older_plan: stale, findings, not_verified: unverified, acknowledged: acknowledged?.body ?? null })),
    open_questions: shown.messages.filter((m) => m.answered === false).map((m) => m.id),
    ...(status.mergedPRs.length && { merged_prs: status.mergedPRs }),
    ...(status.skippedCheck && { skipped_check: messages.find((m) => m.id === status.skippedCheck)?.body ?? "" }),
  };
}
