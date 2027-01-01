import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, it } from "vitest";
import { tempDir } from "../../../test/fake";
import { commitPlans } from "../../../test/plansRef";
import { clone as cloneOf, git, newProject, plainEnvironment, planMD, withoutClaude } from "../../../test/repository";
import { approve, faults, sync, shown as shownIn } from "../../../test/terminal";
import type { Ended, Start } from "../agent/session";
import { encodeCheck, matching, parseCheck } from "../plans/check";
import { PlanReader } from "../plans/reader";
import { ids } from "../plans/ulid";
import { PlanWriter } from "../plans/writer";
import { Tasks } from "../tasks/task";
import { Delivery } from "./delivery";

// The pull request and the plan check on a real branch and a bare remote. A
// function takes the place of the model, and another one that of GitHub.
beforeAll(() => {
  plainEnvironment(tempDir());
  process.env.BFC_WORKTREES = tempDir();
});

interface Hands {
  start: Start;
  ended: Ended;
  use: (tool: string, input?: object) => Promise<string>;
}
type Model = (hands: Hands) => Promise<unknown>;
interface Pull {
  number: number;
  state: string;
  headRefOid: string;
  title: string;
  body: string;
}
const never = new AbortController().signal;
const writes = (title: string, body = "What it does."): Model => ({ use }) => use("write_pull_request", { title, body });
const judges = (criteria: object): Model => ({ use }) => use("report_check", { criteria, out_of_scope: ["It renames a file."], summary: "1 met." });
const newer = () => ids(Date.now() + 1_000)();

async function clone(check = "") {
  const parent = tempDir();
  const { ana: dir, remote, short } = await newProject(parent);
  const config = join(dir, ".beforecode", "config.yaml");
  withoutClaude(dir);
  writeFileSync(config, readFileSync(config, "utf8").replace(/required_approvals: \d+/, "required_approvals: 0") + check);
  await approve(dir, short);
  await sync(dir);
  const branch = `${short}-payments`;
  const onBranch = async (at: string, file: string) => {
    const tree = join(tempDir(), "other");
    await git(at, "worktree", "add", "-q", ...((await git(at, "branch", "--list", branch)) ? [tree, branch] : ["-b", branch, tree]));
    writeFileSync(join(tree, file), `${file}\n`);
    await git(tree, "add", ".");
    await git(tree, "commit", "-q", "-m", `Add ${file}`);
    await git(at, "worktree", "remove", tree);
  };
  await onBranch(dir, "pay.go");
  const starts: Start[] = [];
  const models: Model[] = [];
  const run = async (start: Start): Promise<Ended> => {
    starts.push(start);
    const use = async (name: string, input: object = {}) => {
      const { content, isError } = (await start.tools.find((one) => one.name === name)!.handler(input as never, {})) as { content: { text: string }[]; isError?: boolean };
      return (isError ? "ERROR " : "") + content[0].text;
    };
    const ended: Ended = { reply: "Done.", error: "", stopped: false, session: start.session || `s-${starts.length}`, steps: [], usage: null };
    await models.shift()!({ start, ended, use }).catch((e: Error) => (ended.error = e.message));
    ended.stopped = start.signal.aborted;
    return ended;
  };
  const pulls: Pull[] = [];
  const github = { fails: "" };
  const gh = async (_dir: string, args: string[], stdin = "") => {
    const value = (name: string) => args[args.indexOf(name) + 1];
    if (args[1] === "list") return JSON.stringify(value("--head") === branch ? [...pulls].reverse() : []);
    if (args[1] === "view") {
      const { state, headRefOid } = pulls.find((one) => String(one.number) === args[2])!;
      return JSON.stringify({ state, headRefOid, baseRefName: "main" });
    }
    if (args[1] !== "create") throw new Error(`gh ${args.join(" ")} is not expected`);
    if (github.fails) throw new Error(github.fails);
    if (pulls.some((one) => one.state === "OPEN")) throw new Error("a pull request already exists");
    pulls.push({ number: pulls.length + 7, state: "OPEN", headRefOid: await git(remote, "rev-parse", branch), title: value("--title"), body: stdin });
    return `https://github.com/ana/shop/pull/${pulls.at(-1)!.number}\n`;
  };
  /** A new app: it knows only what is on disk, and GitHub. */
  const app = () => {
    const reader = new PlanReader();
    const writer = new PlanWriter(reader);
    return new Delivery({ reader, writer, tasks: new Tasks(reader, writer), run, gh });
  };
  const work = (next: Model[], started = "0", signal = never) => {
    models.push(...next);
    return app().work(dir, short, started, signal);
  };
  const checks = async () => (await shownIn(dir, short)).checks;
  return { parent, dir, remote, short, branch, onBranch, starts, models, pulls, github, app, work, checks };
}

describe.concurrent("the pull request", () => {
  it("is opened once, for the branch that the app pushed", async ({ expect }) => {
    const { dir, remote, short, branch, onBranch, starts, pulls, work } = await clone();
    expect(await work([async ({ start, use }) => {
      expect(await git(remote, "rev-parse", branch)).toBe(await git(dir, "rev-parse", branch));
      expect(await use("read_change", { what: "diff" })).toContain("+pay.go");
      expect(await use("write_pull_request", { title: "a\nb", body: "x" })).toContain("ERROR the title is one line");
      expect("judge" in start).toBe(false);
      await writes("Pay by card")({ use } as Hands);
    }])).toEqual({ to: "passed" });
    expect(starts[0]).toMatchObject({ mark: `${short}/pull-request`, prompt: expect.stringContaining("A card payment succeeds.") });
    expect(pulls).toMatchObject([{ title: "Pay by card", body: `What it does.\n\nPlan: ${short}\n` }]);
    expect(existsSync(starts[0].dir)).toBe(false);
    // Again, and after more work: the same one, with the new commits.
    await onBranch(dir, "more.go");
    expect(await work([])).toEqual({ to: "passed" });
    expect([pulls.length, await git(remote, "rev-parse", branch)]).toEqual([1, await git(dir, "rev-parse", branch)]);
    // One that is merged as it stands needs no other.
    Object.assign(pulls[0], { state: "MERGED", headRefOid: await git(dir, "rev-parse", branch) });
    expect(await work([])).toEqual({ to: "passed" });
  }, 240_000);

  it("keeps its text when GitHub fails, and a closed one stays closed until a person starts again", async ({ expect }) => {
    const { dir, short, pulls, github, app, work } = await clone();
    github.fails = "gh is not logged in";
    await expect(work([writes("Pay")])).rejects.toThrow("not logged in");
    github.fails = "";
    expect(await work([])).toEqual({ to: "passed" });
    pulls[0].state = "CLOSED";
    const waits = { to: "waits", why: `the pull request #7 of ${short}-payments was closed; reopen it, or start the plan again for a new one` };
    expect(await work([])).toEqual(waits);
    expect(await app().stands(dir, short, "0")).toEqual(waits);
    const later = newer();
    expect(await app().stands(dir, short, later)).toEqual({ to: "go" });
    expect(await work([writes("Again")], later)).toEqual({ to: "passed" });
    expect(pulls.map((one) => one.title)).toEqual(["Pay", "Again"]);
  }, 240_000);

  it("never forces the push", async ({ expect }) => {
    const { parent, dir, remote, branch, onBranch, pulls, work } = await clone();
    await work([writes("Pay")]);
    const ben = await cloneOf(remote, parent, "Ben");
    await git(ben, "branch", "-q", branch, `origin/${branch}`);
    await onBranch(ben, "ben.go");
    await git(ben, "push", "-q", "origin", branch);
    const theirs = await git(remote, "rev-parse", branch);
    await onBranch(dir, "mine.go");
    expect(await work([])).toEqual({ to: "waits", why: expect.stringMatching(new RegExp(`^origin did not take ${branch}: \\[rejected\\]`)) });
    expect([await git(remote, "rev-parse", branch), pulls.length]).toEqual([theirs, 1]);
  }, 240_000);

  it("is not pushed in local mode, waits without a text, and goes on after a stop", async ({ expect }) => {
    const { dir, remote, short, starts, pulls, work } = await clone();
    const quit = new AbortController();
    expect(await work([async () => quit.abort()], "0", quit.signal)).toEqual({ to: "stopped" });
    const nothing: Model = async () => {};
    expect(await work([nothing, nothing])).toEqual({ to: "waits", why: "the text of the pull request ended without a result" });
    expect(starts.map((one) => one.session)).toEqual(["", "s-1", "s-1"]);
    await expect(work([async () => Promise.reject(new Error("API down"))], newer())).rejects.toThrow("API down");
    const config = join(dir, ".beforecode", "config.yaml");
    writeFileSync(config, readFileSync(config, "utf8").replace("enabled: true", "enabled: false"));
    await git(remote, "update-ref", "-d", `refs/heads/${short}-payments`);
    expect(await work([], newer())).toEqual({ to: "passed" });
    expect([pulls, await git(remote, "branch", "--list", `${short}*`)]).toEqual([[], ""]);
  }, 240_000);
});

/** opened is a pull request that somebody pushed from another clone. push adds a commit to it, which the first clone does not get. */
async function opened({ parent, remote, branch, pulls }: Awaited<ReturnType<typeof clone>>) {
  const ben = await cloneOf(remote, parent, "Ben");
  await git(ben, "switch", "-q", "-c", branch);
  const push = async (...files: string[]) => {
    for (const file of files) writeFileSync(join(ben, file), `${file}\n`);
    await git(ben, "add", ".");
    await git(ben, "commit", "-q", "-m", `Add ${files.join(", ")}`);
    await git(ben, "push", "-q", "--force", "origin", `HEAD:refs/pull/7/head`);
    const head = await git(ben, "rev-parse", "HEAD");
    if (pulls.length) pulls[0].headRefOid = head;
    else pulls.push({ number: 7, state: "OPEN", headRefOid: head, title: "", body: "" });
    return head;
  };
  return { ben, push };
}

describe.concurrent("a plan check by hand", () => {
  it("judges the head on GitHub, and touches neither the branches nor the files of the clone", async ({ expect }) => {
    const all = await clone(); // check.run is manual
    const { dir, short, branch, starts, app, checks } = all;
    const { ben, push } = await opened(all);
    await push("theirs.go");
    // The base went on, the clone has another state of the branch, and files nobody committed.
    await git(ben, "switch", "-q", "main");
    await git(ben, "commit", "-q", "--allow-empty", "-m", "Later");
    await git(ben, "push", "-q", "origin", "main");
    await git(ben, "switch", "-q", branch);
    const head = await push("newest.go");
    writeFileSync(join(dir, "half.md"), "half\n");
    writeFileSync(join(dir, "staged.md"), "staged\n");
    await git(dir, "add", "staged.md");
    const state = async () => [await git(dir, "for-each-ref", "refs/heads", "refs/remotes", "refs/tags"), await git(dir, "symbolic-ref", "HEAD"), await git(dir, "status", "--porcelain"), await git(dir, "worktree", "list"), existsSync(join(dir, ".git", "FETCH_HEAD"))];
    const before = await state();
    all.models.push(async ({ start, use }) => {
      expect([existsSync(join(start.dir, "newest.go")), existsSync(join(start.dir, "pay.go"))]).toEqual([true, false]);
      const diff = await use("read_change", { what: "diff" });
      expect([diff.includes("+theirs.go"), diff.includes("+newest.go"), diff.includes("pay.go")]).toEqual([true, true, false]);
      await judges({ "AC-1": "not-met" })({ use } as Hands);
    });
    expect(await app().checkPull(dir, short, 7, never)).toEqual({ to: "checked" });
    expect(starts).toMatchObject([{ mark: `${short}/plan-check`, foreign: true }]);
    expect("judge" in starts[0]).toBe(false);
    expect(await checks()).toMatchObject([{ pr: 7, head_sha: head, base_sha: await git(dir, "rev-parse", "main"), criteria: [{ id: "AC-1", status: "not-met" }], out_of_scope: ["It renames a file."], stale: false }]);
    expect(await state()).toEqual(before);
    expect(existsSync(starts[0].dir)).toBe(false);
    expect(await faults(dir)).toEqual([]);
    // The same head once more needs no session, a newer one does.
    expect(await app().checkPull(dir, short, 7, never)).toEqual({ to: "checked" });
    const next = await push("more.go");
    all.models.push(judges({ "AC-1": "met" }));
    await app().checkPull(dir, short, 7, never);
    expect([starts.length, (await checks())[0].head_sha]).toEqual([2, next]);
  }, 240_000);

  it("runs no hook of the developer, which would work on the files of a stranger", async ({ expect }) => {
    const all = await clone();
    const { dir, short, app, parent } = all;
    const { ben, push } = await opened(all);
    const ran = join(parent, "ran");
    writeFileSync(join(ben, "setup.sh"), `touch '${ran.replaceAll("\\", "/")}'\n`);
    await push("x.go");
    // Such as one that installs the packages after each checkout.
    const hook = join(dir, ".git", "hooks", "post-checkout");
    mkdirSync(join(dir, ".git", "hooks"), { recursive: true });
    writeFileSync(hook, "#!/bin/sh\n[ ! -f setup.sh ] || sh setup.sh\n");
    chmodSync(hook, 0o755);
    all.models.push(judges({ "AC-1": "met" }));
    expect(await app().checkPull(dir, short, 7, never)).toEqual({ to: "checked" });
    expect(existsSync(ran)).toBe(false);
  }, 240_000);

  it("says why there is no result, begins anew then, and goes on after a limit", async ({ expect }) => {
    const all = await clone();
    const { dir, short, starts, models, pulls, app, checks } = all;
    const { push } = await opened(all);
    await push("x.go");
    const nothing: Model = async () => {};
    const check = () => app().checkPull(dir, short, 7, never);
    models.push(nothing, nothing);
    await expect(check()).rejects.toThrow("the plan check ended without a result");
    models.push(async () => Promise.reject(new Error("API down")));
    await expect(check()).rejects.toThrow("API down");
    models.push(async ({ ended }) => void Object.assign(ended, { error: "limit reached", refused: { by: "usage", resets: 5 } }));
    expect(await check()).toEqual({ to: "limit", resets: 5, message: "limit reached" });
    expect(existsSync(starts[3].dir)).toBe(false);
    models.push(judges({ "AC-1": "met" }));
    expect(await check()).toEqual({ to: "checked" });
    expect(starts.map((one) => one.session)).toEqual(["", "s-1", "", "", "s-4"]);
    expect(await checks()).toHaveLength(1);
    pulls[0].headRefOid = "b".repeat(40);
    await expect(check()).rejects.toThrow("origin does not have bbbbbbb, the head of pull request #7");
    pulls[0].state = "MERGED";
    await expect(check()).rejects.toThrow("pull request #7 is not open any more");
  }, 240_000);
});

describe.concurrent("the plan check", () => {
  it("judges each criterion once for a head and a plan.md, and bfc reads it", async ({ expect }) => {
    const { dir, short, branch, onBranch, starts, work, checks } = await clone("\ncheck:\n  required: false\n  run: auto\n");
    expect(await work([writes("Pay"), async ({ use }) => {
      expect(await use("report_check", { criteria: { "AC-2": "met" }, summary: "x" })).toBe("ERROR AC-2 is not an acceptance criterion of plan.md\nAC-1 of plan.md has no result");
      await judges({ "AC-1": "not-met" })({ use } as Hands);
    }])).toEqual({ to: "passed" });
    expect(starts[1]).toMatchObject({ mark: `${short}/plan-check`, session: "" });
    const head = await git(dir, "rev-parse", branch);
    expect(await checks()).toMatchObject([{ pr: 7, head_sha: head, criteria: [{ id: "AC-1", status: "not-met" }], out_of_scope: ["It renames a file."], summary: "1 met.", stale: false }]);
    expect(await work([])).toEqual({ to: "passed" });
    await onBranch(dir, "more.go");
    expect(await work([judges({ "AC-1": "met" })])).toEqual({ to: "passed" });
    expect(starts).toHaveLength(3);
    expect((await checks())[0].criteria).toEqual([{ id: "AC-1", status: "met" }]); // bfc shows the newest
    expect(await faults(dir)).toEqual([]);
  }, 240_000);

  it("reads the file of bfc, and writes one that bfc reads", async ({ expect }) => {
    const { dir, short, checks } = await clone();
    const { id } = await shownIn(dir, short);
    const sha = "a".repeat(40);
    // As core.EncodeCheck of admSla99/BeforeCode writes it.
    const theirs = `---\nauthor:\n  name: Ana\n  email: ana@example.com\nat: 2026-12-20T10:00:00Z\nagent: claude-code\nplan: ${id}\npr: 3\nhead_sha: ${sha}\nbase_sha: ${sha}\nplan_blob: ${sha}\ncriteria:\n  AC-2: met\n  AC-1: cannot-verify\nout_of_scope:\n  - 'It says: no.'\n---\n\nOne met.\n`;
    const read = parseCheck(id, "01MB3MJEEJF4FQ5KVQTKWSFY4S", theirs);
    expect(read).toMatchObject({ pr: 3, head: sha, criteria: { "AC-2": "met", "AC-1": "cannot-verify" }, outOfScope: ["It says: no."], summary: "One met." });
    const next = ids(Date.now());
    const put = (text: string) => commitPlans(dir, { [`plans/${id}/checks/${next()}.md`]: text }, 1_800_000_000);
    await put(theirs);
    const [one] = await checks();
    await put(encodeCheck(id, read, Date.parse("2026-12-20T10:00:00Z") / 1000));
    expect((await checks()).map((two) => ({ ...two, id: "" }))).toEqual([{ ...one, id: "" }]);
    for (const wrong of [theirs.replace("AC-2: met", "AC-2: maybe"), theirs.replace("pr: 3", "pr: 0"), theirs.replace(id, "01MB3MJEEJF4FQ5KVQTKWSFY4S"), "x"]) expect(() => parseCheck(id, "x", wrong)).toThrow();
    expect(Object.keys(matching(planMD.replace("- AC-1:", "- AC-2: B.\n- AC-1:"), { "AC-1": "met", "AC-2": "met" }))).toEqual(["AC-2", "AC-1"]);
  }, 240_000);
});
