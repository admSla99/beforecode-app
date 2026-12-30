import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, it } from "vitest";
import { releasedBfc } from "../../../scripts/bfc.mjs";
import { tempDir } from "../../../test/fake";
import { commitPlans } from "../../../test/plansRef";
import { clone as cloneOf, git, newProject, plainEnvironment, planMD, realBfc, runBfc, withoutClaude } from "../../../test/repository";
import type { Ended, Start } from "../agent/session";
import { encodeCheck, matching, parseCheck } from "../plans/check";
import { PlanReader } from "../plans/reader";
import { ids } from "../plans/ulid";
import { PlanWriter } from "../plans/writer";
import { Tasks } from "../tasks/task";
import { Delivery } from "./delivery";

// The pull request and the plan check on a real branch and a bare remote. A
// function takes the place of the model, and another one that of GitHub.
const path = releasedBfc();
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
  const { ana: dir, remote, short } = await newProject(path, parent);
  const cli = (...args: string[]) => runBfc(path, dir, args);
  const config = join(dir, ".beforecode", "config.yaml");
  withoutClaude(dir);
  writeFileSync(config, readFileSync(config, "utf8").replace(/required_approvals: \d+/, "required_approvals: 0") + check);
  await cli("approve", short);
  await cli("push");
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
    return new Delivery({ bfc: realBfc(), reader, writer, tasks: new Tasks(reader, writer), run, gh });
  };
  const work = (next: Model[], started = "0", signal = never) => {
    models.push(...next);
    return app().work(dir, short, started, signal);
  };
  const checks = async () => (JSON.parse(await cli("show", short, "--json", "--no-prs")) as { checks: { pr: number; head_sha: string; criteria: object[]; out_of_scope: string[]; summary: string; stale: boolean }[] }).checks;
  return { parent, dir, remote, short, branch, onBranch, cli, starts, pulls, github, app, work, checks };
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

describe.concurrent("the plan check", () => {
  it("judges each criterion once for a head and a plan.md, and bfc reads it", async ({ expect }) => {
    const { dir, short, branch, onBranch, cli, starts, work, checks } = await clone("\ncheck:\n  required: false\n  run: auto\n");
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
    expect(await cli("doctor").catch((e: { stdout: string }) => e.stdout)).not.toMatch(/broken|cannot be read/);
  }, 240_000);

  it("reads the file of bfc, and writes one that bfc reads", async ({ expect }) => {
    const { dir, short, cli, checks } = await clone();
    const { id } = JSON.parse(await cli("show", short, "--json", "--no-prs")) as { id: string };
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
