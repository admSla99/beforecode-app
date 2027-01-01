import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, it, vi, type TestContext } from "vitest";
import { tempDir } from "../../test/fake";
import { fakeGitHub, pull } from "../../test/github";
import { clone as cloneOf, git, newProject, plainEnvironment, withoutClaude } from "../../test/repository";
import { newService } from "../../test/service";
import { approve, by, edit, joined, shown, sync } from "../../test/terminal";
import type { Ended, Start } from "./agent/session";

// The plan checks as the window asks for them, in a real clone with a remote.
// Functions take the place of GitHub and of the model.
beforeAll(() => {
  plainEnvironment(tempDir());
  process.env.BFC_WORKTREES = tempDir();
});

const until = (check: () => unknown) => vi.waitUntil(check, { timeout: 30_000, interval: 50 });

async function clone(test: TestContext, work = 3_600_000) {
  const parent = tempDir();
  const { ana: dir, remote, short } = await newProject(parent);
  const config = join(dir, ".beforecode", "config.yaml");
  withoutClaude(dir);
  writeFileSync(config, readFileSync(config, "utf8").replace(/required_approvals: \d+/, "required_approvals: 0") + "\nrigor: quick\n");
  await approve(dir, short);
  await by().claim(dir, short, "T-1");
  await sync(dir);
  const ben = await cloneOf(remote, parent, "Ben");
  await joined(ben);
  /** push gives the pull request a new head, which this clone does not have. */
  const push = async (number: number) => {
    await git(ben, "commit", "-q", "--allow-empty", "-m", `For #${number}`);
    await git(ben, "push", "-q", "--force", "origin", `HEAD:refs/pull/${number}/head`);
    return git(ben, "rev-parse", "HEAD");
  };
  // Somebody opened #7 by hand: only its text names the plan.
  const github = fakeGitHub([{ ...pull(7, "OPEN", "cards", `Plan: ${short}`), headRefOid: await push(7) }, pull(8, "OPEN", "other"), pull(6, "CLOSED", `${short}-old`)]);
  const gh: typeof github.gh = async (at, args) => {
    if (args[1] !== "view") return github.gh(at, args);
    const { state, headRefOid } = github.pulls.find((one) => String(one.number) === args[2])!;
    return JSON.stringify({ state, headRefOid, baseRefName: "main" });
  };
  let answer: (use: (tool: string, input: object) => Promise<unknown>, start: Start) => Promise<unknown> = async () => {};
  const session = async (start: Start): Promise<Ended> => {
    const ended: Ended = { reply: "", error: "", stopped: false, session: "s", steps: [], usage: null };
    await answer((tool, input) => start.tools.find((one) => one.name === tool)!.handler(input as never, {}) as Promise<unknown>, start).catch((e: Error) => (ended.error = e.message));
    return ended;
  };
  const { service, sent } = newService({ said: null, crew: "app", gh, session, timing: { work }, room: async () => ({ idle: 64, available: 2 ** 40, installed: 2 ** 40 }) }, test.onTestFinished);
  const read = () => service.PlanChecks(dir, short);
  return { dir, ben, short, github, push, service, sent, read, model: (next: typeof answer) => (answer = next) };
}

it.concurrent("checks a pull request that the app did not open, under check.run: manual, and shares the result", async (test) => {
  const { expect } = test;
  const { dir, ben, short, github, push, service, sent, read, model } = await clone(test);
  const none = { pr: 7, state: "open", check: null, start: true, running: null, error: "" };
  expect(await read()).toEqual({ short_id: short, unread: "", pulls: [none] });

  let go = () => {};
  const passed = new Promise<void>((resolve) => (go = resolve));
  test.onTestFinished(() => go()); // the service waits for its session
  model(async (use) => {
    await passed;
    await use("report_check", { criteria: { "AC-1": "cannot-verify" }, out_of_scope: ["It renames a file."], summary: "One." });
  });
  await service.StartCheck(dir, short, 7);
  expect((await read()).pulls).toEqual([{ ...none, start: false, running: { waits: "" } }]);
  expect(service.RunningTurns()).toEqual([`the plan check of ${short}`]);
  await expect(service.StartCheck(dir, short, 7)).rejects.toThrow("under way already");
  const told = sent.checks.length;
  expect(sent.checks).toContainEqual({ repository: dir });
  go();
  await until(() => sent.checks.length > told && sent.sync.length);
  const head = github.pulls[0].headRefOid;
  const [{ check, ...rest }] = (await read()).pulls;
  expect(rest).toEqual({ pr: 7, state: "open", start: false, running: null, error: "" });
  expect(check).toEqual({ id: expect.any(String), at: expect.any(String), head, stale: "", findings: [{ criterion: "", out_of_scope: "It renames a file." }], unverified: ["AC-1"], summary: "One.", acknowledged: null });
  expect(Math.abs(Date.now() - Date.parse(check!.at))).toBeLessThan(120_000);
  await sync(ben);
  expect((await shown(ben, short)).checks).toMatchObject([{ pr: 7, head_sha: head }]);
  await expect(service.StartCheck(dir, short, 7)).rejects.toThrow("has a plan check of its head and the present plan.md already");

  await service.AcceptFindings(dir, check!.id, "We rename it on purpose.");
  expect((await read()).pulls[0].check!.acknowledged).toEqual({ author: { name: "Ana", email: "ana@example.com" }, at: expect.any(String), reason: "We rename it on purpose." });

  // A newer head makes it stale, and a failure says why.
  github.pulls[0].headRefOid = await push(7);
  model(async () => Promise.reject(new Error("API down")));
  await service.StartCheck(dir, short, 7);
  await until(async () => (await read()).pulls[0].error);
  expect((await read()).pulls).toMatchObject([{ start: true, running: null, error: "API down", check: { stale: `the pull request is at ${github.pulls[0].headRefOid.slice(0, 7)} now` } }]);
  // A colleague checks it meanwhile: the failure here says nothing any more.
  const plan = (await service.Plan(dir, short)).id;
  const planBlob = await git(dir, "rev-parse", `refs/beforecode/plans:plans/${plan}/plan.md`);
  await by().check(dir, short, { agent: "claude-code", pr: 7, head: github.pulls[0].headRefOid, base: "a".repeat(40), planBlob, criteria: { "AC-1": "met" }, outOfScope: [], summary: "1 met." });
  expect((await read()).pulls).toMatchObject([{ start: false, error: "", check: { stale: "" } }]);
}, 240_000);

it.concurrent("does not trust the window, and starts nothing that it cannot read or judge", async (test) => {
  const { expect } = test;
  const { dir, short, github, service, read } = await clone(test);
  const start = (pr: number) => service.StartCheck(dir, short, pr);
  for (const pr of [8, 9, 0, -1]) await expect(start(pr)).rejects.toThrow(`#${pr} is no pull request of ${short}`);
  await expect(start(6)).rejects.toThrow("pull request #6 is closed; only an open one is checked");
  github.pulls[0].state = "MERGED";
  await expect(start(7)).rejects.toThrow("pull request #7 is merged; only an open one is checked");

  const pr = 7;
  const plan = (await service.Plan(dir, short)).id;
  const blob = await git(dir, "rev-parse", `refs/beforecode/plans:plans/${plan}/plan.md`);
  await by().check(dir, short, { agent: "claude-code", pr, head: github.pulls[0].headRefOid, base: "a".repeat(40), planBlob: blob, criteria: { "AC-1": "met" }, outOfScope: [], summary: "1 met." });
  expect((await read()).pulls).toMatchObject([{ pr, state: "merged", start: false, check: { stale: "", findings: [], unverified: [] } }]);
  // Without GitHub the checks stay, and nothing is offered.
  const broken = newService({ said: null, crew: "app" }, test.onTestFinished).service;
  expect(await broken.PlanChecks(dir, short)).toMatchObject({ unread: "gh is not there in the tests", pulls: [{ pr, state: "", start: false, check: { summary: "1 met." } }] });
  await expect(broken.StartCheck(dir, short, pr)).rejects.toThrow("the pull requests could not be read: gh is not there");

  // A draft is not worked on: GitHub is not asked, and the check is one of an older plan.md.
  await by().gate(dir, short, "withdraw", "");
  const text = await git(dir, "show", `refs/beforecode/plans:plans/${plan}/plan.md`);
  await edit(dir, short, `${text.replace("Stripe.", "Adyen.")}\n`);
  const asked = github.asked.length;
  expect((await read()).pulls).toMatchObject([{ pr, state: "", start: false, check: { stale: "plan.md changed since" } }]);
  await expect(start(pr)).rejects.toThrow(`${short} is draft; only the pull request of an approved or in-progress plan is checked`);
  expect(github.asked.length).toBe(asked);
}, 240_000);

it.concurrent("says in the work that the pull request waits for it, and that it waits at the limit", async (test) => {
  const { expect } = test;
  const { dir, short, service, sent, read, model } = await clone(test, 200);
  await by().handoff(dir, short, "T-1", { note: "Done.", done: true, evidence: async () => ({ checks: [], not_done: [], files: [], no_checks: "Text only" }) });
  await service.OpenRepository(dir);
  let go = () => {};
  const passed = new Promise<void>((resolve) => (go = resolve));
  test.onTestFinished(() => go()); // the service waits for its session
  model(async () => {
    await passed;
    throw new Error("limit");
  });
  const { runner } = service as unknown as { runner: { options: { delivery: { checkPull: (...args: unknown[]) => Promise<unknown> } } } };
  const { delivery } = runner.options;
  const check = delivery.checkPull.bind(delivery);
  delivery.checkPull = (...args) => check(...args).catch(() => ({ to: "limit", resets: 0, message: "You've hit your limit" }));
  await service.StartCheck(dir, short, 7);
  await service.StartWork(dir, short);
  const phase = async () => (await service.Work(dir)).plans[0].phase;
  await until(async () => (await phase())?.name === "reviewing");
  expect(await phase()).toEqual({ name: "reviewing", message: "The pull request waits for the plan check that was started by hand.", waits_on: [], start: false });
  go();
  await until(async () => (await read()).pulls[0].running?.waits.includes("You've hit your limit"));
  await until(() => sent.crew.at(-1)?.limit);
  expect(sent.crew.at(-1)!.limit!.waiting).toContain(`${short}/plan-check`);
}, 240_000);
