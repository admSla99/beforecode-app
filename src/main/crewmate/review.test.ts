import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, it } from "vitest";
import { releasedBfc } from "../../../scripts/bfc.mjs";
import { tempDir } from "../../../test/fake";
import { commitPlans } from "../../../test/plansRef";
import { git, newProject, plainEnvironment, planMD, realBfc, runBfc, withoutClaude } from "../../../test/repository";
import type { Ended, Start } from "../agent/session";
import { PlanReader } from "../plans/reader";
import { encodeReview, parseReview, rigorOf, type ReviewFinding } from "../plans/review";
import { ids } from "../plans/ulid";
import { PlanWriter } from "../plans/writer";
import { Tasks } from "../tasks/task";
import { aboutTask } from "./prompts";
import { Reviews } from "./review";

// The Change review on a real branch of a plan. A function takes the place of the model.
const path = releasedBfc();
beforeAll(() => {
  plainEnvironment(tempDir());
  process.env.BFC_WORKTREES = tempDir();
});

interface Hands {
  start: Start;
  ended: Ended;
  use: (tool: string, input?: object) => Promise<string>;
  commit: (file: string, text?: string) => Promise<void>;
}
type Model = (hands: Hands) => Promise<unknown>;
const never = new AbortController().signal;
const blocking = (text: string): Partial<ReviewFinding> => ({ severity: "blocking", file: "pay.go", line: 3, text });
const finds = (...findings: Partial<ReviewFinding>[]): Model => ({ use }) => use("report_review", { summary: "I read it.", findings });
const fixes = (file: string): Model => async ({ use, commit }) => {
  await commit(file);
  await use("report_fixed");
};

async function clone() {
  const { ana: dir, short } = await newProject(path, tempDir());
  const cli = (...args: string[]) => runBfc(path, dir, args);
  const config = join(dir, ".beforecode", "config.yaml");
  withoutClaude(dir);
  writeFileSync(config, readFileSync(config, "utf8").replace(/required_approvals: \d+/, "required_approvals: 0").replace("  command: no-claude\n", "  command: no-claude\n  models: [small, large]\n"));
  await cli("approve", short);
  await cli("push");
  const branch = `${short}-payments`;
  /** Somebody commits on the branch of the plan. */
  const onBranch = async (file: string) => {
    const at = join(tempDir(), "other");
    await git(dir, "worktree", "add", "-q", ...((await git(dir, "branch", "--list", branch)) ? [at, branch] : ["-b", branch, at]));
    writeFileSync(join(at, file), `${file}\n`);
    await git(at, "add", ".");
    await git(at, "commit", "-q", "-m", `Add ${file}`);
    await git(dir, "worktree", "remove", at);
  };
  await onBranch("pay.go");
  const starts: Start[] = [];
  const models: Model[] = [];
  const run = async (start: Start): Promise<Ended> => {
    starts.push(start);
    const use = async (name: string, input: object = {}) => {
      const { content, isError } = (await start.tools.find((one) => one.name === name)!.handler(input as never, {})) as { content: { text: string }[]; isError?: boolean };
      return (isError ? "ERROR " : "") + content[0].text;
    };
    const commit = async (file: string, text = `${file}\n`) => {
      writeFileSync(join(start.dir, file), text);
      await git(start.dir, "add", ".");
      await git(start.dir, "commit", "-q", "-m", `Fix ${file}`);
    };
    const ended: Ended = { reply: "Done.", error: "", stopped: false, session: start.session || `s-${starts.length}`, steps: [], usage: null };
    start.onSession?.(ended.session);
    await models.shift()!({ start, ended, use, commit }).catch((e: Error) => (ended.error = e.message));
    ended.stopped = start.signal.aborted;
    return ended;
  };
  /** A new app: it knows only what is on disk. */
  const app = () => {
    const reader = new PlanReader();
    const writer = new PlanWriter(reader);
    return new Reviews({ bfc: realBfc(), reader, writer, tasks: new Tasks(reader, writer), run });
  };
  const work = (next: Model[], started = "0", signal = never) => {
    models.push(...next);
    return app().work(dir, short, started, signal);
  };
  const reviews = async () => (JSON.parse(await cli("show", short, "--json", "--no-prs")) as { reviews: { round: number; verdict: string; model: string; head_sha: string; findings: object[]; summary: string }[] }).reviews;
  return { dir, short, branch, onBranch, cli, starts, app, work, reviews };
}

describe.concurrent("the Change review", () => {
  it("passes a change that nobody has to fix, and reads it again only when it changed", async ({ expect }) => {
    const { dir, short, branch, onBranch, starts, app, work, reviews } = await clone();
    expect(await app().stands(dir, short, "0")).toEqual({ to: "go" });
    const advice = { severity: "advice" as const, text: "A comment would help." };
    expect(await work([async ({ start, use }) => {
      expect(await use("read_change", { what: "files" })).toMatch(/^ pay\.go \| 1 \+/);
      expect(await use("read_change", { what: "commits" })).toContain("Add pay.go");
      expect(await use("read_change", { what: "diff", path: "pay.go" })).toContain("+pay.go");
      expect(await use("read_change", { what: "diff", path: "gone.go" })).toBe("Nothing.");
      expect(readFileSync(join(start.dir, "pay.go"), "utf8")).toBe("pay.go\n");
      await finds(advice)({ use } as Hands);
    }])).toEqual({ to: "passed" });
    expect(starts[0]).toMatchObject({ mark: `${short}/review`, model: "large" });
    expect("judge" in starts[0]).toBe(false); // no shell, no file
    expect(starts[0].prompt).toContain("A card payment succeeds.");
    expect(starts[0].tools.map((one) => one.name)).toEqual(["read_change", "report_review"]);
    // bfc reads what the app wrote.
    expect(await reviews()).toMatchObject([{ round: 1, verdict: "pass", model: "large", head_sha: await git(dir, "rev-parse", branch), summary: "I read it.", findings: [advice] }]);
    expect(await work([])).toEqual({ to: "passed" });
    expect(existsSync(starts[0].dir)).toBe(false);
    await onBranch("more.go");
    expect(await work([finds()])).toEqual({ to: "passed" });
    expect((await reviews()).map((one) => one.round)).toEqual([1, 1]);
  }, 240_000);

  it("has the blocking findings fixed, and reads what changed since", async ({ expect }) => {
    const { dir, branch, starts, work, reviews } = await clone();
    const before = await git(dir, "status", "--porcelain=v2", "--branch");
    expect(await work([
      finds(blocking("It pays twice."), { severity: "advice", text: "A comment would help." }),
      async (hands) => {
        expect(await hands.use("report_fixed")).toContain("ERROR nothing was reported: no commit");
        expect(await hands.start.judge!("Bash", { command: "git push" }, hands.start.dir)).toContain("sends or loads over the network");
        expect(await hands.use("run_check", { command: "echo pays once" })).toBe("passed\n\npays once");
        await fixes("once.go")(hands);
      },
      async ({ use }) => {
        const since = await use("read_change", { what: "since" });
        expect(since).toContain("Fix once.go");
        expect(since).not.toContain("Add pay.go");
        await finds()({ use } as Hands);
      },
    ])).toEqual({ to: "passed" });
    expect(starts.map((one) => [one.mark.split("/")[1], one.model, one.session])).toEqual([["review", "large", ""], ["review-fix", "small", ""], ["review", "large", ""]]);
    expect(starts[1].prompt).toContain("- pay.go:3: It pays twice.");
    expect(starts[1].prompt).not.toContain("A comment would help.");
    expect(starts[2].prompt).toMatch(/This is round 2[^]*It pays twice\.[^]*passed: echo pays once/);
    expect((await reviews()).map((one) => [one.round, one.verdict])).toEqual([[1, "blocking"], [2, "pass"]]);
    expect(await git(dir, "ls-tree", "--name-only", branch)).toContain("once.go");
    expect(await git(dir, "branch", "--list", "*--review")).toBe("");
    expect(await git(dir, "status", "--porcelain=v2", "--branch")).toBe(before);
  }, 240_000);

  it("waits for a person after 3 fixes, who may allow more", async ({ expect }) => {
    const { dir, short, app, work, reviews } = await clone();
    const rounds = [1, 2, 3].flatMap((n) => [finds(blocking(`Wrong ${n}.`)), fixes(`${n}.go`)]);
    expect(await work([...rounds, finds(blocking("Still wrong."))])).toEqual({ to: "waits", why: "the Change review still finds this after 3 rounds of fixes:\n- pay.go:3: Still wrong." });
    expect(await app().stands(dir, short, "0")).toMatchObject({ to: "waits" });
    const later = ids(Date.now() + 1_000)();
    expect(await work([fixes("4.go"), finds()], later)).toEqual({ to: "passed" });
    expect((await reviews()).map((one) => one.round)).toEqual([1, 2, 3, 4, 5]);
  }, 240_000);

  it("goes on in the middle of a fix, also when it is only the merge that is missing", async ({ expect }) => {
    const { dir, short, branch, starts, app, work, reviews } = await clone();
    const quit = new AbortController();
    expect(await work([finds(blocking("Wrong.")), async ({ start }) => {
      writeFileSync(join(start.dir, "half.go"), "half\n");
      quit.abort();
    }], "0", quit.signal)).toEqual({ to: "stopped" });
    // The branch is checked out when the fix is done.
    expect(await work([async (hands) => {
      expect(readFileSync(join(hands.start.dir, "half.go"), "utf8")).toBe("half\n");
      await git(dir, "switch", "-q", branch);
      await fixes("half.go")(hands);
    }])).toEqual({ to: "waits", why: expect.stringMatching(/^the fixes of the Change review wait: .*Ana has the branch/) });
    expect(starts[2]).toMatchObject({ session: "s-2", prompt: expect.stringContaining("interrupted before the findings were fixed") });
    expect(await reviews()).toHaveLength(1);
    await git(dir, "switch", "-q", "main");
    expect(await app().stands(dir, short, "0")).toEqual({ to: "go" });
    expect(await work([finds()])).toEqual({ to: "passed" });
    expect(starts).toHaveLength(4);
    expect(await git(dir, "ls-tree", "--name-only", branch)).toContain("half.go");
  }, 240_000);

  it("waits for a person without a verdict or a fix, keeps work at the limit, and tries again after an error", async ({ expect }) => {
    const { work, reviews, starts } = await clone();
    const nothing: Model = async () => {};
    expect(await work([nothing, nothing])).toEqual({ to: "waits", why: "the Change review ended without a verdict: the reviewer gave no verdict" });
    expect(await work([])).toMatchObject({ to: "waits" });
    const next = () => ids(Date.now() + 1_000)();
    await expect(work([async () => Promise.reject(new Error("API down"))], next())).rejects.toThrow("the Change review did not go on: API down");
    expect(await work([async ({ ended }) => {
      ended.refused = { by: "usage", resets: 5 };
      throw new Error("You've hit your limit");
    }], next())).toEqual({ to: "limit", resets: 5, message: "You've hit your limit" });
    expect((await reviews()).map((one) => [one.round, one.verdict])).toEqual([[1, "failed"]]);
    expect(await work([finds(blocking("Wrong.")), ({ use }) => use("report_stuck", { text: "It is right." })], next())).toEqual({ to: "waits", why: "the fixes of the Change review are stuck: It is right." });
    const later = ids(Date.now() + 5_000)();
    expect(await work([async (hands) => {
      expect(hands.start.session).not.toBe("");
      await fixes("x.go")(hands);
    }, finds()], later)).toEqual({ to: "passed" });
    expect(starts.at(-1)!.prompt).toContain("This is round 2");
  }, 240_000);

  it("reads the file of bfc, and writes one that bfc reads", async ({ expect }) => {
    const { dir, short, cli, reviews } = await clone();
    const { id } = JSON.parse(await cli("show", short, "--json", "--no-prs")) as { id: string };
    const sha = "a".repeat(40);
    // As core.EncodeChangeReview of admSla99/BeforeCode writes it.
    const theirs = `---\nauthor:\n  name: Ana\n  email: ana@example.com\nat: 2026-12-20T10:00:00Z\nagent: claude-code\nmodel: opus\nround: 2\nverdict: blocking\nhead_sha: ${sha}\nbase_sha: ${sha}\nplan_blob: ${sha}\nfindings:\n  - severity: blocking\n    file: a.go\n    line: 4\n    text: |-\n      Two lines:\n      yes\n  - severity: advice\n    text: "no"\n---\n\nIt is wrong.\n`;
    const read = parseReview("01MB3MJEEJF4FQ5KVQTKWSFY4S", theirs);
    expect(read).toMatchObject({ round: 2, verdict: "blocking", head: sha, summary: "It is wrong.", findings: [{ severity: "blocking", file: "a.go", line: 4, text: "Two lines:\nyes" }, { severity: "advice", file: "", line: 0, text: "no" }] });
    const next = ids(Date.now());
    await commitPlans(dir, { [`plans/${id}/reviews/${next()}.md`]: theirs, [`plans/${id}/reviews/${next()}.md`]: encodeReview(read, Date.parse(read.at) / 1000) }, 1_800_000_000);
    const [one, two] = (await reviews()) as unknown as Record<string, unknown>[];
    expect({ ...two, id: "" }).toEqual({ ...one, id: "" });
    for (const wrong of [theirs.replace("verdict: blocking", "verdict: pass"), theirs.replace("round: 2", "round: 0"), theirs.replace("severity: advice", "severity: low"), "no front matter"]) expect(() => parseReview("x", wrong)).toThrow();
  }, 240_000);

  it("tells a Crewmate the rigor, which the Intent decides before the config", ({ expect }) => {
    const intent = (rigor: string) => `---\ntitle: X\n${rigor}---\nText`;
    expect([rigorOf(intent("rigor: quick\n"), "careful"), rigorOf(intent(""), "careful"), rigorOf(intent(""), ""), rigorOf("broken", "odd")]).toEqual(["quick", "careful", "default", "default"]);
    const plan = { short_id: "bfc-1", title: "X", state: "approved", author: { name: "A", email: "a@b" }, intent: "", plan: planMD, messages: [] } as never;
    const taken = { task: "T-1", text: "Do it.", worktree: { branch: "b--T-1", planBranch: "b" } } as never;
    expect(aboutTask(plan, taken, [], "careful")).toContain("Run all checks of the repository");
    expect(aboutTask(plan, taken, [], "quick")).toContain("Run only the checks that cover your change");
    expect(aboutTask(plan, taken, [], "default")).not.toContain("Rigor");
  });
});
