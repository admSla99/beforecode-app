import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import * as decode from "@shared/decode";
import { beforeAll, describe, expect, it } from "vitest";
import { releasedBfc } from "../../../scripts/bfc.mjs";
import { tempDir } from "../../../test/fake";
import { newService } from "../../../test/service";
import { commitPlans, plan as randomPlan, random, ulids } from "../../../test/plansRef";
import { git, plainEnvironment, runBfc, realBfc, slow } from "../../../test/repository";
import { Bfc } from "../bfc";
import { tasksOf } from "./actions";
import { NoPlansError, PlanReader } from "./reader";

// The reader against the released bfc, on plans that nobody wrote by hand: the
// answers must be equal, field by field.
const path = releasedBfc();
const bfc = realBfc();
const seed = Number(process.env.PLANS_SEED || 1);
const count = 300;

let dir: string;
let ids: string[];
const r = random(seed);
const ulid = ulids(r);

const listed = (at = dir) => bfc.json(at, ["list", "--all", "--json"], decode.plans);
const shown = (id: string, at = dir) => bfc.json(at, ["show", id, "--json", "--no-prs"], decode.planDetail);

async function clone(): Promise<string> {
  const made = tempDir();
  await git(made, "init", "-q", "-b", "main");
  await git(made, "config", "user.name", "Ana");
  await git(made, "config", "user.email", "ana@example.com");
  return made;
}

/** each runs check on all values, a few at a time. */
async function each<T>(values: T[], check: (value: T) => Promise<void>): Promise<void> {
  const rest = [...values];
  await Promise.all(Array.from({ length: 6 }, async () => {
    for (let value; (value = rest.shift()) !== undefined; ) await check(value);
  }));
}

beforeAll(async () => {
  plainEnvironment(tempDir());
  dir = await clone();
  await runBfc(path, dir, ["init", "--local"]);
  const plans = Array.from({ length: count }, () => randomPlan(r, ulid));
  ids = plans.map((plan) => plan.id);
  const half = count / 2;
  await commitPlans(dir, { "format-version": "2\n", "plans/README.md": "no plan\n", ...Object.assign({}, ...plans.slice(0, half).map((p) => p.files)) }, 1_763_500_000, true);
  // The clock of the second computer is behind.
  await commitPlans(dir, Object.assign({}, ...plans.slice(half).map((p) => p.files)), 1_763_400_000);
  // It also writes to plans that the first one changed later by its clock, and
  // answers Questions after a skip, and skips after an answer.
  const threads = plans.slice(0, 10).map(({ id }, i) => {
    const post = (extra: string) => {
      const message = ulid();
      return { message, file: { [`plans/${id}/messages/${message}.md`]: `---\nauthor: {name: Ana, email: ana@example.com}\nat: 2026-11-17T08:00:00Z\n${extra}---\n\nText.\n` } };
    };
    const question = post("agent: claude-code\nto: [ana@example.com]\n");
    const skips = [true, true, false, true].slice(i % 3);
    return Object.assign({}, question.file, ...skips.map((skip) => post(`reply_to: ${question.message}\n${skip ? "skipped: true\n" : ""}`).file)) as Record<string, string>;
  });
  await commitPlans(dir, Object.assign({}, ...threads), 1_763_300_000);
}, 120_000);

describe(`the reader reads what bfc reads (seed ${seed})`, () => {
  it("lists every plan, in every state", async () => {
    const want = await listed();
    expect(await new PlanReader().list(dir, true)).toEqual(want);
    const states = Map.groupBy(want, (plan) => plan.state);
    for (const state of ["draft", "in-review", "approved", "in-progress", "done", "closed", "invalid"]) expect(states.get(state)?.length, state).toBeGreaterThan(2);
    expect(await new PlanReader().list(dir)).toEqual(want.filter((plan) => plan.state !== "done" && plan.state !== "closed"));
  }, 240_000);

  // Starting bfc is slow on Windows, so not every plan is shown.
  it.each([1, 0])("shows a plan, with required_approvals %i in the config", async (approvals) => {
    const config = join(dir, ".beforecode", "config.yaml");
    writeFileSync(config, readFileSync(config, "utf8").replace(/required_approvals: \d+/, `required_approvals: ${approvals}`));
    const reader = new PlanReader();
    await each(ids.filter((_, i) => i % (slow ? 20 : 5) === approvals), async (id) => expect(await reader.plan(dir, id), id).toEqual(await shown(id)));
  }, 120_000);

  // Issue #17 AC-1.
  it("knows the state and the holder of each Task", async () => {
    const clone = await new PlanReader().read(dir);
    const states = new Set<string>();
    const claimed = ids.filter((id) => clone.plans.get(id)!.status.tasks.size);
    await each(claimed.filter((_, i) => i % (slow ? 10 : 2) === 0), async (id) => {
      const { status, plan } = clone.plans.get(id)!;
      const { tasks } = JSON.parse(await bfc.run(dir, ["show", id, "--json", "--no-prs"])) as { tasks: { id: string; state: string; holder?: object; agent?: string }[] };
      const ours = tasksOf(status, plan).map(({ id, text, state, holder, agent }) => ({ id, text, state, holder: holder.email ? holder : null, agent }));
      expect(ours, id).toEqual(tasks.map(({ holder, agent = "", ...task }) => ({ ...task, holder: holder ?? null, agent })));
      ours.forEach(({ state }) => states.add(state));
    });
    if (!slow) expect([...states].sort()).toEqual(["claimed", "completed", "open", "paused"]);
  }, 240_000);
});

it("finds a plan by its Short ID, a part of its ID and its ULID, or says why not", async () => {
  const reader = new PlanReader();
  const [id] = ids;
  for (const query of [id, id.toLowerCase(), id.slice(10, 20), `BFC-${id.slice(10, 14)}`, "bfc-zz", "bfc-0000000", id.slice(0, 25) + (id.endsWith("0") ? "1" : "0")]) {
    const outcome = (call: Promise<{ id: string }>) => call.then((plan) => plan.id, (e: Error) => e.message);
    expect(await outcome(reader.plan(dir, query)), query).toBe(await outcome(shown(query)));
  }
}, 240_000);

// Changes go through the ref only, so the tests below have a clone of their own.
describe("in a clone that changes", () => {
  let own: string;
  let plans: { id: string; files: Record<string, string> }[];
  beforeAll(async () => {
    own = await clone();
    await runBfc(path, own, ["init", "--local"]);
    plans = Array.from({ length: 8 }, () => randomPlan(r, ulid));
    await commitPlans(own, { "format-version": "2\n", ...Object.assign({}, ...plans.map((p) => p.files)) }, 1_763_500_000, true);
  }, 240_000);

  it("reads what is new, also after a plan is gone or the history is another", async () => {
    const reader = new PlanReader();
    const same = async () => {
      expect(await reader.list(own, true)).toEqual(await listed(own));
      expect(await reader.plan(own, plans[1].id)).toEqual(await shown(plans[1].id, own));
    };
    await same();
    const added = randomPlan(r, ulid);
    const message = `plans/${plans[1].id}/messages/${ulid()}.md`;
    const gone = Object.fromEntries(Object.keys(plans[0].files).map((name) => [name, null]));
    await commitPlans(own, { ...added.files, ...gone, [message]: "---\nauthor: {name: Ben, email: ben@example.com}\nat: 2026-11-17T08:00:00Z\n---\n\nNew.\n" }, 1_763_600_000);
    await same();
    expect((await reader.plan(own, plans[1].id)).messages.at(-1)?.body).toBe("New.");
    await commitPlans(own, { "format-version": "2\n", ...plans[1].files, ...plans[2].files }, 1_763_000_000, true);
    await same();
  }, 240_000);

  it("asks git for no more than the commit and the viewer when nothing changed, and writes nothing", async () => {
    const reader = new PlanReader();
    const { service } = newService({ bfc: new Bfc({}) }); // there is no bfc to run
    await reader.list(own);
    await reader.plan(own, plans[1].id);
    const state = async () => [await git(own, "for-each-ref"), await git(own, "status", "--porcelain=v2", "--branch"), await git(own, "count-objects", "-v")];
    const before = await state();

    const trace = join(tempDir(), "trace");
    process.env.GIT_TRACE = trace;
    try {
      await reader.list(own);
      await reader.plan(own, plans[1].id);
    } finally {
      delete process.env.GIT_TRACE;
    }
    const started = readFileSync(trace, "utf8").split("\n").flatMap((line) => /built-in: git (\S+)/.exec(line)?.[1] ?? []);
    expect(started.sort()).toEqual(["rev-parse", "rev-parse", "var"]);

    expect(await service.Plans(own)).toEqual(await reader.list(own));
    expect(await service.Plan(own, plans[1].id)).toEqual(await reader.plan(own, plans[1].id));
    expect(await state()).toEqual(before);
  }, 240_000);
});

it("leaves the words about a folder without plans to bfc", async () => {
  const empty = await clone();
  const plain = tempDir();
  const gone = join(plain, "gone");
  mkdirSync(gone);
  rmSync(gone, { recursive: true });
  const { service } = newService({ bfc });
  for (const at of [empty, plain, gone]) {
    const words = await listed(at).then(() => "", (e: Error) => e.message);
    expect(words).not.toBe("");
    await expect(new PlanReader().list(at)).rejects.toBeInstanceOf(NoPlansError);
    // Also when git does not know who the viewer is, whichever it says first.
    process.env.GIT_AUTHOR_NAME = " ";
    try {
      await expect(new PlanReader().plan(at, "bfc-1aaa")).rejects.toBeInstanceOf(NoPlansError);
    } finally {
      delete process.env.GIT_AUTHOR_NAME;
    }
    await expect(service.Plans(at)).rejects.toThrow(words);
  }
}, 240_000);
