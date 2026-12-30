import { beforeAll, describe, expect, it } from "vitest";
import { releasedBfc } from "../../../scripts/bfc.mjs";
import { tempDir } from "../../../test/fake";
import { blobID, commitPlans, random, ulids, type Random } from "../../../test/plansRef";
import { git, plainEnvironment, runBfc, slow } from "../../../test/repository";
import { PlanReader } from "../plans/reader";
import { hasWork, mayStart, tasksAhead } from "./next";

// Issue #21 AC-1: which Task may be taken, against the released bfc on random plans.
const bfc = releasedBfc();
const seed = Number(process.env.PLANS_SEED || 1);
const count = 150;

/** approvedPlan is an approved plan with a history of its Tasks: Claims, Handoffs, and Questions that these name. */
function approvedPlan(r: Random, ulid: () => string) {
  const id = ulid();
  const files: Record<string, string> = {};
  const people = ["ana", "ben"].map((name) => `author: {name: ${name}, email: ${name}@example.com}\nat: 2026-11-16T21:30:00Z\n`);
  const tasks = Array.from({ length: 1 + Math.floor(r.next() * 5) }, (_, i) => `T-${i + 1}`);
  const after = (i: number) => {
    if (!i || r.chance(0.4)) return "";
    if (r.chance(0.3)) return "\n  after: none";
    return `\n  after: ${tasks.slice(0, i).filter((_, at) => at === 0 || r.chance(0.5)).join(", ")}`;
  };
  const document = `## Context\n\n## Approach\n\n## Affected areas\n\n## Out of scope\n\n## Tasks\n\n${tasks.map((task, i) => `- ${task}: Do ${i}.${after(i)}\n`).join("")}\n## Acceptance criteria\n\n- AC-1: It works.\n`;
  files["plan.md"] = document;
  files["intent.md"] = `---\ntitle: Plan ${id.slice(-4)}\n---\n\nText.\n`;
  const event = (type: string, by: number, extra: string) => (files[`events/${ulid()}.yaml`] = `type: ${type}\nplan: ${id}\n${people[by]}${extra}`);
  event("created", 0, `short_id: bfc-${id.slice(10, 16).toLowerCase()}\n`);
  event("submitted", 0, `plan_blob: ${blobID(document)}\nrequired_approvals: 1\n`);
  if (r.chance(0.93)) event("approved", 1, `plan_blob: ${blobID(document)}\n`);
  for (const task of tasks) {
    for (const _ of r.times(3)) {
      const by = r.pick([0, 0, 1]);
      event("claimed", by, `task: ${task}\n${r.pick(["", "agent: claude-code\n"])}`);
      if (r.chance(0.15)) break;
      const done = r.chance(0.5);
      let note = "Some of it.";
      if (!done && r.chance(0.6)) {
        const question = ulid();
        files[`messages/${question}.md`] = `---\n${people[by]}agent: claude-code\nto: [${r.pick(["ana@example.com", "ANA@example.com", "ben@example.com", "ai"])}]\n---\n\nWhich?\n`;
        note = `It asks.\n\n## Questions\n${r.chance(0.5) ? question : question.toLowerCase()}`;
        if (r.chance(0.5)) files[`messages/${ulid()}.md`] = `---\n${people[r.pick([0, 0, 1])]}reply_to: ${question}\n${r.pick(["", "", "agent: claude-code\n"])}---\n\nThis.\n`;
      }
      const handoff = ulid();
      files[`handoff/${handoff}.md`] = `---\n${people[by]}${r.pick(["", "agent: claude-code\n"])}task: ${task}\ndone: ${done}\n---\n\n${note}\n`;
      event(done ? "completed" : "released", by, `task: ${task}\nhandoff: ${handoff}\n`);
      if (done) break;
    }
  }
  return { id, files: Object.fromEntries(Object.entries(files).map(([path, text]) => [`plans/${id}/${path}`, text])) };
}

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
