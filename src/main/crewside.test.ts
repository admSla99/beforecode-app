import { mkdirSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, it, vi, type TestContext } from "vitest";
import { tempDir } from "../../test/fake";
import { git, newProject, plainEnvironment, planMD, withoutClaude } from "../../test/repository";
import { newService } from "../../test/service";
import { approve, personal, shown as shownIn } from "../../test/terminal";
import type { Ended, Start } from "./agent/session";

// The window and the First mate with the Runner of the app behind them, in a
// real clone. A function takes the place of each model, told apart by its mark.
beforeAll(() => {
  plainEnvironment(tempDir());
  process.env.BFC_WORKTREES = tempDir();
});

interface Hands {
  start: Start;
  ended: Ended;
  use: (tool: string, input?: object) => Promise<string>;
  hear: () => Promise<string>;
}
type Model = (hands: Hands) => Promise<unknown>;
const until = (check: () => unknown) => vi.waitUntil(check, { timeout: 90_000, interval: 50 });

function gate() {
  let open = () => {};
  const passed = new Promise<void>((resolve) => (open = resolve));
  return { open, passed };
}

async function clone(test: TestContext, tasks = "- T-1: Client.\n", more = "rigor: quick\n") {
  const { ana: dir, short } = await newProject(tempDir(), planMD.replace("- T-1: Add the client.\n", tasks));
  const config = join(dir, ".beforecode", "config.yaml");
  withoutClaude(dir);
  // In local mode there is no pull request, and so no GitHub.
  writeFileSync(config, `${readFileSync(config, "utf8").replace(/required_approvals: \d+/, "required_approvals: 0").replace(/^sync:\r?\n(?:[ \t].*\r?\n)*/m, "sync:\n  enabled: false\n")}\n${more}`);
  await approve(dir, short);
  const models = new Map<string, Model[]>();
  const starts: Start[] = [];
  const session = async (start: Start): Promise<Ended> => {
    starts.push(start);
    const said: { id: string; text: string }[] = [];
    let open = true;
    start.onOpen?.((words) => open && !!said.push(words));
    const hear = async () => {
      await until(() => said.length);
      const { id, text } = said.shift()!;
      start.onRead?.(id);
      return text;
    };
    const use = async (name: string, input: object = {}) => {
      const { content, isError } = (await start.tools.find((one) => one.name === name)!.handler(input as never, {})) as { content: { text: string }[]; isError?: boolean };
      return (isError ? "ERROR " : "") + content[0].text;
    };
    const ended: Ended = { reply: "Done.", error: "", stopped: false, session: start.session || `s-${starts.length}`, steps: [], usage: null };
    start.onStep?.({ kind: "tool_use", tool: "Bash", tool_id: "t", input: { command: "go test ./..." } });
    const stopped = new Promise<void>((resolve) => (start.signal.aborted ? resolve() : start.signal.addEventListener("abort", () => resolve())));
    const key = start.mark.startsWith("crew/") ? "question" : start.mark.split("/").at(-1)!;
    const model = models.get(key)?.shift() ?? (key === "firstmate" ? async () => {} : finish(key));
    await Promise.race([stopped, model({ start, ended, use, hear }).catch((e: Error) => (ended.error = e.message))]);
    open = false;
    ended.stopped = start.signal.aborted;
    return ended;
  };
  const app = (settings = join(tempDir(), "settings.json")) => {
    const { service, sent } = newService({ crew: "app", said: null, session, room: async () => ({ idle: 64, available: 2 ** 40, installed: 2 ** 40 }), settings, autoWake: true, timing: { work: 100, sync: 3_600_000, away: 300, wakeShown: 0 } }, test.onTestFinished);
    const crewmate = (id: string) => {
      const crew = sent.crew.at(-1);
      return [...(crew?.crewmates ?? []), ...(crew?.queued?.crewmates ?? [])].find((one) => one.id === `${short}/${id}`);
    };
    const plan = () => sent.work.at(-1)?.plans.find((one) => one.short_id === short);
    return { service, sent, crewmate, plan, settings };
  };
  const states = async () => (await shownIn(dir, short)).tasks.map((one) => one.state);
  return { dir, short, app, starts, states, does: (key: string, ...next: Model[]) => models.set(key, next) };
}

const finish = (name: string): Model => async ({ start, use }) => {
  writeFileSync(join(start.dir, `${name}.txt`), "x\n");
  await git(start.dir, "add", ".");
  await git(start.dir, "commit", "-q", "-m", `Add ${name}`);
  await use("run_check", { command: `cat ${name}.txt` });
  await use("report_done", { note: `Made ${name}.\n\n## Left\nnone` });
};

it.concurrent("starts a plan, shows its crewmate, passes words on, and tells the First mate when it is finished", async (test) => {
  const { expect } = test;
  const { dir, short, app, does, starts, states } = await clone(test, "- T-1: Client.\n- T-2: Page.\n");
  const { service, sent, crewmate, plan } = app();
  does("T-1", async (hands) => {
    expect(await hands.hear()).toContain("Use tabs.");
    await finish("T-1")(hands);
  });
  await service.OpenRepository(dir);
  expect((await service.Work(dir)).plans[0].phase).toMatchObject({ name: "ready", start: true });
  await service.StartWork(dir, short);
  await until(() => crewmate("T-1")?.last_entry);
  expect(crewmate("T-1")).toMatchObject({ state: "working", title: "Payments", text: "Client.", stopped_by: null, quiet: false, last_entry: { kind: "tool_use", tool: "Bash", input: { command: "go test ./..." } }, cost: { spent: 0, limit: null, allow: null } });
  await until(() => plan()?.phase?.name === "working");
  expect(plan()!.phase).toEqual({ name: "working", message: "In progress: T-1 by a crewmate.", waits_on: [], start: false });

  const { words, state } = await service.SteerCrewmate(dir, `${short}/T-1`, "Use tabs.");
  expect(state).toBe("waiting");
  await until(async () => (await service.CrewLog(dir, `${short}/T-1`, -1)).entries.some((one) => one.kind === "words"));
  const log = await service.CrewLog(dir, `${short}/T-1`, -1);
  expect(log.entries.find((one) => one.kind === "words")).toMatchObject({ id: words, from: "developer", text: "Use tabs." });
  expect(log.unread).toEqual([]);
  expect((await service.CrewLog(dir, `${short}/T-1`, log.next)).entries.length).toBeLessThan(log.entries.length);

  await until(async () => (await states()).join() === "completed,completed");
  await until(() => sent.crew.at(-1)?.finished === undefined && starts.some((one) => one.mark === "firstmate"));
  expect(starts.findLast((one) => one.mark === "firstmate")!.prompt).toContain(`The runner finished ${short}: every Task is merged`);
  await until(() => crewmate("T-2")?.state === "completed");
  expect(crewmate("T-1")).toMatchObject({ state: "completed", last_report: "Made T-1.", report: { kind: "done" }, last_entry: null, end: expect.any(String) });
  expect(starts.filter((one) => one.mark !== "firstmate").map((one) => one.mark)).toEqual([`${short}/T-1`, `${short}/T-2`]);
  await expect(service.CrewLog(dir, `${short}/T-9`, -1)).rejects.toThrow("no session log");
}, 240_000);

it.concurrent("has the First mate help a stuck crewmate once, and asks the author what nobody else can decide", async (test) => {
  const { expect } = test;
  const { dir, short, app, does, starts, states } = await clone(test, "- T-1: Client.\n- T-2: Page.\n  after: none\n");
  const { service, crewmate, plan } = app();
  const decided = gate();
  does("T-1", ({ use }) => use("report_stuck", { text: "Which server?\nI tried two." }));
  does("T-2", async ({ use }) => {
    await decided.passed;
    await use("report_decision", { question: "Which color?", options: ["Red", "Blue"], recommended: "Red" });
  });
  does("firstmate",
    ({ start, use }) => {
      expect(start.prompt).toMatch(new RegExp(`Crewmate ${short}/T-1 reports stuck: Which server\\?\\s+I tried two\\.`));
      return use("steer_crewmate", { crewmate: `${short}/T-1`, text: "make serve" }).then(() => decided.open());
    },
    // It says nothing about the decision.
    async ({ start }) => expect(start.prompt).toContain("reports decision: Which color?"));
  await service.OpenRepository(dir);
  await service.StartWork(dir, short);
  await until(async () => (await states()).join() === "completed,paused");
  expect(starts.find((one) => one.mark.endsWith("T-1") && one.session)!.prompt).toContain("make serve");
  await until(() => crewmate("T-2")?.state === "blocked");
  await until(() => plan()?.phase?.name === "asking");
  const { messages } = await shownIn(dir, short);
  expect(messages).toMatchObject([{ body: "Which color?", to: ["ana@example.com"] }]);
  // The answer in the window takes the Task up again, in the app.
  await service.AnswerQuestion(dir, messages[0].id, "Blue");
  await until(async () => (await states()).join() === "completed,completed");
  expect(starts.findLast((one) => one.mark.endsWith("T-2"))!.prompt).toContain("Answer of Ana: Blue");
  expect(() => readFileSync(join(dir, ".git", "beforecode", "run", "lock"))).toThrow();
}, 240_000);

it.concurrent("stops one, allows more, waits at the limit, and goes on after a restart", async (test) => {
  const { expect } = test;
  const { dir, short, app, does, starts } = await clone(test, "- T-1: Client.\n- T-2: Page.\n  after: none\n");
  personal(dir, "max_cost: 2");
  const first = app();
  const id = `${short}/T-1`;
  does("T-1", () => gate().passed, async ({ ended }) => {
    ended.usage = { duration_ms: 1, models: [{ model: "m", input: 0, cache_read: 0, cache_write: 0, output: 0, cost_usd: 2 }] };
    ended.refused = { by: "cost" };
    throw new Error("Reached maximum budget");
  });
  does("T-2", async ({ ended }) => {
    ended.refused = { by: "usage", resets: Date.now() + 3_600_000 };
    throw new Error("You've hit your limit");
  });
  await first.service.OpenRepository(dir);
  await first.service.StartWork(dir, short);
  await until(() => first.crewmate("T-2")?.wait?.reason === "limit");
  expect(first.sent.crew.at(-1)!.limit).toMatchObject({ waiting: [`${short}/T-2`], auto_resume: false, next: null, reset: expect.any(String) });
  await first.service.ResumeCrew(dir);
  await until(() => first.crewmate("T-1")?.state === "working");
  await first.service.StopCrewmate(dir, id);
  await until(() => first.crewmate("T-1")?.state === "stopped");
  expect(first.crewmate("T-1")).toMatchObject({ stopped_by: "developer" });
  await first.service.SteerCrewmate(dir, id, "Go on.");
  await until(() => first.crewmate("T-1")?.stopped_by === "limit");
  expect(first.crewmate("T-1")!.cost).toEqual({ spent: 2, limit: 2, allow: 2 });
  await first.service.StopAll();

  const { service, crewmate } = app(first.settings);
  await service.ResumeWork();
  await service.OpenRepository(dir);
  await until(() => crewmate("T-2")?.state === "completed");
  expect(crewmate("T-1")).toMatchObject({ state: "stopped", stopped_by: "limit" });
  await service.AllowCrewmate(dir, id, 2);
  await until(() => crewmate("T-1")?.state === "completed" || starts.filter((one) => one.mark === id).length >= 3);
}, 240_000);

it.concurrent("looks into a question in the developer's words, and starts nothing beside a runner of the old BeforeCode", async (test) => {
  const { expect } = test;
  const { dir, short, app, does, starts } = await clone(test);
  const { service, sent } = app();
  const out: string[] = [];
  does("question", ({ use }) => use("report_answer", { answer: "The cache.", sure: "high", evidence: "log", not_checked: "none" }));
  does("firstmate",
    async ({ use }) => void out.push(await use("start_question", { goal: "Why does CI fail?", words: "Look at it" }), await use("start_question", { goal: "Why does CI fail?", words: "Look at why CI fails." }), await use("read_crew", {})),
    async ({ start }) => expect(start.prompt).toMatch(/\(“Why does CI fail\?”\) reports answer: The cache\.[^]*## Evidence/));
  await service.OpenRepository(dir);
  await service.SendToFirstmate(dir, "Look at why CI fails.");
  await until(() => sent.crew.at(-1)?.questions?.[0]?.state === "answered");
  expect(out[0]).toContain("ERROR the developer did not write");
  expect(out[1]).toMatch(/^crew-[2-9a-z]{4} looks into it/);
  const [question] = sent.crew.at(-1)!.questions!;
  expect(question).toMatchObject({ goal: "Why does CI fail?", words: "Look at why CI fails.", last_report: "The cache.", report: { kind: "answer" } });
  expect(await service.CrewReports(dir, question.id)).toMatchObject([{ kind: "answer", sure: "high" }]);
  await until(() => starts.filter((one) => one.mark === "firstmate").length === 2);
  await service.CloseCrewmate(dir, question.id);
  await until(() => sent.crew.at(-1)?.questions?.length === 0);

  const run = join(dir, ".git", "beforecode", "run");
  mkdirSync(run, { recursive: true });
  writeFileSync(join(run, "lock"), "{}");
  await expect(service.StartWork(dir, short)).rejects.toThrow("the runner of the old BeforeCode still works in this clone");
  utimesSync(join(run, "lock"), new Date(0), new Date(0));
  await service.StartWork(dir, short);
  await until(() => starts.some((one) => one.mark === `${short}/T-1`));
}, 240_000);

// #67: a paired device says the ID too.
it("reads no log outside the folder of the crewmates", async ({ expect }) => {
  const { ana: dir } = await newProject(tempDir());
  writeFileSync(join(dir, "other.log"), '{"kind":"text","text":"not for you"}\n');
  const { service } = newService({ crew: "app", said: null });
  for (const id of ["crew-/../../../../../other", "crew-../../../../other", "bfc-1aaa/../../../../other"]) {
    await expect(service.CrewLog(dir, id, -1)).rejects.toThrow("is not the ID of a crewmate");
  }
});
