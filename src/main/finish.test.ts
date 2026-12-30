import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { load } from "js-yaml";
import { beforeAll, describe, expect, it } from "vitest";
import { tempDir } from "../../test/fake";
import { fakeGitHub, pull } from "../../test/github";
import { blobID } from "../../test/plansRef";
import { recorded } from "../../test/recorded";
import { git, plainEnvironment, planMD } from "../../test/repository";
import { asks, config, draft, head, id, person, short, solo, working as begun } from "../../test/solo";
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
beforeAll(() => plainEnvironment(tempDir()));

const at = "2026-12-01T10:00:00Z";

/** working is a plan that Ben works on, with these checks of its pull requests. */
function working(plan: number, checks: { pr: number; status?: string; more?: string; head?: string; old?: boolean; accepted?: boolean }[] = []) {
  const [blob, root] = [blobID(planMD), `plans/${id(plan)}/`];
  return Object.assign(
    begun(plan),
    ...checks.map(({ pr, status = "met", more = "[]", head: of = head, old = false, accepted = false }, i) => ({
      [`${root}checks/${id(plan, 10 + i)}.md`]: `---\n${person("Ana")}plan: ${id(plan)}\npr: ${pr}\nhead_sha: ${of}\nbase_sha: ${head}\nplan_blob: ${old ? blobID("old") : blob}\ncriteria:\n  AC-1: ${status}\nout_of_scope: ${more}\n---\n\nSaid.\n`,
      ...(accepted && { [`${root}messages/${id(plan, 30 + i)}.md`]: `---\n${person("Ana")}ref: checks/${id(plan, 10 + i)}\n---\n\nFine.\n` }),
    })),
  ) as Record<string, string>;
}

type Files = Record<string, string>;

/** clone is a repository of Ana with these plans. */
const clone = (files: Record<string, string>, settings = config()) => solo([files], settings);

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
  const both = async (key: string, ours: (dir: string, writer: PlanWriter) => Promise<unknown>) => {
    const written = bfcSaid(key);
    const dir = await clone(working(1));
    await ours(dir, app(dir).writer);
    expect(last(dir)).toEqual(written);
    return dir;
  };

  it("of close and done are those of bfc", async () => {
    await both("close", (dir, writer) => writer.close(dir, short(1)));
    await both("close with a reason", (dir, writer) => writer.close(dir, short(1), "No time: \"later\""));
    await both("done", (dir, writer) => writer.done(dir, short(1)));
    const dir = await both("done without a check", (dir, writer) => writer.done(dir, short(1), { skipped: "GitHub is down." }));
    expect(await wholePlan(new PlanReader(), dir, short(1))).toMatchObject({ state: "done", skipped_check: "GitHub is down." });
    for (const write of [app(dir).writer.close(dir, short(1)), app(dir).writer.done(dir, short(1))]) await expect(write).rejects.toThrow("done is final");
  }, 120_000);

  // Every other file that the app writes to a plan.
  it.each<[string, Files, (dir: string, writer: PlanWriter) => Promise<unknown>]>([
    ["submit", draft(1), (dir, w) => w.submit(dir, short(1))],
    ["comment", draft(1), (dir, w) => w.comment(dir, short(1), "plan.md#AC-1", "Yes: \"it\" is #1\n\n- a\n")],
    ["ask", draft(1), (dir, w) => w.say(dir, short(1), { to: ["ben@example.com", "ai"], ref: "intent.md", body: "Which?", options: ["Per user", "Per: \"repository\""], recommended: "Per user" })],
    ["reply", draft(1, { 9: asks("ana@example.com") }), (dir, w) => w.reply(dir, id(1, 9), ["ben@example.com"], "Per user.")],
    ["skip", draft(1, { 9: asks("ana@example.com") }), (dir, w) => w.skip(dir, id(1, 9))],
    ["withdraw", working(1), (dir, w) => w.gate(dir, short(1), "withdraw", "")],
    ["claim", working(1), (dir, w) => w.claim(dir, short(1), "T-2")],
  ])("of %s are those of bfc", async (key, files, ours) => {
    const twoTasks = Object.fromEntries(Object.entries(files).map(([path, text]) => [path, path.endsWith("plan.md") ? text.replace("Add the client.", "Add the client.\n- T-2: Use it.\n  after: none") : text.replaceAll(blobID(planMD), blobID(planMD.replace("Add the client.", "Add the client.\n- T-2: Use it.\n  after: none")))]));
    const written = bfcSaid(key);
    const dir = await clone(twoTasks);
    await ours(dir, app(dir).writer);
    expect(last(dir)).toEqual(written);
  }, 120_000);

  it.each<[string, (dir: string, writer: PlanWriter) => Promise<unknown>]>([
    ["approve", (dir, w) => w.approve(dir, short(1), "Good: go")],
    ["request changes", (dir, w) => w.gate(dir, short(1), "request-changes", "Too big.")],
  ])("of %s by somebody else are those of bfc", async (key, ours) => {
    const files = { ...draft(1), [`plans/${id(1)}/events/${id(1, 2)}.yaml`]: `type: submitted\nplan: ${id(1)}\n${person("Ana")}plan_blob: ${blobID(planMD)}\nrequired_approvals: 1\n` };
    const asBen = async () => {
      const dir = await clone(files);
      await git(dir, "config", "user.name", "Ben");
      await git(dir, "config", "user.email", "ben@example.com");
      return dir;
    };
    const written = bfcSaid(key);
    const dir = await asBen();
    await ours(dir, app(dir).writer);
    expect(last(dir)).toEqual(written);
  }, 120_000);

  it.each([true, false])("of a Handoff say what those of bfc say (done: %s)", async (done) => {
    const byAna = Object.fromEntries(Object.entries(working(1)).map(([path, text]) => [path, text.includes("type: claimed") ? text.replace(person("Ben"), person("Ana")) : text]));
    /** meaning is each file with its front matter as YAML has it: the two write a list in another way. */
    const meaning = (files: string[]) => files.map((file) => {
      const [, path, front, body] = /^(\S+)\n---\n([^]*?)\n---\n([^]*)$/.exec(file) ?? [];
      return path ? [path, load(front), body] : file;
    });
    const written = bfcSaid(`handoff, done ${done}`);
    const dir = await clone(byAna);
    await app(dir).writer.handoff(dir, short(1), "T-1", { note: "Half: of it.\n\nNext.", done, evidence: async () => ({ checks: [], files: [], not_done: done ? ["The logo"] : [], no_checks: done ? "Only a text" : "" }) });
    expect(meaning(last(dir))).toEqual(written);
  }, 120_000);

  it("of a new plan are those of bfc, and its Intent is what was written", async () => {
    const theirs = bfcSaid<string[]>("new");
    const dir = await clone(working(1));
    const { writer, reader } = app(dir);
    const intent = encodeIntent(' Export: "CSV" # 1 ', ["api"], "\r\n## The ask\r\n\r\nžltý\r\n");
    const made = await writer.create(dir, intent);
    const [commit, event, text] = last(dir);
    expect([commit, event]).toEqual(theirs.slice(0, 2));
    expect(text).toBe('plans/ID1/intent.md\n---\ntitle: "Export: \\"CSV\\" # 1"\nlabels: ["api"]\n---\n\n## The ask\n\nžltý\n');
    expect(await reader.plan(dir, made)).toMatchObject({ short_id: made, title: 'Export: "CSV" # 1', state: "draft", labels: ["api"], author: { email: "ana@example.com" }, plan: null });
    expect(made).toMatch(/^bfc-[0-9a-z]{4}$/);
  }, 120_000);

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
  }, 120_000);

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
  }, 120_000);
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
    const theirs = bfcSaid<string[]>("a required check");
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
  }, 120_000);

  it("is refused with the reason when GitHub cannot say, and not asked for where it is not required", async () => {
    const down = { ...fakeGitHub([]), gh: () => Promise.reject(new Error("gh is not installed")) };
    const dir = await clone(files, settings);
    await expect(app(dir, down).finish.done(dir, short(9))).rejects.toThrow(`${short(9)} needs a passing plan check before it is done (check.required), but gh is not installed`);
    writeFileSync(join(dir, ".beforecode", "config.yaml"), config());
    const { finish, state } = app(dir, down);
    await finish.done(dir, short(9));
    expect((await state(9)).state).toBe("done");
  }, 120_000);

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
  }, 120_000);
});

describe("an Acknowledgement", () => {
  const files = Object.assign({}, working(1, [{ pr: 1, status: "not-met" }, { pr: 1, status: "not-met", more: "[A new file.]" }, { pr: 2 }, { pr: 3, status: "cannot-verify" }, { pr: 4, status: "not-met", accepted: true }])) as Record<string, string>;
  const check = (n: number) => id(1, 10 + n);

  it("is that of bfc, and ends what waits", async () => {
    const written = bfcSaid("acknowledge");
    const dir = await clone(files);
    const { writer, reader } = app(dir);
    const inbox = async () => (await new Overview(reader, fakeGitHub([]).gh).inbox(dir)).findings.length;
    expect(await inbox()).toBe(2);
    await writer.acknowledge(dir, check(1), "Good enough.");
    expect(last(dir)).toEqual(written);
    expect(await inbox()).toBe(0);
  }, 120_000);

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
  }, 120_000);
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
  const folder = join(dir, ".git", "beforecode");
  expect(await usageOf(folder, "")).toEqual(bfcSaid("usage"));
  const { log: _log, plan: _plan, ...one } = (bfcSaid("usage of a plan")) as Record<string, unknown>;
  expect(await usageOf(folder, short(1))).toEqual(one);
  expect((await usageOf(join(dir, "nothing"), "")).total.sessions).toBe(0);
  expect(readFileSync(join(folder, "usage.jsonl"), "utf8")).toBe(text);
});
