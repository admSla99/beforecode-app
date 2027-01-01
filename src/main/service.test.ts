import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { remove, tempDir, waitFor, write } from "../../test/fake";
import { fakeGitHub, pull } from "../../test/github";
import { plainEnvironment } from "../../test/repository";
import { newService, syncsAs } from "../../test/service";
import { asks, config, draft, id, short, solo, working } from "../../test/solo";
import { timing } from "./service";
import { changeSettings, readSettings } from "./settings";

beforeAll(() => plainEnvironment(tempDir()));

describe("the plans", () => {
  it("come with the newest activity first, and one is read by its Short ID", async () => {
    const repo = await solo([draft(1), draft(2), working(3)]);
    const { service } = newService({ said: null });
    expect((await service.Plans(repo)).map((plan) => [plan.short_id, plan.state])).toEqual([[short(3), "in-progress"], [short(2), "draft"], [short(1), "draft"]]);
    expect(await service.Plan(repo, short(1))).toMatchObject({ id: id(1), title: "Plan 1", viewer: { email: "ana@example.com" }, acceptance_criteria: ["AC-1"] });
    expect(await service.Inbox(repo)).toMatchObject({ identity: { name: "Ana" }, submits: [{ short_id: short(2) }, { short_id: short(1) }], work: { alone: false } });
  });

  it("say why there are none", async () => {
    const { service } = newService({ said: null });
    await expect(service.Plans(tempDir())).rejects.toThrow(/^not a git repository \(or any of the parent directories\)/);
    await expect(service.Inbox(tempDir())).rejects.toThrow(/^not a git repository/);
    const repo = await solo([]);
    await expect(service.Plans(repo)).rejects.toThrow(/^this repository has no plans yet$/);
  });
});

// AC-7: the cases of service_test.go and work_test.go on the settings.
describe("the settings", () => {
  const start = (settings: string, chosen: string) => newService({ settings, choose: async () => chosen }).service;

  it("remember the last repository, also after a cancelled choice", async () => {
    const settings = join(tempDir(), "BeforeCode", "settings.json");
    const s = start(settings, "C:/work/shop");
    expect(await s.LastRepository()).toBe("");
    expect(await s.ChooseRepository()).toBe("C:/work/shop");
    const restarted = start(settings, "");
    expect(await restarted.LastRepository()).toBe("C:/work/shop");
    expect(await restarted.ChooseRepository()).toBe("");
    expect(await restarted.LastRepository()).toBe("C:/work/shop");
  });

  it("reads what the old app wrote", async () => {
    const dir = tempDir();
    write(dir, { "settings.json": '{\n  "repository": "C:\\\\work\\\\shop",\n  "tasks_pane_hidden": true\n}' });
    const s = start(join(dir, "settings.json"), "");
    expect(await s.LastRepository()).toBe("C:\\work\\shop");
  });

  it("name the clones that the app works in, and one that is gone holds nothing back", async () => {
    const settings = join(tempDir(), "settings.json");
    changeSettings(settings, { repository: "C:/work/shop", working: [join(tempDir(), "gone")] });
    const { service } = newService({ settings });
    await service.ResumeWork();
    await service.RememberRepository("C:/work/other");
    expect(readSettings(settings)).toMatchObject({ repository: "C:/work/other", working: [expect.stringContaining("gone")] });
  });

  // Issue #76: no limit of 5, and a click moves nothing in the list.
  it("keep the repositories, each once at its place, a new one first", async () => {
    const settings = join(tempDir(), "BeforeCode", "settings.json");
    const s = start(settings, "");
    expect(await s.Repositories()).toEqual([]);
    for (const dir of ["a", "b", "c", "a", "d", "e", "f"]) await s.RememberRepository(dir);
    expect(await s.RememberRepository("c")).toEqual(["f", "e", "d", "c", "b", "a"]);
    expect(await start(settings, "").Repositories()).toEqual(["f", "e", "d", "c", "b", "a"]);
    expect(await start(settings, "").LastRepository()).toBe("c");
  });

  it("take the repository of an app before the list, and skip a broken list", async () => {
    const dir = tempDir();
    write(dir, { "settings.json": '{"repository": "C:/work/shop", "tasks_pane_hidden": true}' });
    const s = start(join(dir, "settings.json"), "");
    expect(await s.Repositories()).toEqual(["C:/work/shop"]);
    expect(await s.RememberRepository("C:/work/web")).toEqual(["C:/work/web", "C:/work/shop"]);
    write(dir, { "settings.json": '{"repository": "C:/work/shop", "repositories": ["a", 1]}' });
    expect(await s.LastRepository()).toBe("C:/work/shop");
    expect(await s.Repositories()).toEqual(["C:/work/shop"]);
  });

  it("are empty when the file is broken", async () => {
    const dir = tempDir();
    write(dir, { "settings.json": '{"repository": 1}' });
    expect(await start(join(dir, "settings.json"), "").LastRepository()).toBe("");
  });
});

describe("the Gates", () => {
  it("are taken for the viewer, and each is shared", async () => {
    const repo = await solo([draft(1)], config("", 0));
    const { service, sent } = newService();
    expect(await service.Submit(repo, short(1))).toEqual({ short_id: short(1), state: "in-review", approvals: 0, required_approvals: 1, approvers: [] });
    expect(await service.Approve(repo, short(1), "Looks good.")).toEqual({ short_id: short(1), state: "approved", approvals: 1, required_approvals: 1, approvers: ["ana@example.com"] });
    await sent.syncs(2);
    expect((await service.Plan(repo, short(1))).messages.map((m) => m.body)).toEqual(["Looks good."]);
  });

  it("carry the refusal, and sync nothing", async () => {
    const repo = await solo([draft(1, { 9: asks("ana@example.com") }), working(2)], config("", 0));
    const { service, sent } = newService();
    await expect(service.Approve(repo, short(1), "ok")).rejects.toThrow(`${short(1)} has 1 open Question`);
    await expect(service.Submit(repo, short(2))).rejects.toThrow("only a draft can be submitted");
    expect(sent.sync).toEqual([]);
  });

  it("that are final end a plan, done with a reason in place of a check", async () => {
    const repo = await solo([working(1)], config("check:\n  required: true\n"));
    const { service, sent } = newService({ gh: fakeGitHub([pull(7, "MERGED", `${short(1)}-x`)]).gh });
    await expect(service.Done(repo, short(1), "")).rejects.toThrow("pull request #7 has no plan check");
    await service.Done(repo, short(1), "Read by hand.");
    await sent.syncs(1);
    expect((await service.Plan(repo, short(1))).state).toBe("done");
  });
});

describe("the Messages", () => {
  it("comment, reply and ask, each with a sync", async () => {
    const repo = await solo([draft(1)]);
    const { service, sent } = newService();
    const first = await service.Comment(repo, short(1), "plan.md#approach", "Looks right.");
    expect(first).toMatchObject({ ref: "plan.md#approach", to: [] });
    await service.Comment(repo, short(1), "", "Whole plan.");
    await service.Reply(repo, first.id, [], "Yes.");
    await service.Reply(repo, first.id, ["ben@example.com", "cy@example.com"], "Ben?");
    await service.Ask(repo, short(1), ["ben@example.com"], "plan.md#AC-1", "Enough?");
    await sent.syncs(5);
    expect((await service.Plan(repo, short(1))).messages.map(({ body, to, ref, reply_to }) => [body, to.length, ref, reply_to === first.id])).toEqual([
      ["Looks right.", 0, "plan.md#approach", false],
      ["Whole plan.", 0, "", false],
      ["Yes.", 0, "", true],
      ["Ben?", 2, "", true],
      ["Enough?", 1, "plan.md#AC-1", false],
    ]);
  });

  it("carry the refusal", async () => {
    const { service } = newService();
    await expect(service.Ask(await solo([draft(1)]), short(1), ["bob"], "", "?")).rejects.toThrow(/^"bob" is neither an email address nor ai$/);
  });

  it("record an answer word for word and a skip; an empty answer writes nothing", async () => {
    const repo = await solo([draft(1, { 8: asks("ana@example.com"), 9: asks("ana@example.com") })]);
    const { service, sent } = newService();
    await expect(service.AnswerQuestion(repo, id(1, 8), "  ")).rejects.toThrow("give the answer");
    expect(await service.AnswerQuestion(repo, id(1, 8), "Per \"user\"")).toMatchObject({ body: "Per \"user\"", agent: "" });
    await service.SkipQuestion(repo, id(1, 9));
    await sent.syncs(2);
    expect((await service.Plan(repo, short(1))).messages.slice(0, 2).map((m) => [m.answered, !!m.skipped_by])).toEqual([[true, false], [true, true]]);
  });
});

// Issue #61: an edit needs no Claude, and others get it with the next sync.
describe("an edit of a draft", () => {
  it("is saved and shared, and a refusal is not", async () => {
    const repo = await solo([draft(1)]);
    const { service, sent } = newService();
    const { plan, intent } = await service.Plan(repo, short(1));
    await service.SavePlan(repo, short(1), plan!.replace("Refunds.", "Gifts."), plan!);
    await service.SaveIntent(repo, short(1), intent.replace("Text.", "Words."), intent);
    await sent.syncs(2);
    const saved = await service.Plan(repo, short(1));
    expect([saved.plan, saved.intent]).toEqual([plan!.replace("Refunds.", "Gifts."), intent.replace("Text.", "Words.")]);
    await expect(service.SavePlan(repo, short(1), "Nothing.", saved.plan!)).rejects.toThrow('missing section "## Tasks"');
    await expect(service.SaveIntent(repo, short(1), intent, intent)).rejects.toThrow("somebody changed the Intent");
    expect(sent.sync).toHaveLength(2);
    expect(sent.firstmate).toEqual([]);
  });
});

describe("sync", () => {
  it("says why it failed in one line, and that a clone in Local mode has none", async () => {
    const { service, sent } = newService();
    expect(await service.SyncNow(tempDir())).toMatchObject({ ok: false, changed: false, conflict: false, conflicts: [], local: false, error: expect.stringMatching(/^not a git repository[^\n]*$/) as string });
    const repo = await solo([draft(1)]);
    expect(await service.SyncNow(repo)).toEqual({ repository: repo, ok: true, changed: false, error: "", conflict: false, conflicts: [], local: true, at: expect.stringMatching(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/) as string });
    expect(sent.sync).toHaveLength(2);
  });

  it("runs one at a time", async () => {
    let now = 0;
    let most = 0;
    const { service } = newService();
    syncsAs(service, async () => {
      most = Math.max(most, ++now);
      await new Promise((r) => setTimeout(r, 5));
      now--;
      return {};
    });
    await Promise.all([service.SyncNow("A"), service.SyncNow("A"), service.SyncNow("B")]);
    expect(most).toBe(1);
  });

  it("runs at once and on the timer while focused, for the repository opened last", async () => {
    expect(timing).toEqual({ sync: 15_000, finished: 60_000, work: 5_000, merge: 60_000, away: 15_000, idle: 60_000, wakeShown: 1_000 });
    const repos: string[] = [];
    const { service, sent } = newService({ timing: { sync: 20 } });
    syncsAs(service, async (dir) => (repos.push(dir), {}));
    await service.OpenRepository("A");
    await sent.syncs(3);
    await service.SetFocused(false);
    const before = repos.length;
    await new Promise((r) => setTimeout(r, 120));
    expect(repos.length).toBeLessThanOrEqual(before + 1); // one may have begun
    await service.SetFocused(true);
    await service.OpenRepository("B");
    await waitFor(() => repos.filter((r) => r === "B").length >= 3);
    expect(repos.slice(repos.indexOf("B"))).not.toContain("A");
  });
});

// AC-5: closing waits for what still runs, so that on Windows no write or its
// sync is cut off, and starts nothing after it.
it("lets a write and its sync end before it closes", async () => {
  const repo = await solo([draft(1)]);
  const { service, sent } = newService({ timing: { sync: 10 } });
  await service.OpenRepository(repo);
  await sent.syncs(1);
  const comment = service.Comment(repo, short(1), "", "Last words.");
  await service.StopAll();
  await expect(comment).resolves.toMatchObject({ body: "Last words." });
  const syncs = sent.sync.length;
  await new Promise((r) => setTimeout(r, 100));
  expect(sent.sync).toHaveLength(syncs);
  expect(sent.sync.at(-1)).toMatchObject({ ok: true });
});

// Plan bfc-efwv T-2: a restart for an update names the running turns, stops
// them, and a restart that fails leaves the app working.
it("names the running turns, stops for a restart and resumes", async () => {
  const repo = tempDir();
  write(repo, { "firstmate.echo": "", "firstmate.hang": "", "answer.hang": "" });
  const { service, sent } = newService();
  await service.OpenRepository(repo);
  await sent.syncs(1);
  expect(service.RunningTurns()).toEqual([]);
  await service.Answer(repo, "bfc-aaaa", "01Q");
  await service.SendToFirstmate(repo, "Plan an export\nas CSV");
  await service.SendToFirstmate(repo, "and then this");
  expect(service.RunningTurns()).toEqual(['the First mate\'s turn on "Plan an export"', "1 message waiting for the First mate", "Claude's answer on bfc-aaaa"]);

  const resume = await service.StopForRestart();
  expect(service.RunningTurns()).toEqual([]);
  await expect(service.SendToFirstmate(repo, "too late")).rejects.toThrow("closing");

  remove(repo, "firstmate.hang");
  remove(repo, "answer.hang");
  resume();
  await sent.syncs(2);
  const id = await service.SendToFirstmate(repo, "again");
  await waitFor(() => sent.firstmate.find((e) => e.kind === "answered" && e.id === id));
});
