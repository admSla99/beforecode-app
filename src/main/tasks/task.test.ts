import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { beforeAll, describe, it } from "vitest";
import { releasedBfc } from "../../../scripts/bfc.mjs";
import { tempDir, waitFor } from "../../../test/fake";
import { inOurWords } from "../../../test/recorded";
import { clone, git, newProject, plainEnvironment, planMD, runBfc } from "../../../test/repository";
import { PlanReader } from "../plans/reader";
import { PlanWriter } from "../plans/writer";
import { endOf, record, run } from "./evidence";
import { Tasks, type Taken } from "./task";

// What surrounds a Task, on real plans and beside the released bfc.
const bfc = releasedBfc();
beforeAll(() => {
  plainEnvironment(tempDir());
  process.env.BFC_WORKTREES = tempDir();
});

const plan = planMD.replace("- T-1: Add the client.\n", "- T-1: Add the client.\n- T-2: Add the page,\n  in two lines.\n- T-3: Write it down.\n");

/** approved is Ana's clone with an approved plan, Payments, which the remote has. */
async function approved() {
  const parent = tempDir();
  const { ana, remote, short } = await newProject(bfc, parent, plan);
  await runBfc(bfc, ana, ["submit", short]);
  await runBfc(bfc, ana, ["push"]);
  const ben = await clone(remote, parent, "Ben");
  await runBfc(bfc, ben, ["bootstrap"]);
  await runBfc(bfc, ben, ["approve", short]);
  await runBfc(bfc, ben, ["push"]);
  await runBfc(bfc, ana, ["pull"]);
  return { ana, ben, short };
}

function app(now?: () => number) {
  const reader = new PlanReader();
  const writer = new PlanWriter(reader, now);
  return { reader, writer, tasks: new Tasks(reader, writer) };
}

interface Shown {
  state: string;
  tasks: { id: string; state: string; holder?: { email: string }; handoff?: string }[];
  handoffs: { id: string; task: string; done: boolean; note: string; model?: string; evidence?: object }[];
  messages: { id: string; body: string; to: string[]; options?: string[] }[];
}
const shown = async (dir: string, id: string) => JSON.parse(await runBfc(bfc, dir, ["show", id, "--json", "--no-prs"])) as Shown;
const words = (call: Promise<unknown>) => call.then(() => "", (e: Error & { stderr?: string }) => (e.stderr ?? e.message).trim().replace(/^Error: /, ""));
const never = new AbortController().signal;
const check = (dir: string, command: string, rejects = false, timeout = 60_000, signal = never) => run({ dir, command, rejects, signal, timeout });

/** work commits a file in the worktree of the Task, and records a check of it. */
async function work({ worktree, evidence, claim }: Taken, file: string, text = `${file}\n`) {
  writeFileSync(join(worktree.path, file), text);
  await git(worktree.path, "add", ".");
  await git(worktree.path, "commit", "-q", "-m", `Add ${file}`);
  await record(evidence, claim, await check(worktree.path, `cat ${file}`));
}

/** own is what the developer has checked out. */
const own = (dir: string) => Promise.all([git(dir, "status", "--porcelain=v2", "--branch"), git(dir, "ls-files", "--stage"), git(dir, "rev-parse", "HEAD")]);

describe.concurrent("a Task", () => {
  it("is claimed, checked, merged and completed, and bfc reads it all", async ({ expect }) => {
    const { ana, ben, short } = await approved();
    const before = await own(ana);
    const { tasks } = app();
    const one = await tasks.take(ana, short, "T-1", "claude-code");
    expect(one).toMatchObject({ shortID: short, task: "T-1", text: "Add the client." });
    // AC-4: where bfc puts it, and on its branch.
    const listed = JSON.parse(await runBfc(bfc, ana, ["worktree", "list", "--json"])) as { path: string; task: string; branch: string }[];
    expect(listed.map((w) => [w.path, w.task, w.branch])).toEqual([[one.worktree.path.replaceAll("\\", "/"), "T-1", `${short}-payments--T-1`]]);
    await runBfc(bfc, ben, ["pull"]);
    expect((await shown(ben, short)).tasks[0]).toMatchObject({ state: "claimed", holder: { email: "ana@example.com" } });

    await work(one, "client.go");
    await record(one.evidence, one.claim, await check(one.worktree.path, "echo 'fails: yes'; exit 3", true));
    writeFileSync(join(one.evidence, "page.png"), "png");
    expect(await tasks.finish(one, { note: "Added it.\r\n\r\nNext: the page.", unchecked: ["It is fast"], notDone: ["The logo"], model: "opus", agent: "claude-code" })).toEqual({ to: "merged" });

    expect(await git(ana, "log", "--format=%s", `main..${short}-payments`)).toBe("Add client.go");
    expect(existsSync(one.worktree.path)).toBe(false);
    expect(await git(ana, "branch", "--list", "*--T-1")).toBe("");
    // AC-6: nothing of the developer moved.
    expect(await own(ana)).toEqual(before);
    await runBfc(bfc, ben, ["pull"]);
    const { state, tasks: after, handoffs } = await shown(ben, short);
    expect([state, after[0].state]).toEqual(["in-progress", "completed"]);
    expect(handoffs).toHaveLength(1);
    expect(handoffs[0]).toMatchObject({
      task: "T-1", done: true, model: "opus", note: "Added it.\n\nNext: the page.",
      evidence: {
        checks: [
          { command: "cat client.go", result: "passed", rejects: false, output: "client.go" },
          { command: "echo 'fails: yes'; exit 3", result: "passed", rejects: true, output: "fails: yes" },
          { command: "It is fast", result: "unchecked", rejects: false, output: "" },
        ],
        not_done: ["The logo"],
        files: [{ name: "page.png", sha256: expect.stringMatching(/^[0-9a-f]{64}$/) }],
      },
    });
    expect(await runBfc(bfc, ana, ["doctor"]).catch((e: { stdout: string }) => e.stdout)).not.toMatch(/FAIL|skipped events +[1-9]|broken/);
  }, 240_000);

  it("goes to the clone whose Claim came first", async ({ expect }) => {
    const { ana, ben, short } = await approved();
    // Ben claims without a push; his Claim is older when Ana's sync brings it.
    const behind = app(() => Date.now() - 600_000);
    const plan = (await behind.reader.plan(ben, short)).id;
    await behind.writer.claim(ben, plan, "T-1");
    const { writer, tasks } = app();
    const claim = await writer.claim(ana, short, "T-1");
    await runBfc(bfc, ben, ["push"]);
    // What take does once its own Claim is written.
    await runBfc(bfc, ana, ["pull"]);
    expect(await words(tasks.held(ana, short, "T-1", claim))).toBe(`T-1 of ${short} went to ben@example.com, whose Claim came first`);
    expect(await words(tasks.take(ana, short, "T-1"))).toContain("is held by ben@example.com");
  }, 240_000);

  it("is refused where bfc refuses it, in its words", async ({ expect }) => {
    const { ana, ben, short } = await approved();
    const { writer } = app();
    const draft = (await runBfc(bfc, ana, ["new", "--no-edit", "Draft"])).split(/\s+/)[0];
    const claim = async (dir: string, id: string, task: string) => expect(await words(writer.claim(dir, id, task))).toBe(inOurWords(await words(runBfc(bfc, dir, ["claim", id, task]))));
    const handoff = async (dir: string, id: string, task: string) => expect(await words(writer.handoff(dir, id, task, { note: "x", done: false }))).toBe(inOurWords(await words(runBfc(bfc, dir, ["handoff", id, task, "-m", "x"]))));
    await claim(ana, draft, "T-1");
    await claim(ana, short, "T-9");
    await handoff(ana, short, "T-9");
    await handoff(ana, short, "T-1");
    await runBfc(bfc, ana, ["claim", short, "T-1"]);
    await runBfc(bfc, ben, ["pull"]);
    await claim(ben, short, "T-1");
    await handoff(ben, short, "T-1");
    await runBfc(bfc, ana, ["handoff", short, "T-1", "--done", "--no-checks", "Text only", "-m", "Done."]);
    await claim(ana, short, "T-1");
    await handoff(ana, short, "T-1");
    expect(await words(writer.handoff(ana, short, "T-1", { note: "x", done: true }))).toContain("is completed");
  }, 240_000);

  it("goes on in its worktree after it was released, with the Question that blocks it", async ({ expect }) => {
    const { ana, short } = await approved();
    const { tasks } = app();
    const first = await tasks.take(ana, short, "T-2");
    await work(first, "page.go");
    writeFileSync(join(first.worktree.path, "open.txt"), "not committed\n");
    await tasks.release(first, { note: "Which color?", agent: "claude-code", question: { body: "Which color?", options: ["Red", "Blue"], recommended: "Red" } });
    const { tasks: all, handoffs, messages } = await shown(ana, short);
    expect(all[1].state).toBe("paused");
    expect(messages).toMatchObject([{ body: "Which color?", to: ["ana@example.com"], options: ["Red", "Blue"] }]);
    expect(handoffs[0].note).toBe(`Which color?\n\n## Questions\n${messages[0].id}`);
    // bfc sees that it is Blocked: it is not among the Tasks to take.
    expect((JSON.parse(await runBfc(bfc, ana, ["ready", "--json"])) as { task: string }[]).map((t) => t.task)).toEqual(["T-1", "T-3"]);

    const again = await tasks.take(ana, short, "T-2");
    expect(again.worktree).toEqual(first.worktree);
    expect(readFileSync(join(again.worktree.path, "open.txt"), "utf8")).toBe("not committed\n");
    // The reading of the first Claim does not count for the second one.
    rmSync(join(again.worktree.path, "open.txt"));
    expect(await tasks.finish(again, { note: "Done." })).toEqual({ to: "left", why: expect.stringContaining("no check was run") });
    expect(await tasks.finish(again, { note: "Done.", noChecks: "Only a text" })).toEqual({ to: "merged" });
    expect((await shown(ana, short)).handoffs.at(-1)!.evidence).toEqual({ no_checks: "Only a text" });
  }, 240_000);

  it("is not merged while something is missing", async ({ expect }) => {
    const { ana, short } = await approved();
    const { tasks } = app();
    const [one, two, three] = [await tasks.take(ana, short, "T-1"), await tasks.take(ana, short, "T-2"), await tasks.take(ana, short, "T-3")];
    const tip = () => git(ana, "rev-parse", `${short}-payments`);
    const start = await tip();
    expect(await tasks.finish(one, { note: "Done.", noChecks: "x" })).toEqual({ to: "left", why: expect.stringContaining("no commit") });
    writeFileSync(join(one.worktree.path, "same.txt"), "one\n");
    expect(await tasks.finish(one, { note: "Done.", noChecks: "x" })).toEqual({ to: "left", why: expect.stringContaining("uncommitted changes") });
    await work(one, "same.txt", "one\n");
    await work(two, "same.txt", "two\n");
    await work(three, "other.txt");
    expect(await tasks.finish(one, { note: " " })).toMatchObject({ to: "left" });
    expect(await tip()).toBe(start);

    expect(await tasks.finish(one, { note: "Done." })).toEqual({ to: "merged" });
    const merged = await tip();
    expect(await tasks.finish(two, { note: "Done." })).toEqual({ to: "conflict", files: ["same.txt"] });
    expect(await tip()).toBe(merged);
    expect((await shown(ana, short)).tasks[1].state).toBe("claimed");

    // The branch of the plan is checked out: the Task is completed, its merge waits.
    await git(ana, "switch", "-q", `${short}-payments`);
    const before = await own(ana);
    expect(await tasks.finish(three, { note: "Done." })).toMatchObject({ to: "held", by: expect.stringMatching(/Ana$/) });
    expect(await own(ana)).toEqual(before);
    expect((await shown(ana, short)).tasks[2].state).toBe("completed");
    await git(ana, "switch", "-q", "main");
    expect(await tasks.mergeLate(three)).toEqual({ to: "merged" });
    expect(await git(ana, "log", "--first-parent", "--format=%s", `${start}..${short}-payments`)).toBe("Merge T-3 of " + short + ": Write it down.\nAdd same.txt");
    expect(existsSync(three.worktree.path)).toBe(false);
  }, 240_000);

  it("takes the branch of the plan that is there, also one of the remote", async ({ expect }) => {
    const { ana, ben, short } = await approved();
    await git(ben, "switch", "-q", "-c", `feature/${short}-mine`, "origin/main");
    await git(ben, "commit", "-q", "--allow-empty", "-m", "By Ben");
    await git(ben, "push", "-q", "origin", "HEAD");
    await git(ana, "fetch", "-q");
    const { worktree } = await app().tasks.take(ana, short, "T-1");
    expect(worktree.planBranch).toBe(`feature/${short}-mine`);
    expect(await git(worktree.path, "log", "-1", "--format=%s")).toBe("By Ben");
    await git(ana, "branch", `other-${short}`);
    expect(await words(app().tasks.take(ana, short, "T-2"))).toContain("several branches carry");
  }, 240_000);
});

describe.concurrent("AC-5, AC-8: a check", () => {
  it("has its result from the exit status", async ({ expect }) => {
    const dir = tempDir();
    expect(await check(dir, "echo out; echo err >&2 | cat")).toMatchObject({ command: "echo out; echo err >&2 | cat", result: "passed", rejects: false });
    expect((await check(dir, "echo a && exit 2")).result).toBe("failed");
    expect((await check(dir, "exit 2", true)).result).toBe("passed");
    expect((await check(dir, "true", true)).result).toBe("failed");
    writeFileSync(join(dir, "x.sh"), "#!/bin/sh\necho 'made here'\n");
    chmodSync(join(dir, "x.sh"), 0o755);
    expect((await check(dir, "./x.sh | tr a-z A-Z")).output).toBe("MADE HERE");
  }, 60_000);

  it("keeps the end of the output", ({ expect }) => {
    expect(endOf("a\r\nb\n\n")).toBe("a\nb");
    expect(endOf(Array.from({ length: 100 }, (_, i) => i).join("\n")).split("\n")).toEqual(Array.from({ length: 40 }, (_, i) => String(60 + i)));
    const long = endOf("ž".repeat(5000) + "a");
    expect([Buffer.byteLength(long) <= 4096, long.endsWith("ža"), long.includes("\ufffd")]).toEqual([true, true, false]);
  });

  it("ends with all that it started, and leaves no reading", async ({ expect }) => {
    const dir = tempDir();
    mkdirSync(join(dir, "alive"));
    const command = "(while true; do date +%s%N > alive/now; sleep 0.1; done) & wait";
    const read = () => (existsSync(join(dir, "alive", "now")) ? readFileSync(join(dir, "alive", "now"), "utf8") : "");
    const beats = async () => {
      await sleep(1000);
      const before = read();
      await sleep(1000);
      return read() !== before;
    };
    const stop = new AbortController();
    const stopped = words(check(dir, command, false, 60_000, stop.signal));
    // It beats, however slow the computer is; an empty file is one that it writes now.
    let first = "";
    await waitFor(() => (first ||= read()) && read() && read() !== first, 30_000);
    stop.abort();
    expect(await stopped).toBe("the check was stopped");
    expect(await beats()).toBe(false);
    expect(await words(check(dir, command, false, 500))).toBe("the check took longer than 0.5s and was stopped");
    expect(await beats()).toBe(false);
  }, 60_000);
});
