import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { releasedBfc } from "../../scripts/bfc.mjs";
import { tempDir } from "../../test/fake";
import { fakeGh, fakeGitHub, pull } from "../../test/github";
import { blobID, commitPlans } from "../../test/plansRef";
import { recorded } from "../../test/recorded";
import { git, plainEnvironment, planMD, runBfc } from "../../test/repository";
import { Finish } from "./finish";
import { usageOf } from "./firstmate/usage";
import { wholePlan } from "./firstmate/whole";
import { Overview } from "./overview";
import { encodeIntent } from "./plans/format";
import { PlanReader } from "./plans/reader";
import { PlanWriter } from "./plans/writer";
import { Pulls } from "./pulls";

// Issue #43: new plans, close and done, against what bfc 0.12.0 wrote and said.
const bfcSaid = recorded("finish");
const bfc = (dir: string, ...args: string[]) => runBfc(releasedBfc(), dir, args);
beforeAll(() => plainEnvironment(tempDir()));

const at = "2026-12-01T10:00:00Z";
const head = "a".repeat(40);
const person = (name: string) => `author:\n  name: ${name}\n  email: ${name.toLowerCase()}@example.com\nat: ${at}\n`;
const config = (more = "") => `version: 13\napproval:\n  required_approvals: 1\nsync:\n  enabled: false\n${more}`;
/** id is a ULID that a test names by a number. */
const id = (plan: number, n = 0) => `01KB${String(plan).padStart(6, "0")}00000000000${String(n).padStart(5, "0")}`;
const short = (plan: number) => `bfc-p${String(plan).padStart(3, "0")}`;

/** working is a plan of Ana that Ben approved and works on, with these checks of its pull requests. */
function working(plan: number, checks: { pr: number; status?: string; more?: string; head?: string; old?: boolean; accepted?: boolean }[] = []) {
  const [blob, root] = [blobID(planMD), `plans/${id(plan)}/`];
  const event = (n: number, type: string, by: string, more = "") => ({ [`${root}events/${id(plan, n)}.yaml`]: `type: ${type}\nplan: ${id(plan)}\n${person(by)}${more}` });
  return Object.assign(
    { [`${root}intent.md`]: `---\ntitle: Plan ${plan}\nlabels: []\n---\n\nText.\n`, [`${root}plan.md`]: planMD },
    event(1, "created", "Ana", `short_id: ${short(plan)}\n`),
    event(2, "submitted", "Ana", `plan_blob: ${blob}\nrequired_approvals: 1\n`),
    event(3, "approved", "Ben", `plan_blob: ${blob}\n`),
    event(4, "claimed", "Ben", "task: T-1\n"),
    ...checks.map(({ pr, status = "met", more = "[]", head: of = head, old = false, accepted = false }, i) => ({
      [`${root}checks/${id(plan, 10 + i)}.md`]: `---\n${person("Ana")}plan: ${id(plan)}\npr: ${pr}\nhead_sha: ${of}\nbase_sha: ${head}\nplan_blob: ${old ? blobID("old") : blob}\ncriteria:\n  AC-1: ${status}\nout_of_scope: ${more}\n---\n\nSaid.\n`,
      ...(accepted && { [`${root}messages/${id(plan, 30 + i)}.md`]: `---\n${person("Ana")}ref: checks/${id(plan, 10 + i)}\n---\n\nFine.\n` }),
    })),
  ) as Record<string, string>;
}

/** clone is a repository of Ana with these plans. */
async function clone(files: Record<string, string>, settings = config()) {
  const dir = tempDir();
  await git(dir, "init", "-q", "-b", "main");
  await git(dir, "config", "user.name", "Ana");
  await git(dir, "config", "user.email", "ana@example.com");
  mkdirSync(join(dir, ".beforecode"));
  writeFileSync(join(dir, ".beforecode", "config.yaml"), settings);
  await commitPlans(dir, { "format-version": "2\n", ...files }, 1_763_500_000, true);
  return dir;
}

function app(dir: string, pulls = fakeGitHub([])) {
  const reader = new PlanReader();
  const writer = new PlanWriter(reader);
  return { writer, reader, finish: new Finish({ reader, writer, pulls: new Pulls(reader, pulls.gh) }), state: async (n: number) => (await reader.read(dir)).plans.get(id(n))!.status };
}

/** last is what the last commit of the plans added or changed, without the IDs and the times that differ each time. */
function last(dir: string): string[] {
  const run = (...args: string[]) => execFileSync("git", args, { cwd: dir }).toString();
  const names = new Map<string, string>();
  const name = (text: string) =>
    text
      .replace(/\b[0-7][0-9A-HJKMNP-TV-Z]{25}\b/g, (one) => names.get(one) ?? (names.set(one, `ID${names.size + 1}`), names.get(one)!))
      .replace(/^(short_id: |.*bfc \w+ )bfc-\w+/gm, "$1bfc-short")
      .replace(/^at: .*$/gm, "at: now");
  const paths = run("diff-tree", "--root", "--no-commit-id", "-r", "--name-only", "refs/beforecode/plans").trim().split("\n");
  return [name(run("log", "-1", "--format=%an <%ae>|%s", "refs/beforecode/plans").trim()).replace(/(bfc-short).*$/, "$1"), ...paths.map((path) => `${name(path)}\n${name(run("show", `refs/beforecode/plans:${path}`))}`)];
}

describe("the Events", () => {
  const both = async (key: string, theirs: (dir: string) => Promise<unknown>, ours: (dir: string, writer: PlanWriter) => Promise<unknown>) => {
    const written = await bfcSaid(key, async () => {
      const dir = await clone(working(1));
      await theirs(dir);
      return last(dir);
    });
    const dir = await clone(working(1));
    await ours(dir, app(dir).writer);
    expect(last(dir)).toEqual(written);
    return dir;
  };

  it("of close and done are those of bfc", async () => {
    await both("close", (dir) => bfc(dir, "close", short(1)), (dir, writer) => writer.close(dir, short(1)));
    await both("close with a reason", (dir) => bfc(dir, "close", short(1), "-m", "No time: \"later\""), (dir, writer) => writer.close(dir, short(1), "No time: \"later\""));
    await both("done", (dir) => bfc(dir, "done", short(1), "--yes"), (dir, writer) => writer.done(dir, short(1)));
    const dir = await both("done without a check", (dir) => bfc(dir, "done", short(1), "--yes", "--skip-check", "GitHub is down."), (dir, writer) => writer.done(dir, short(1), { skipped: "GitHub is down." }));
    expect(await wholePlan(new PlanReader(), dir, short(1))).toMatchObject({ state: "done", skipped_check: "GitHub is down." });
    for (const write of [app(dir).writer.close(dir, short(1)), app(dir).writer.done(dir, short(1))]) await expect(write).rejects.toThrow("done is final");
  });

  it("of a new plan are those of bfc, and its Intent is what was written", async () => {
    const theirs = await bfcSaid("new", async () => {
      const dir = await clone(working(1));
      await bfc(dir, "new", "--no-edit", "Export");
      return last(dir);
    });
    const dir = await clone(working(1));
    const { writer, reader } = app(dir);
    const intent = encodeIntent(' Export: "CSV" # 1 ', ["api"], "\r\n## The ask\r\n\r\nžltý\r\n");
    const made = await writer.create(dir, intent);
    const [commit, event, text] = last(dir);
    expect([commit, event]).toEqual(theirs.slice(0, 2));
    expect(text).toBe('plans/ID1/intent.md\n---\ntitle: "Export: \\"CSV\\" # 1"\nlabels: ["api"]\n---\n\n## The ask\n\nžltý\n');
    expect(await reader.plan(dir, made)).toMatchObject({ short_id: made, title: 'Export: "CSV" # 1', state: "draft", labels: ["api"], author: { email: "ana@example.com" }, plan: null });
    expect(made).toMatch(/^bfc-[0-9a-z]{4}$/);
  });

  it("are not written for an Intent that is not allowed, or that somebody changed", async () => {
    const dir = await clone(working(1));
    const { writer, reader } = app(dir);
    const tip = await git(dir, "rev-parse", "refs/beforecode/plans");
    await expect(writer.create(dir, encodeIntent("", [], "x"))).rejects.toThrow("title must be one line");
    await expect(writer.create(dir, encodeIntent("X", ["Not Lower"], "x"))).rejects.toThrow("a label must use only");
    await expect(writer.saveIntent(dir, short(1), encodeIntent("X", [], "x"), working(1)[`plans/${id(1)}/intent.md`])).rejects.toThrow("is in-progress; the Intent is written on a draft");
    expect(await git(dir, "rev-parse", "refs/beforecode/plans")).toBe(tip);
    const made = await writer.create(dir, encodeIntent("X", [], "x"));
    await writer.saveIntent(dir, made, encodeIntent("Y", [], "x"), encodeIntent("X", [], "x"));
    await expect(writer.saveIntent(dir, made, encodeIntent("Z", [], "x"), encodeIntent("X", [], "x"))).rejects.toThrow("somebody changed the Intent");
    expect((await reader.plan(dir, made)).title).toBe("Y");
  });

  it("are for people: an app that an agent started writes none", async () => {
    const dir = await clone(working(1), config("done:\n  on_merge: auto\n"));
    const { writer, finish, state } = app(dir, fakeGitHub([pull(7, "MERGED", `${short(1)}-x`)]));
    process.env.CLAUDECODE = "1";
    try {
      await expect(writer.close(dir, short(1))).rejects.toThrow("this action is for a person");
      await expect(finish.done(dir, short(1))).rejects.toThrow("this action is for a person");
      expect(await finish.merged(dir)).toBe(false);
    } finally {
      delete process.env.CLAUDECODE;
    }
    expect((await state(1)).state).toBe("in-progress");
  });
});

describe("a required plan check", () => {
  const settings = config("check:\n  required: true\ndone:\n  on_merge: auto\n");
  const files = Object.assign({},
    working(1),
    working(2, [{ pr: 2, old: true, head: "b".repeat(40), status: "not-met", more: "[A new file., Another.]" }]),
    working(3, [{ pr: 3, status: "cannot-verify" }]),
    working(4, [{ pr: 4, status: "not-met", accepted: true }, { pr: 40 }]),
    working(5, [{ pr: 5 }, { pr: 5, status: "not-met" }]),
    working(6, [{ pr: 6, status: "not-met" }, { pr: 6, head: head.slice(0, 9) }]),
    working(7), // its pull request was closed
    working(8), // it has none
    working(9, [{ pr: 9 }]),
  ) as Record<string, string>;
  const pulls = [...[1, 2, 3, 4, 5, 6].map((n) => pull(n, "MERGED", `${short(n)}-x`)), pull(40, "OPEN", `${short(4)}-y`), pull(41, "OPEN", `${short(4)}-z`), pull(7, "CLOSED", `${short(7)}-x`), pull(9, "MERGED", `${short(9)}-x`), pull(90, "OPEN", `${short(9)}-y`)];
  const all = [1, 2, 3, 4, 5, 6, 7, 8, 9];

  it("keeps a plan from done with the words of bfc", async () => {
    const theirs = await bfcSaid("a required check", async () => {
      const dir = await clone(files, settings);
      fakeGh(tempDir(), pulls);
      const said: string[] = [];
      for (const n of all) said.push(await bfc(dir, "done", short(n), "--yes").then(() => "", (e: Error) => /Error: ([^]*)/.exec(e.message)![1]));
      return said;
    });
    const dir = await clone(files, settings);
    const { finish, state } = app(dir, fakeGitHub(pulls));
    const ours: string[] = [];
    for (const n of all) ours.push(await finish.done(dir, short(n)).then(() => "", (e: Error) => e.message));
    // bfc says at the end what to run in a terminal.
    expect(ours).toEqual(theirs.map((one) => one.split("\nAsk Claude Code")[0].trimEnd()));
    expect(ours.map((one) => one.split("\n").length - 1)).toEqual([1, 3, 1, 1, 1, 0, 0, 0, 1]);
    for (const n of all) expect((await state(n)).state, short(n)).toBe(ours[n - 1] ? "in-progress" : "done");

    await finish.done(dir, short(1), "Checked by hand.");
    expect(await state(1)).toMatchObject({ state: "done", mergedPRs: [] });
    expect((await state(1)).skippedCheck).not.toBe("");
  });

  it("is refused with the reason when GitHub cannot say, and not asked for where it is not required", async () => {
    const down = { ...fakeGitHub([]), gh: () => Promise.reject(new Error("gh is not installed")) };
    const dir = await clone(files, settings);
    await expect(app(dir, down).finish.done(dir, short(9))).rejects.toThrow(`${short(9)} needs a passing plan check before it is done (check.required), but gh is not installed`);
    writeFileSync(join(dir, ".beforecode", "config.yaml"), config());
    const { finish, state } = app(dir, down);
    await finish.done(dir, short(9));
    expect((await state(9)).state).toBe("done");
  });

  it("also holds for a done after the merge, which names the pull requests", async () => {
    const dir = await clone(files, settings);
    const { finish, state } = app(dir, fakeGitHub(pulls));
    expect(await finish.merged(dir)).toBe(true);
    const states = await Promise.all(all.map(async (n) => (await state(n)).state));
    expect(states.map((one, i) => (one === "done" ? all[i] : 0)).filter(Boolean)).toEqual([6]);
    expect(await state(6)).toMatchObject({ mergedPRs: [6], skippedCheck: "" });
    expect(last(dir).at(-1)).toContain("merged_prs: [6]");
    expect(await finish.merged(dir)).toBe(false);

    // Without the requirement every merge counts, but none while another pull request is open.
    writeFileSync(join(dir, ".beforecode", "config.yaml"), config("done:\n  on_merge: auto\n"));
    expect(await finish.merged(dir)).toBe(true);
    expect((await Promise.all(all.map(async (n) => (await state(n)).state))).map((one) => one === "done")).toEqual([true, true, true, false, true, true, false, false, false]);
    writeFileSync(join(dir, ".beforecode", "config.yaml"), config());
    pulls.push(pull(8, "MERGED", `${short(8)}-x`));
    expect(await finish.merged(dir)).toBe(false);
  });
});

describe("an Acknowledgement", () => {
  const files = Object.assign({}, working(1, [{ pr: 1, status: "not-met" }, { pr: 1, status: "not-met", more: "[A new file.]" }, { pr: 2 }, { pr: 3, status: "cannot-verify" }, { pr: 4, status: "not-met", accepted: true }])) as Record<string, string>;
  const check = (n: number) => id(1, 10 + n);

  it("is that of bfc, and ends what waits", async () => {
    const written = await bfcSaid("acknowledge", async () => {
      const dir = await clone(files);
      await bfc(dir, "acknowledge", check(1), "-m", "Good enough.");
      return last(dir);
    });
    const dir = await clone(files);
    const { writer, reader } = app(dir);
    const inbox = async () => (await new Overview(reader, fakeGitHub([]).gh).inbox(dir)).findings.length;
    expect(await inbox()).toBe(2);
    await writer.acknowledge(dir, check(1), "Good enough.");
    expect(last(dir)).toEqual(written);
    expect(await inbox()).toBe(0);
  });

  it("needs a reason, the plan author, and something to accept in the newest check", async () => {
    const dir = await clone(files);
    const { writer } = app(dir);
    const refused = async (n: number, reason = "Fine.") => writer.acknowledge(dir, check(n), reason).then(() => "", (e: Error) => e.message);
    expect(await refused(1, " ")).toBe("give the reason");
    expect(await refused(0)).toContain("a newer check");
    expect(await refused(2)).toContain("nothing to accept");
    expect(await refused(4)).toContain("already accepted");
    expect(await writer.acknowledge(dir, id(9), "x").catch((e: Error) => e.message)).toContain("no plan check");
    process.env.CLAUDECODE = "1";
    expect(await refused(1).finally(() => delete process.env.CLAUDECODE)).toContain("this action is for a person");
    await git(dir, "config", "user.email", "ben@example.com");
    expect(await refused(1)).toBe(`only the plan author (ana@example.com) can accept what a check of ${short(1)} found`);
    await git(dir, "config", "user.email", "ana@example.com");
    expect(await refused(3)).toBe("");
    await writer.close(dir, short(1));
    expect(await refused(1)).toContain("closed is final");
  });
});

it("sums the usage log as bfc usage does", async () => {
  const model = (cost: number, input = 10) => ({ model: "opus", input, cache_read: 2, cache_write: 3, output: 4, cost_usd: cost });
  const lines = [
    { id: "1", at, role: "task", plan: "bfc-p001", task: "T-1", duration_ms: 5, reported: true, models: [model(1.5), model(0.25)] },
    { id: "2", at, role: "firstmate", duration_ms: 5, reported: true, models: [model(2)] },
    { id: "3", at, role: "task", plan: "bfc-p002", duration_ms: 5, reported: false },
    { id: "1", at, role: "task", plan: "bfc-p001", duration_ms: 5, reported: true, models: [model(9)] },
  ];
  const text = `${lines.map((line) => JSON.stringify(line)).join("\n")}\n{"id": "4", "ro`;
  const dir = await clone(working(1));
  mkdirSync(join(dir, ".git", "beforecode"), { recursive: true });
  writeFileSync(join(dir, ".git", "beforecode", "usage.jsonl"), text);
  const said = async (...args: string[]) => JSON.parse(await bfc(dir, "usage", ...args, "--json")) as object;
  const folder = join(dir, ".git", "beforecode");
  expect(await usageOf(folder, "")).toEqual(await bfcSaid("usage", () => said()));
  const { log: _log, plan: _plan, ...one } = (await bfcSaid("usage of a plan", () => said(short(1)))) as Record<string, unknown>;
  expect(await usageOf(folder, short(1))).toEqual(one);
  expect((await usageOf(join(dir, "nothing"), "")).total.sessions).toBe(0);
  expect(readFileSync(join(folder, "usage.jsonl"), "utf8")).toBe(text);
});
