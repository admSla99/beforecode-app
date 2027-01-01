import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, it, vi } from "vitest";
import { tempDir } from "../../../test/fake";
import { clone as cloneOf, git, newProject, plainEnvironment, planMD, withoutClaude } from "../../../test/repository";
import { approve, by, joined, personal, sync, plan as newPlan, shown as shownIn } from "../../../test/terminal";
import { readLimits } from "../agent/role";
import type { Ended, Start } from "../agent/session";
import { Crew } from "../crewmate/crewmate";
import { Questions } from "../crewmate/question";
import { Delivery } from "../crewmate/delivery";
import { Reviews } from "../crewmate/review";
import { PlanReader } from "../plans/reader";
import { syncPlans } from "../plans/sync";
import { PlanWriter } from "../plans/writer";
import { Tasks } from "../tasks/task";
import { Runner } from "./runner";

// The Runner on real plans, with real Crewmates. A function takes the place of
// the model. A new app() is the app after a restart: it knows only what is on disk.
beforeAll(() => {
  plainEnvironment(tempDir());
  process.env.BFC_WORKTREES = tempDir();
});

interface Hands {
  start: Start;
  ended: Ended;
  use: (tool: string, input?: object) => Promise<string>;
  /** Commits a file, checks it and reports the Task done. */
  finish: (file?: string) => Promise<void>;
}
type Model = (hands: Hands) => Promise<unknown>;

const planOf = (tasks: string) => planMD.replace("- T-1: Add the client.\n", tasks);

/** until waits for something that is seen from outside, on a computer that does much else. */
const until = (check: () => unknown) => vi.waitUntil(check, { timeout: 60_000, interval: 50 });

/** gate is a promise that somebody opens. */
function gate() {
  let open = () => {};
  const passed = new Promise<void>((resolve) => (open = resolve));
  return { open, passed };
}

/** project is a clone with an approved plan of these Tasks. Its rigor is quick, unless a test is about the review. */
async function project(tasks: string, rigor = "quick") {
  const parent = tempDir();
  const { ana: dir, remote, short } = await newProject(parent, planOf(tasks));
  const config = join(dir, ".beforecode", "config.yaml");
  writeFileSync(config, readFileSync(config, "utf8").replace(/required_approvals: \d+/, "required_approvals: 0"));
  withoutClaude(dir);
  writeFileSync(config, `${readFileSync(config, "utf8")}\nrigor: ${rigor}\n`);
  await approve(dir, short);
  await sync(dir);
  /** What the model does, by the mark of the session: <Short ID>/T-<n>. Without one it finishes the Task. */
  const models = new Map<string, Model[]>();
  const does = (task: string, ...next: Model[]) => models.set(task.includes("/") ? task : `${short}/${task}`, next);
  const starts: Start[] = [];
  const delivered: string[] = [];
  const run = async (start: Start): Promise<Ended> => {
    starts.push(start);
    const session = start.session || `s-${starts.length}`;
    start.onSession?.(session);
    const use = async (name: string, input: object = {}) => {
      const { content, isError } = (await start.tools.find((one) => one.name === name)!.handler(input as never, {})) as { content: { text: string }[]; isError?: boolean };
      if (isError) throw new Error(content[0].text);
      return content[0].text;
    };
    const finish = async (file = `${start.mark.split("/")[1]}.txt`) => {
      writeFileSync(join(start.dir, file), `${start.mark}\n`);
      await git(start.dir, "add", ".");
      await git(start.dir, "commit", "-q", "-m", `Add ${file}`);
      await use("run_check", { command: `cat ${file}` });
      await use("report_done", { note: "Did it." });
    };
    const ended: Ended = { reply: "Done.", error: "", stopped: false, session, steps: [], usage: null };
    // A stopped session ends whatever the model waits for.
    const stopped = new Promise<void>((resolve) => (start.signal.aborted ? resolve() : start.signal.addEventListener("abort", () => resolve())));
    if (start.mark.endsWith("/pull-request")) {
      // Every plan that is finished gets here; the tests of delivery.ts are about it.
      starts.pop();
      delivered.push(start.mark);
      await use("write_pull_request", { title: "It", body: "Text." });
      return { reply: "", error: "", stopped: false, session, steps: [], usage: null };
    }
    const model = models.get(start.mark.startsWith("crew/") ? `${short}/question` : start.mark)?.shift() ?? (({ finish }: Hands) => finish());
    await Promise.race([stopped, model({ start, ended, use, finish }).catch((e: Error) => (ended.error = e.message))]);
    ended.stopped = start.signal.aborted;
    return ended;
  };
  const pulls: string[] = [];
  const gh = async (_dir: string, args: string[]) => {
    if (args[1] === "view") return JSON.stringify({ state: "OPEN", headRefOid: await git(remote, "rev-parse", "refs/pull/1/head"), baseRefName: "main" });
    if (args[1] === "list") return JSON.stringify(pulls.filter((branch) => args.includes(branch)).map(() => ({ number: 1, state: "OPEN", headRefOid: "" })));
    pulls.push(args[args.indexOf("--head") + 1]);
    return "https://github.com/ana/shop/pull/1\n";
  };
  const remembered: string[][] = [];
  /** An error would show: only a test that says so tries again. */
  const limitFile = join(parent, "limit.json");
  const plenty = async () => ({ idle: 64, available: 2 ** 40, installed: 2 ** 40 });
  let changes = 0;
  const app = (retry = 3_600_000, help = false, room = plenty) => {
    const reader = new PlanReader();
    const writer = new PlanWriter(reader);
    const tasks = new Tasks(reader, writer);
    const runner: Runner = new Runner({ reader, tasks, crew: new Crew({ reader, writer, tasks, run }), questions: new Questions({ reader, run }), reviews: new Reviews({ reader, writer, tasks, run }), delivery: new Delivery({ reader, writer, tasks, run, gh }), remember: (dirs) => remembered.push(dirs), onChecks: () => void changes++, help, room, limitFile, autoResume: async (at) => (await readLimits(at)).autoResume, tick: 3_600_000, retry: { first: retry, last: retry } });
    return { reader, writer, tasks, runner };
  };
  const shown = (id = short) => shownIn(dir, id);
  const states = async (id = short) => (await shown(id)).tasks.map((task) => task.state);
  /** ended waits until the app works on no plan any more. */
  const ended = (runner: Runner) =>
    until(async () => !(await runner.doing(dir)).length).catch(async (e: Error) => {
      throw new Error(`${e.message} It still works on ${JSON.stringify(await runner.doing(dir))}`);
    });
  const marks = () => starts.map((start) => start.mark);
  const files = (branch: string) => git(dir, "ls-tree", "--name-only", branch).then((all) => all.split("\n").filter((file) => file.endsWith(".txt")));
  return { parent, dir, remote, short, does, starts, marks, app, shown, states, ended, files, remembered, delivered, pulls, changes: () => changes };
}

it("keeps the last limit when several are refused at once", async ({ expect }) => {
  const limitFile = join(tempDir(), "limit.json");
  const runner = new Runner({ limitFile } as ConstructorParameters<typeof Runner>[0]);
  const { setLimit } = runner as unknown as { setLimit(limit: object | null): Promise<void> };
  const all = Array.from({ length: 30 }, (_, at) => setLimit.call(runner, at % 7 === 3 ? null : { at, resets: 0, message: "x" }));
  await Promise.all(all);
  expect(JSON.parse(readFileSync(limitFile, "utf8"))).toMatchObject({ at: 29 });
});

it("says of one moment why a Task waits, also when it is given back during the look", async ({ expect }) => {
  const { dir, short, app } = await project("- T-1: Client.\n");
  const { runner, tasks, reader } = app();
  const taken = await tasks.take(dir, short, "T-1");
  // The look has read the plan with the Claim, and asks for the Crewmate then.
  const { crew } = (runner as unknown as { options: { crew: Crew } }).options;
  const state = crew.state.bind(crew);
  let given = false;
  crew.state = async (...args) => {
    if (!given) {
      given = true;
      await tasks.release(taken, { note: "Not mine.", agent: "claude-code" });
      await reader.read(dir);
    }
    return state(...args);
  };
  const started = vi.spyOn(crew, "work").mockResolvedValue({ to: "stopped" });
  await runner.start(dir, short);
  expect((await runner.doing(dir))[0].waits).toEqual({ "T-1": "its Crewmate gave it back; start the plan again to go on" });
  expect(started).not.toHaveBeenCalled();
  await runner.close();
}, 240_000);

describe.concurrent("the Runner", () => {
  it("works independent Tasks of two plans at once, and the others after them", async ({ expect }) => {
    const { dir, short, does, app, marks, starts, ended, files, states, remembered } = await project("- T-1: Client.\n- T-2: Page.\n  after: none\n- T-3: Both.\n  after: T-1, T-2\n");
    const second = await newPlan(dir, "Refunds", planOf("- T-1: Refund.\n"));
    await approve(dir, second);
    const before = await Promise.all([git(dir, "status", "--porcelain=v2", "--branch"), git(dir, "rev-parse", "HEAD")]);
    const all = gate();
    const waits: Model = async ({ finish }) => {
      await all.passed;
      await finish();
    };
    does("T-1", waits);
    does("T-2", waits);
    does(`${second}/T-1`, waits);
    does("T-3", async ({ start, finish }) => {
      expect([existsSync(join(start.dir, "T-1.txt")), existsSync(join(start.dir, "T-2.txt"))]).toEqual([true, true]);
      await finish();
    });
    const { runner } = app();
    await Promise.all([runner.start(dir, short), runner.start(dir, second)]);
    await until(() => starts.length === 3);
    expect(marks().sort()).toEqual([`${second}/T-1`, `${short}/T-1`, `${short}/T-2`].sort());
    expect((await runner.doing(dir)).find((one) => one.shortID === short)).toEqual({ shortID: short, working: ["T-1", "T-2"], waits: {}, queued: {} });
    all.open();
    await ended(runner);
    expect(marks().slice(3)).toEqual([`${short}/T-3`]);
    expect([await states(), await states(second)]).toEqual([["completed", "completed", "completed"], ["completed"]]);
    expect(await files(`${short}-payments`)).toEqual(["T-1.txt", "T-2.txt", "T-3.txt"]);
    expect(await files(`${second}-refunds`)).toEqual(["T-1.txt"]);
    expect(await Promise.all([git(dir, "status", "--porcelain=v2", "--branch"), git(dir, "rev-parse", "HEAD")])).toEqual(before);
    expect([remembered[0], remembered.at(-1)]).toEqual([[dir], []]);
    expect(existsSync(join(dir, ".git", "beforecode", "crew", short, "plan.json"))).toBe(false);
    await runner.close();
  }, 240_000);

  it("goes on around a Task that was given back, and with it after an answer or a new start", async ({ expect }) => {
    const { dir, short, does, app, marks, starts, ended, shown, states } = await project("- T-1: Client.\n- T-2: Page.\n  after: none\n- T-3: Docs.\n  after: none\n");
    does("T-1", ({ use }) => use("report_stuck", { text: "The server does not start." }));
    does("T-2", ({ use }) => use("report_decision", { question: "Which color?" }));
    const first = app().runner;
    await first.start(dir, short);
    await until(async () => (await states()).join() === "paused,paused,completed");
    await until(async () => !(await first.doing(dir))[0].working.length && Object.keys((await first.doing(dir))[0].waits).length === 2);
    expect((await first.doing(dir))[0].waits).toEqual({ "T-1": "its Crewmate gave it back; start the plan again to go on", "T-2": "its Question to the plan author is open" });
    await expect(first.say(dir, short, "T-2", "Blue.", "developer")).rejects.toThrow("is Blocked: it waits for the answer to its Question");
    await expect(first.say(dir, short, "T-3", "Longer.", "developer")).rejects.toThrow("a different wish is an edit of the plan");
    await first.close();

    // A restart alone tries neither of them again.
    const { runner, writer } = app();
    await runner.resume(dir);
    expect(starts).toHaveLength(3);
    // The app writes the answer itself: bfc would start its own runner for it.
    await writer.reply(dir, (await shown()).messages[0].id, [], "Blue.");
    expect(existsSync(join(dir, ".git", "beforecode", "run", "lock"))).toBe(false);
    await runner.look(dir);
    await until(async () => (await states()).join() === "paused,completed,completed");
    expect(starts[3].prompt).toContain("Blue.");
    await runner.start(dir, short);
    await ended(runner);
    expect(marks().slice(3)).toEqual([`${short}/T-2`, `${short}/T-1`]);
    expect(starts[4].prompt).toContain("The server does not start.");
    await runner.close();
  }, 240_000);

  it("stops a Crewmate with all it has, and only words start it again", async ({ expect }) => {
    const { dir, short, does, app, starts, marks, ended, states } = await project("- T-1: Client.\n- T-2: Page.\n  after: none\n");
    const go = gate();
    does("T-1", async ({ start }) => {
      writeFileSync(join(start.dir, "half.md"), "half\n");
      await gate().passed;
    });
    does("T-2", async ({ finish }) => {
      await go.passed;
      await finish();
    });
    const first = app().runner;
    await first.start(dir, short);
    await until(() => starts.length === 2);
    await first.stop(dir, short, "T-1", "developer");
    expect(starts.find((one) => one.mark.endsWith("T-1"))!.signal.aborted).toBe(true);
    expect((await first.doing(dir))[0]).toEqual({ shortID: short, working: ["T-2"], waits: { "T-1": "it is stopped; only words start it again" }, queued: {} });
    await expect(first.stop(dir, short, "T-1", "developer")).rejects.toThrow("it is stopped already");
    go.open();
    await until(async () => (await states()).join() === "claimed,completed");
    await first.close();

    // Neither a restart of the app nor a new start of the plan starts it.
    const { runner } = app();
    await runner.resume(dir);
    await runner.start(dir, short);
    expect((await runner.doing(dir))[0]).toMatchObject({ working: [], waits: { "T-1": expect.stringContaining("stopped") } });
    does("T-1", async ({ start, finish }) => {
      expect(start.prompt).toMatch(/^The developer says[^]*Smaller, please\./);
      expect(readFileSync(join(start.dir, "half.md"), "utf8")).toBe("half\n");
      await finish();
    });
    expect(await runner.say(dir, short, "T-1", "Smaller, please.", "developer")).toEqual({ words: expect.any(String), state: "starting" });
    await ended(runner);
    expect([marks().length, await states()]).toEqual([3, ["completed", "completed"]]);
    expect(starts[2].session).toBe(`s-${marks().indexOf(`${short}/T-1`) + 1}`);
    await runner.close();
  }, 240_000);

  it("waits for the First mate once, then gives the Task back", async ({ expect }) => {
    const { dir, short, does, app, starts, shown, states, ended } = await project("- T-1: Client.\n- T-2: Page.\n  after: none\n");
    const stuck = (text: string): Model => ({ use }) => use("report_stuck", { text });
    does("T-1", stuck("One."), stuck("Two."), stuck("Three."));
    does("T-2", stuck("Alone."));
    const { runner } = app(undefined, true);
    await runner.start(dir, short);
    const waits = async () => (await runner.doing(dir))[0].waits;
    const forFirstmate = "it cannot go on and waits for the First mate";
    await until(async () => Object.keys(await waits()).length === 2);
    expect(await waits()).toEqual({ "T-1": forFirstmate, "T-2": forFirstmate });
    expect(await states()).toEqual(["claimed", "claimed"]);

    // It says nothing to one, and helps the other.
    await runner.leave(dir, short, "T-2");
    expect(await states()).toEqual(["claimed", "paused"]);
    await runner.say(dir, short, "T-1", "Use make serve.", "firstmate");
    await until(async () => (await states())[0] === "paused");
    expect((await shown()).handoffs.map((one) => one.note)).toEqual(["Alone.", "Two."]);

    // Words of the developer start one that was given back, with a new help.
    await runner.say(dir, short, "T-1", "Try it with node.", "developer");
    await until(async () => starts.length === 4 && (await waits())["T-1"] === forFirstmate);
    expect(starts[3].prompt).toMatch(/Two\.[^]*Try it with node\./);
    await runner.say(dir, short, "T-1", "Fine.", "firstmate");
    await runner.say(dir, short, "T-2", "You too.", "developer");
    await ended(runner);
    expect(await states()).toEqual(["completed", "completed"]);
    await expect(runner.say(dir, short, "T-1", "More.", "developer")).rejects.toThrow(`the app does not work on ${short}`);
    await runner.close();
  }, 240_000);

  it("starts one at least, and the others when the computer has room", async ({ expect }) => {
    const { dir, short, does, app, starts, ended, states } = await project("- T-1: Client.\n- T-2: Page.\n  after: none\n- T-3: Docs.\n  after: none\n");
    const go = gate();
    for (const task of ["T-1", "T-2", "T-3"]) does(task, async ({ finish }) => {
      await go.passed;
      await finish();
    });
    let idle = 0.1;
    const { runner } = app(undefined, false, async () => ({ idle, available: 2 ** 40, installed: 2 ** 40 }));
    await runner.start(dir, short);
    await until(() => starts.length === 1);
    const waits = "it waits for room on this computer";
    expect((await runner.doing(dir))[0]).toEqual({ shortID: short, working: ["T-1"], waits: { "T-2": waits, "T-3": waits }, queued: { "T-2": { reason: "room", since: expect.any(String) }, "T-3": { reason: "room", since: expect.any(String) } } });
    // One that waits is not claimed: another clone may take it.
    expect(await states()).toEqual(["claimed", "open", "open"]);
    idle = 0.7; // room for one more
    await until(() => starts.length === 2);
    idle = 0.1; // which that one takes
    await new Promise((r) => setTimeout(r, 2_500));
    expect(starts).toHaveLength(2);
    go.open();
    await ended(runner);
    expect(starts).toHaveLength(3);
    await runner.close();
  }, 240_000);

  it("keeps all work at the limit of the subscription until the developer resumes, or auto resume does", async ({ expect }) => {
    const { dir, short, does, app, starts, marks, ended, states } = await project("- T-1: Client.\n- T-2: Page.\n  after: none\n");
    const go = gate();
    /** It resets so many ms after the refusal, or at a time that is not known. */
    const refused = (after: number): Model => async ({ ended }) => {
      ended.refused = { by: "usage", resets: after && Date.now() + after };
      throw new Error("You've hit your limit");
    };
    does("T-1", refused(0), refused(5_000), refused(3_600_000));
    // This one runs, and goes on.
    does("T-2", async ({ start, finish }) => {
      if (start.session) return;
      await go.passed;
      await finish();
    });
    const first = app().runner;
    await first.start(dir, short);
    await until(() => first.atLimit() !== null);
    go.open();
    await until(async () => (await states()).join() === "claimed,completed");
    await until(async () => !(await first.doing(dir))[0].working.length);
    const waits = { "T-1": "it waits at the limit of the Claude subscription: You've hit your limit" };
    expect((await first.doing(dir))[0]).toMatchObject({ working: [], waits });
    await first.close();

    const { runner } = app();
    await runner.resume(dir);
    expect((await runner.doing(dir))[0]).toMatchObject({ working: [], waits });
    expect(starts).toHaveLength(2);
    // It is still used up: the first refusal makes it wait again.
    await runner.resumeWork();
    await until(() => starts.length === 3 && runner.atLimit() !== null);
    await until(async () => !(await runner.doing(dir))[0].working.length);
    await runner.look(dir);
    expect(starts).toHaveLength(3);
    // The reset passes. With auto resume one tries, is refused, and waits for the next reset.
    personal(dir, "auto_resume: on");
    await until(async () => {
      await runner.look(dir);
      return starts.length === 4;
    });
    await until(async () => !(await runner.doing(dir))[0].working.length);
    await runner.look(dir);
    expect([starts.length, await states()]).toEqual([4, ["claimed", "completed"]]);
    await runner.resumeWork();
    await ended(runner);
    expect(runner.atLimit()).toBeNull();
    expect(starts.at(-1)!.session).toBe(`s-${marks().indexOf(`${short}/T-1`) + 1}`);
    await runner.close();
  }, 240_000);

  it("has one try for all after the reset", async ({ expect }) => {
    const { dir, short, does, app, starts, ended, states } = await project("- T-1: Client.\n- T-2: Page.\n  after: none\n");
    personal(dir, "auto_resume: on");
    const refused: Model = async ({ ended }) => {
      ended.refused = { by: "usage", resets: Date.now() + 5_000 };
      throw new Error("You've hit your limit");
    };
    const answered = gate();
    /** It tries, and answers once the test says so. */
    const tries: Model = async ({ start, finish }) => {
      await answered.passed;
      start.onStep?.({ kind: "text", text: "On it." });
      await finish();
    };
    does("T-1", refused, tries);
    does("T-2", refused, tries);
    const { runner } = app();
    await runner.start(dir, short);
    await until(async () => starts.length >= 2 && !(await runner.doing(dir))[0].working.length || starts.length > 2);
    await until(async () => {
      await runner.look(dir);
      return starts.length === 3;
    });
    await runner.look(dir);
    await new Promise((r) => setTimeout(r, 1_000));
    expect(starts).toHaveLength(3); // one for both
    answered.open();
    await ended(runner);
    expect([starts.length, await states()]).toEqual([4, ["completed", "completed"]]);
    await runner.close();
  }, 240_000);

  it("stops at used up credits until somebody says something", async ({ expect }) => {
    const { dir, short, does, app, starts, ended } = await project("- T-1: Client.\n");
    does("T-1", async ({ ended }) => {
      ended.refused = { by: "spend" };
      throw new Error("Your credits are used up");
    });
    const { runner } = app(undefined, true);
    await runner.start(dir, short);
    await until(async () => (await runner.doing(dir))[0].waits["T-1"]);
    expect((await runner.doing(dir))[0]).toEqual({ shortID: short, working: [], waits: { "T-1": "Your credits are used up" }, queued: {} });
    await runner.start(dir, short);
    expect(starts).toHaveLength(1);
    await runner.say(dir, short, "T-1", "I bought some.", "developer");
    await ended(runner);
    await runner.close();
  }, 240_000);

  it("finds something out before it starts more Tasks, and is asked further", async ({ expect }) => {
    const { dir, short, does, app, starts, marks, ended } = await project("- T-1: Client.\n- T-2: Page.\n  after: none\n");
    const go = gate();
    does("T-1", async ({ finish }) => {
      await go.passed;
      await finish();
    });
    const answer = (text: string): Model => ({ use }) => use("report_answer", { answer: text, sure: "low", evidence: "ls", not_checked: "none" });
    const half = gate();
    does("question", async ({ start }) => {
      writeFileSync(join(start.dir, "try.txt"), "x");
      await half.passed;
    }, answer("Because of Node."), answer("Of version 24."));
    const small = async () => ({ idle: 0, available: 2 ** 40, installed: 2 ** 40 });
    const { runner } = app(undefined, false, small);
    await runner.start(dir, short);
    await until(() => starts.length === 1);
    const id = await runner.ask(dir, { goal: "Why does CI fail?", words: "Look at CI, please." });
    expect((await runner.questions(dir))[0]).toMatchObject({ id, state: "yes", working: false, waits: "it waits for room on this computer" });
    go.open();
    await until(() => starts.length === 2);
    expect(marks()[1]).toBe(`crew/${id}`); // before T-2, which waits longer
    await runner.close();

    // It goes on after a restart, also in a clone where no plan is worked on.
    const next = app().runner;
    await next.resume(dir);
    await until(async () => (await next.questions(dir))[0].state === "answered" && !(await next.questions(dir))[0].working);
    const again = starts.filter((one) => one.mark === `crew/${id}`)[1];
    expect([again.session, existsSync(join(again.dir, "try.txt"))]).toEqual(["s-2", true]);
    expect(await next.sayTo(dir, id, "Which version?", "developer")).toEqual({ words: expect.any(String), state: "starting" });
    await until(async () => (await next.findings(dir, id)).length === 2 && !(await next.questions(dir))[0].working);
    await ended(next);
    await next.closeQuestion(dir, id);
    expect([await next.questions(dir), existsSync(again.dir), (await next.findings(dir, id)).length]).toEqual([[], false, 2]);
    await next.close();
  }, 240_000);

  it("reviews the change when every Task is merged, and ends the plan when it passes", async ({ expect }) => {
    const { dir, short, does, app, marks, starts, ended, delivered, pulls } = await project("- T-1: Client.\n- T-2: Page.\n  after: none\n", "default");
    const asked = gate();
    does("review", async () => {
      asked.open();
      await gate().passed;
    }, ({ use }) => use("report_review", { summary: "Read.", findings: [{ severity: "blocking", file: "", line: 0, text: "No." }] }), ({ use }) => use("report_review", { summary: "Read.", findings: [] }));
    does("review-fix", async ({ start, use }) => {
      await git(start.dir, "commit", "-q", "--allow-empty", "-m", "Fix");
      await use("report_fixed");
    });
    const first = app().runner;
    await first.start(dir, short);
    await asked.passed;
    expect((await first.doing(dir))[0]).toMatchObject({ working: ["review"] });
    await first.close();
    const { runner } = app();
    await runner.resume(dir);
    await ended(runner);
    expect(marks().slice(2)).toEqual(["review", "review", "review-fix", "review"].map((step) => `${short}/${step}`));
    expect(starts[3].session).toBe("s-3");
    expect([delivered, pulls]).toEqual([[`${short}/pull-request`], [`${short}-payments`]]);
    await runner.close();
  }, 240_000);

  it("checks a pull request by hand once, and has the step of the runner wait for it", async ({ expect }) => {
    const { dir, remote, short, does, app, marks, ended, delivered, remembered, changes } = await project("- T-1: Client.\n");
    await git(dir, "push", "-q", "origin", "main:refs/pull/1/head");
    const [go, asked] = [gate(), gate()];
    does("plan-check", async ({ use }) => {
      asked.open();
      await go.passed;
      await use("report_check", { criteria: { "AC-1": "met" }, summary: "Met." });
    });
    const { runner } = app();
    await runner.check(dir, short, 1);
    await asked.passed;
    expect(await runner.checking(dir)).toEqual([{ shortID: short, pr: 1, waits: "", error: "" }]);
    await expect(runner.check(dir, short, 1)).rejects.toThrow(`a plan check of ${short} is under way already`);
    expect([runner.checksUnderWay(), remembered.flat()]).toEqual([[short], []]);
    // The Tasks go on, and the pull request waits.
    await runner.start(dir, short);
    await until(async () => (await runner.doing(dir))[0].waits["pull-request"]);
    expect([(await runner.doing(dir))[0].waits["pull-request"], delivered]).toEqual(["it waits for the plan check that was started by hand", []]);
    const before = changes();
    go.open();
    await ended(runner);
    expect([marks().filter((one) => one.endsWith("plan-check")).length, delivered.length, await runner.checking(dir), changes() > before]).toEqual([1, 1, [], true]);
    expect(await git(remote, "branch", "--list", `${short}*`)).toContain(short);
    await runner.close();
  }, 240_000);

  it("refuses a check by hand while the runner is at the pull request", async ({ expect }) => {
    const { dir, short, app, ended, pulls } = await project("- T-1: Client.\n");
    const { runner } = app();
    const { delivery } = (runner as unknown as { options: { delivery: Delivery } }).options;
    const [at, go] = [gate(), gate()];
    const work = delivery.work.bind(delivery);
    delivery.work = async (...args) => {
      at.open();
      await go.passed;
      return work(...args);
    };
    await runner.start(dir, short);
    await at.passed;
    await expect(runner.check(dir, short, 1)).rejects.toThrow(`the app is at the pull request of ${short}`);
    go.open();
    await ended(runner);
    expect(pulls).toHaveLength(1);
    await runner.close();
  }, 240_000);

  it("has a check by hand wait for room and at the limit, says why it failed, and drops it with the app", async ({ expect }) => {
    const { dir, short, does, app, starts, shown } = await project("- T-1: Client.\n");
    await git(dir, "push", "-q", "origin", "main:refs/pull/1/head");
    const [go, never] = [gate(), gate()];
    does("question", async ({ use }) => {
      await go.passed;
      await use("report_answer", { answer: "x", sure: "high", evidence: "x", not_checked: "none" });
    });
    does("plan-check", async ({ ended }) => void Object.assign(ended, { error: "You've hit your limit", refused: { by: "usage", resets: 0 } }), async () => Promise.reject(new Error("API down")), () => never.passed);
    const { runner } = app(3_600_000, false, async () => ({ idle: 0, available: 0, installed: 2 ** 40 }));
    const one = async () => (await runner.checking(dir))[0];
    await runner.ask(dir, { goal: "x", words: "x" });
    await until(() => starts.length === 1);
    await runner.check(dir, short, 1);
    expect(await one()).toMatchObject({ waits: "it waits for room on this computer", queued: { reason: "room" } });
    go.open();
    await until(async () => (await one()).queued?.reason === "limit");
    expect((await one()).waits).toContain("You've hit your limit");
    await runner.resumeWork();
    await until(async () => (await one()).error);
    expect(await one()).toMatchObject({ error: "API down", waits: "" });
    expect(runner.checksUnderWay()).toEqual([]);
    // It does not begin again by itself.
    await runner.look(dir);
    expect(starts).toHaveLength(3);
    await runner.check(dir, short, 1);
    await until(() => starts.length === 4);
    await runner.close();
    expect([(await shown()).checks, existsSync(starts[3].dir)]).toEqual([[], false]);
    const next = app().runner;
    await next.resume(dir);
    expect([await next.checking(dir), starts.length]).toEqual([[], 4]);
    await next.close();
  }, 240_000);

  it("goes on after a quit where each session was, and with no plan that nobody started", async ({ expect }) => {
    const { dir, short, does, app, starts, ended, states, files } = await project("- T-1: Client.\n- T-2: Page.\n  after: none\n");
    const other = await newPlan(dir, "Other", planOf("- T-1: Nobody asked.\n"));
    await approve(dir, other);
    const never = gate();
    const half: Model = async ({ start }) => {
      writeFileSync(join(start.dir, "half.md"), "half\n");
      await never.passed;
    };
    const reported = gate();
    does("T-1", half);
    // This one has reported when the app ends, and its turn has not ended yet.
    does("T-2", async ({ finish }) => {
      await finish();
      reported.open();
      await never.passed;
    });
    const first = app().runner;
    await first.start(dir, short);
    await reported.passed;
    await until(() => starts.length === 2);
    // The clone knows a session while its turn runs: the computer may stop at any moment.
    const crew = join(dir, ".git", "beforecode", "crew", short);
    await until(() => (JSON.parse(readFileSync(join(crew, "T-1.json"), "utf8")) as { session: string }).session);
    await first.close();
    expect(await states()).toEqual(["claimed", "claimed"]);

    does("T-1", async ({ start, finish }) => {
      expect(readFileSync(join(start.dir, "half.md"), "utf8")).toBe("half\n");
      await finish();
    });
    const { runner } = app();
    await runner.resume(dir);
    await ended(runner);
    expect(await states()).toEqual(["completed", "completed"]);
    const again = starts.slice(2);
    expect(again.map((start) => start.mark)).toEqual([`${short}/T-1`]); // T-2 was only merged
    expect(again[0].session).toBe(`s-${starts.findIndex((start) => start.mark === `${short}/T-1`) + 1}`);
    expect(again[0].prompt).toContain("interrupted before T-1");
    expect(await files(`${short}-payments`)).toEqual(["T-1.txt", "T-2.txt"]);
    expect(await states(other)).toEqual(["open"]);
    await runner.close();
  }, 240_000);

  it("loses nothing when the app ends after a merge, before its Handoff", async ({ expect }) => {
    const { dir, short, app, starts, ended, states, shown, files } = await project("- T-1: Client.\n- T-2: Page.\n");
    const { runner, writer } = app();
    const reached = gate();
    // The app ends here: nothing after this line happens in it.
    writer.handoff = () => {
      reached.open();
      return new Promise(() => {});
    };
    await runner.start(dir, short);
    await reached.passed;
    expect(await files(`${short}-payments`)).toEqual(["T-1.txt"]);
    expect(await states()).toEqual(["claimed", "open"]);

    const next = app().runner;
    await next.resume(dir);
    await ended(next);
    expect(starts.map((start) => start.mark)).toEqual([`${short}/T-1`, `${short}/T-2`]);
    expect(await states()).toEqual(["completed", "completed"]);
    expect((await shown()).handoffs.map((one) => one.note)).toEqual(["Did it.", "Did it."]);
    expect(await git(dir, "branch", "--list", "*--T-*")).toBe("");
    await next.close();
  }, 240_000);

  it("tries again after an error, also with a Claim that it could not share", async ({ expect }) => {
    const { parent, dir, short, app, starts, ended, states } = await project("- T-1: Client.\n");
    const { runner, writer } = app();
    const claim = writer.claim.bind(writer);
    writer.claim = async (...args) => {
      const made = await claim(...args);
      await git(dir, "remote", "set-url", "origin", join(parent, "gone.git")); // no network from here on
      return made;
    };
    await runner.start(dir, short);
    await until(async () => (await runner.doing(dir))[0]?.waits["T-1"]?.includes("not shared") || (await runner.doing(dir))[0]?.waits["T-1"]?.includes("cannot fetch"));
    expect(starts).toEqual([]);
    expect(await states()).toEqual(["claimed"]);
    // The app ends now, and the network is back when it starts again.
    await runner.close();
    await git(dir, "remote", "set-url", "origin", join(parent, "remote.git"));
    const next = app().runner;
    await next.resume(dir);
    await ended(next);
    expect(starts).toHaveLength(1);
    expect(await states()).toEqual(["completed"]);
    await next.close();
  }, 240_000);

  it("tries a Task again a while after an error, in the same app", async ({ expect }) => {
    const { parent, dir, short, app, starts, ended, states } = await project("- T-1: Client.\n");
    const { runner } = app(1_000);
    await git(dir, "remote", "set-url", "origin", join(parent, "gone.git"));
    await runner.start(dir, short);
    await until(async () => (await runner.doing(dir))[0].waits["T-1"]?.includes("cannot fetch"));
    expect([starts.length, await states()]).toEqual([0, ["open"]]);
    await git(dir, "remote", "set-url", "origin", join(parent, "remote.git"));
    await until(async () => {
      await runner.look(dir);
      return starts.length;
    });
    await ended(runner);
    expect(await states()).toEqual(["completed"]);
    await runner.close();
  }, 240_000);

  it("merges a completed Task late, once no checkout has the branch of the plan", async ({ expect }) => {
    const { dir, short, does, app, starts, ended, states, files } = await project("- T-1: Client.\n- T-2: Page.\n");
    does("T-1", async ({ finish }) => {
      await git(dir, "switch", "-q", `${short}-payments`);
      await finish();
    });
    const first = app().runner;
    await first.start(dir, short);
    await until(async () => (await first.doing(dir))[0].waits["T-1"]);
    expect((await first.doing(dir))[0]).toEqual({ shortID: short, working: [], waits: { "T-1": expect.stringMatching(/^its merge waits: .*Ana has the branch of the plan checked out$/) }, queued: {} });
    expect(await states()).toEqual(["completed", "open"]);
    await first.close();
    const { runner } = app();
    await runner.resume(dir);
    expect([starts.length, await files(`${short}-payments`)]).toEqual([1, []]);
    await git(dir, "switch", "-q", "main");
    await runner.look(dir);
    await ended(runner);
    expect(await files(`${short}-payments`)).toEqual(["T-1.txt", "T-2.txt"]);
    await runner.close();
  }, 240_000);

  it("leaves the Task of somebody else alone, and goes on after it", async ({ expect }) => {
    const { parent, dir, remote, short, app, marks, ended, states } = await project("- T-1: Client.\n- T-2: Page.\n");
    const ben = await cloneOf(remote, parent, "Ben");
    await joined(ben);
    await by().claim(ben, short, "T-1");
    await sync(ben);
    await syncPlans(dir);
    const { runner } = app();
    await runner.start(dir, short);
    expect(await runner.doing(dir)).toEqual([{ shortID: short, working: [], waits: { "T-1": "ben@example.com holds it, not this app" }, queued: {} }]);
    await by().handoff(ben, short, "T-1", { note: "Done.", done: true, evidence: async () => ({ checks: [], not_done: [], files: [], no_checks: "Text only" }) });
    await sync(ben);
    await syncPlans(dir);
    await runner.look(dir);
    await ended(runner);
    expect(marks()).toEqual([`${short}/T-2`]);
    expect(await states()).toEqual(["completed", "completed"]);
    await runner.close();
  }, 240_000);

  it("starts nothing more of a plan that was withdrawn, and ends the sessions of a closed one", async ({ expect }) => {
    const { dir, short, does, app, starts, ended, shown, states } = await project("- T-1: Client.\n- T-2: Page.\n");
    const go = gate();
    does("T-1", async ({ finish }) => {
      await go.passed;
      await finish();
    });
    does("T-2", () => gate().passed);
    const { runner } = app();
    await runner.start(dir, short);
    await until(() => starts.length === 1);
    await by().gate(dir, short, "withdraw", "");
    await runner.look(dir);
    expect(starts[0].signal.aborted).toBe(false);
    go.open();
    await ended(runner);
    expect([starts.length, await states()]).toEqual([1, ["completed", "open"]]);
    await expect(runner.start(dir, short)).rejects.toThrow(`${short} is draft; only an approved or in-progress plan is worked on`);

    await approve(dir, short);
    await runner.start(dir, short);
    await until(() => starts.length === 2);
    await by().close(dir, short, "Not needed.");
    await runner.look(dir);
    await ended(runner);
    expect(starts[1].signal.aborted).toBe(true);
    expect((await shown()).state).toBe("closed");
    await runner.close();
  }, 240_000);
});
