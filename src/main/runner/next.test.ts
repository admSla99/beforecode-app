import { beforeAll, describe, expect, it } from "vitest";
import { releasedBfc } from "../../../scripts/bfc.mjs";
import { tempDir } from "../../../test/fake";
import { approvedPlan, commitPlans, random, ulids } from "../../../test/plansRef";
import { git, plainEnvironment, runBfc, slow } from "../../../test/repository";
import { PlanReader } from "../plans/reader";
import { hasWork } from "../plans/phase";
import { mayStart, tasksAhead } from "./next";

// Issue #21 AC-1: which Task may be taken, against the released bfc on random plans.
const bfc = releasedBfc();
const seed = Number(process.env.PLANS_SEED || 1);
const count = 150;

describe(`the next Task (seed ${seed})`, () => {
  let dir: string;
  let ids: string[];
  beforeAll(async () => {
    plainEnvironment(tempDir());
    dir = tempDir();
    await git(dir, "init", "-q", "-b", "main");
    await git(dir, "config", "user.name", "Ana");
    await git(dir, "config", "user.email", "ana@example.com");
    await runBfc(bfc, dir, ["init", "--local"]);
    const r = random(seed);
    const ulid = ulids(r);
    const plans = Array.from({ length: count }, () => approvedPlan(r, ulid));
    ids = plans.map((plan) => plan.id);
    await commitPlans(dir, { "format-version": "2\n", ...Object.assign({}, ...plans.map((plan) => plan.files)) }, 1_763_500_000, true);
  }, 120_000);

  const reader = new PlanReader();
  const ahead = async (id: string, started = "Z") => {
    const clone = await reader.read(dir);
    const plan = clone.plans.get(id)!;
    if (!hasWork(plan.status.state)) return [];
    return tasksAhead(plan.status, plan.plan, await reader.handoffs(dir, plan), await reader.messages(dir, clone, plan), started);
  };

  it("is free and not Blocked as bfc ready says, and the first is the one that bfc claim takes", async () => {
    const ready = JSON.parse(await runBfc(bfc, dir, ["ready", "--json"])) as { plan: string; task: string }[];
    const next = new Map<string, string>();
    let blocked = 0;
    for (const id of ids) {
      const tasks = await ahead(id);
      const free = tasks.filter((task) => mayStart({ ...task, after: [] }, new Set())).map((task) => task.id);
      expect(free, id).toEqual(ready.filter((one) => one.plan === id).map((one) => one.task).sort());
      blocked += tasks.filter((task) => task.waits === "question").length;
      const completed = new Set(tasks.filter((task) => task.state === "completed").map((task) => task.id));
      next.set(id, tasks.find((task) => mayStart(task, completed))?.id ?? "");
    }
    // The plans have what the test is about.
    expect(blocked).toBeGreaterThan(5);
    const several = ids.filter((id) => next.get(id) && next.get(id) !== "T-1");
    expect(several.length).toBeGreaterThan(15);
    const some = [...several, ...ids.filter((id) => !next.get(id))].filter((_, i) => i % (slow ? 12 : 6) === 0);
    for (const id of some) {
      const before = await ahead(id);
      const refused = await runBfc(bfc, dir, ["claim", id]).then(() => false, () => true);
      const taken = (await ahead(id)).find((task, i) => task.claim !== before[i].claim)?.id ?? "";
      expect([refused, taken], id).toEqual([!next.get(id), next.get(id)]);
    }
  }, 240_000);

  it("is none that an agent gave back without a Question, until a person starts the plan again", async () => {
    const [never, later] = [await Promise.all(ids.map((id) => ahead(id, ""))), await Promise.all(ids.map((id) => ahead(id)))];
    const waiting = never.flat().filter((task) => task.waits === "person");
    expect(waiting.length).toBeGreaterThan(5);
    expect(waiting.every((task) => task.state === "paused")).toBe(true);
    expect(later.flat().some((task) => task.waits === "person")).toBe(false);
  });
});
