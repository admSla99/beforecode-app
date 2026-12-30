import { beforeAll, describe, expect, it } from "vitest";
import { tempDir } from "../../../test/fake";
import { approvedPlan, commitPlans, random, ulids } from "../../../test/plansRef";
import { plainEnvironment } from "../../../test/repository";
import { recorded } from "../../../test/recorded";
import { solo } from "../../../test/solo";
import { PlanReader, type Clone } from "../plans/reader";
import { hasWork } from "../plans/phase";
import { mayStart, tasksAhead } from "./next";

// Issue #21 AC-1: which Task may be taken, against what bfc said of random plans.
const seed = 1;
const said = recorded("next");
const count = 150;

describe(`the next Task (seed ${seed})`, () => {
  let dir: string;
  let ids: string[];
  let clone: Clone;
  const reader = new PlanReader();
  beforeAll(async () => {
    plainEnvironment(tempDir());
    dir = await solo([]);
    const r = random(seed);
    const ulid = ulids(r);
    const plans = Array.from({ length: count }, () => approvedPlan(r, ulid));
    ids = plans.map((plan) => plan.id);
    await commitPlans(dir, { "format-version": "2\n", ...Object.assign({}, ...plans.map((plan) => plan.files)) }, 1_763_500_000, true);
    // Read once, with one git: else each plan starts some of its own.
    clone = await reader.read(dir);
    await reader.prepare(dir, [...clone.plans.values()]);
  }, 120_000);

  const ahead = async (id: string, started = "Z") => {
    const plan = clone.plans.get(id)!;
    if (!hasWork(plan.status.state)) return [];
    return tasksAhead(plan.status, plan.plan, await reader.handoffs(dir, plan), await reader.messages(dir, clone, plan), started);
  };

  it("is free and not Blocked as bfc ready says, and the first is the one that bfc claim takes", async () => {
    const ready = said<{ plan: string; task: string }[]>("ready");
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
    const some = [...several, ...ids.filter((id) => !next.get(id))].filter((_, i) => i % 6 === 0);
    for (const id of some) {
      const taken = said(`claim ${id}`);
      expect(taken, id).toBe(next.get(id));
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
