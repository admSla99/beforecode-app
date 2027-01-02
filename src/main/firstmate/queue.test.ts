import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { calls, lines, remove, tempDir, waitFor, write } from "../../../test/fake";
import { newService, Sent, syncsAs } from "../../../test/service";
import { asks, config, draft, id, short, solo } from "../../../test/solo";
import { plainEnvironment } from "../../../test/repository";
import { said } from "../../../test/fake";
import { Firstmate } from "./queue";
import type { Service } from "../service";

beforeAll(() => plainEnvironment(tempDir()));
const asleep = '{"woke":false}\n';
const summary = (sent: Sent) => sent.firstmate.map((e) => `${e.kind}:${e.id}`).join(" ");
const wait = (sent: Sent, kind: string, id: number) => waitFor(() => sent.firstmate.find((e) => e.kind === kind && e.id === id)!);
const wakes = (repo: string) => calls(repo).filter((c) => c === "firstmate|wake|--json").length;
const settled = () => new Promise((r) => setTimeout(r, 250));

// Plan bfc-5gmf AC-5: the window finds the turn of a wake in the log by this time.
it("says when the run of a wake began, not when the window hears of it", async () => {
  const repo = tempDir();
  write(repo, { "firstmate.json": '{"kind":"reply","text":"News."}\n', "firstmate.hang": "" });
  const sent = new Sent();
  const queue = new Firstmate(sent.emit, 400, said().turn);
  queue.wake(repo);
  await wait(sent, "started", 1);
  expect(Date.now() - Date.parse(sent.firstmate[0].at)).toBeGreaterThanOrEqual(390);
  remove(repo, "firstmate.hang");
  expect((await wait(sent, "answered", 1)).at).toBe(sent.firstmate[0].at);
});

it("says when the run of a message began, not when it came", async () => {
  const repo = tempDir();
  write(repo, { "firstmate.echo": "", "firstmate.hang": "" });
  const { service, sent } = newService();
  await service.SendToFirstmate(repo, "yes");
  await service.SendToFirstmate(repo, "yes");
  await wait(sent, "started", 1);
  await settled();
  remove(repo, "firstmate.hang");
  const [ended, began] = [await wait(sent, "answered", 1), await wait(sent, "started", 2)];
  const came = sent.firstmate.find((e) => e.kind === "queued" && e.id === 2)!;
  expect(Date.parse(began.at)).toBeGreaterThan(Date.parse(came.at) + 200);
  expect(Date.parse(began.at)).toBeGreaterThan(Date.parse(ended.at));
});

describe("messages", () => {
  it("run one at a time in the order sent", async () => {
    const repo = tempDir();
    write(repo, { "firstmate.echo": "", "firstmate.hang": "" });
    const { service, sent } = newService();
    expect(await service.SendToFirstmate(repo, "first")).toBe(1);
    await waitFor(() => lines(repo, "firstmate.trace").length);
    await service.SendToFirstmate(repo, "second");
    await service.SendToFirstmate(repo, "third");
    expect(summary(sent)).toBe("queued:1 started:1 queued:2 queued:3");
    expect(lines(repo, "firstmate.trace")).toHaveLength(1);
    expect(sent.firstmate[2]).toEqual({ seq: 3, id: 2, at: expect.any(String), repository: repo, kind: "queued", wake: false, message: "second", reply: "", error: "" });

    remove(repo, "firstmate.hang");
    await wait(sent, "answered", 3);
    expect(summary(sent)).toBe("queued:1 started:1 queued:2 queued:3 answered:1 started:2 answered:2 started:3 answered:3");
    expect(sent.firstmate.filter((e) => e.kind === "answered").map((e) => e.reply)).toEqual(["echo: first", "echo: second", "echo: third"]);
    expect(lines(repo, "firstmate.trace")).toEqual(["first", "second", "third"].flatMap((m) => [`start|firstmate|-m|${m}|--json`, `end|firstmate|-m|${m}|--json`]));
  });

  it("show only the final reply", async () => {
    const repo = tempDir();
    write(repo, {
      "firstmate.json": '{"kind":"text","text":"Let me look."}\n{"kind":"tool_use","tool":"Bash","tool_id":"t1","input":{"command":"bfc list"}}\n{"kind":"reply","text":"Two plans wait for you."}\n',
    });
    const { service, sent } = newService();
    await service.SendToFirstmate(repo, "what is up?");
    expect(await wait(sent, "answered", 1)).toMatchObject({ reply: "Two plans wait for you.", message: "what is up?" });
    expect(JSON.stringify(sent.firstmate)).not.toMatch(/Let me look|Bash/);
    expect(calls(repo)).toEqual(["firstmate|-m|what is up?|--json"]);
  });

  it("show the first line of an error, and the next one still runs", async () => {
    const repo = tempDir();
    write(repo, { "firstmate.err": "Error: a First mate turn is running in this clone\nmore\n" });
    const { service, sent } = newService();
    await service.SendToFirstmate(repo, "hi");
    expect((await wait(sent, "failed", 1)).error).toBe("a First mate turn is running in this clone");
    remove(repo, "firstmate.err");
    write(repo, { "firstmate.echo": "" });
    await service.SendToFirstmate(repo, "again");
    await wait(sent, "answered", 2);
    await expect(service.SendToFirstmate(repo, " \n")).rejects.toThrow("give the First mate a message");
  });

  it("say when there was no reply", async () => {
    const repo = tempDir();
    write(repo, { "firstmate.json": asleep });
    const { service, sent } = newService();
    await service.SendToFirstmate(repo, "hi");
    expect((await wait(sent, "failed", 1)).error).toBe("the First mate gave no reply");
  });
});

it("reads the conversation of the clone, without a line that was cut off", async () => {
  const repo = tempDir();
  execFileSync("git", ["init", "-q"], { cwd: repo });
  const { service } = newService();
  expect(await service.FirstmateLog(repo)).toEqual([]);
  const folder = join(repo, ".git", "beforecode", "firstmate");
  mkdirSync(folder, { recursive: true });
  // The lines of bfc and of the app.
  write(folder, {
    "log.jsonl": `{"at":"2026-12-20T10:00:00Z","message":"hi","reply":"Hello.","events":[{"kind":"text","text":"Thinking."},{"kind":"tool_use","tool":"Bash","input":{"command":"bfc inbox"}},{"kind":"result","text":"Hello."}]}
{"at":"2026-12-20T10:05:00Z","message":"again","reply":"","events":null,"error":"rate limited"}
{"at":"2026-12-20T10:06:00Z","mess`,
  });
  const log = await service.FirstmateLog(repo);
  expect(log).toMatchObject([{ message: "hi", reply: "Hello.", error: "", events: [{}, { tool: "Bash" }, {}] }, { error: "rate limited", events: [] }]);
  expect(log).toHaveLength(2);
  await expect(service.FirstmateLog(tempDir())).rejects.toThrow("not a git repository");
});

describe("wakes", () => {
  it("show nothing, or the reply with no message above it", async () => {
    const repo = tempDir();
    write(repo, { "firstmate_wake_--json.json": asleep });
    const { service, sent } = newService({ autoWake: true });
    let changed = false;
    syncsAs(service, async () => ({ changed }));
    await service.OpenRepository(repo);
    await waitFor(() => wakes(repo) === 1);
    await settled();
    expect(sent.firstmate).toEqual([]);

    write(repo, { "firstmate_wake_--json.json": '{"kind":"text","text":"Checking."}\n{"kind":"reply","text":"Ana answered your Question; the Grill goes on."}\n' });
    changed = true;
    await service.SyncNow(repo);
    expect(await wait(sent, "answered", 2)).toMatchObject({ wake: true, message: "", reply: "Ana answered your Question; the Grill goes on." });
    expect(sent.firstmate.map((e) => e.kind)).not.toContain("queued");
  });

  it("show the working mark when slow, and take it back when nothing came of it", async () => {
    const repo = tempDir();
    write(repo, { "firstmate.delay": "", "firstmate_wake_--json.json": asleep });
    const sent = new Sent();
    new Firstmate(sent.emit, 10, said().turn).wake(repo);
    await wait(sent, "idle", 1);
    expect(summary(sent)).toBe("started:1 idle:1");
  });

  it("come when a repository opens and after a sync that brings changes", async () => {
    const repo = tempDir();
    write(repo, { "firstmate_wake_--json.json": asleep });
    const { service } = newService({ autoWake: true });
    let changed = false;
    syncsAs(service, async () => ({ changed }));
    await service.SyncNow(repo);
    await settled();
    expect(wakes(repo)).toBe(0);
    changed = true;
    await service.SyncNow(repo);
    await waitFor(() => wakes(repo) === 1);
    changed = false;

    const opened = tempDir();
    write(opened, { "firstmate_wake_--json.json": asleep });
    await service.OpenRepository(opened);
    await waitFor(() => wakes(opened) === 1);
    await settled();
    expect([wakes(repo), wakes(opened)]).toEqual([1, 1]);
  });

  it.each<[string, (s: Service, repo: string) => Promise<unknown>]>([
    ["reply", (s, repo) => s.Reply(repo, id(1, 9), [], "Yes.")],
    ["submit", (s, repo) => s.Submit(repo, short(1))],
    ["approve", async (s, repo) => s.Approve(repo, short(2), "")],
    ["answer", (s, repo) => s.AnswerQuestion(repo, id(1, 9), "Per user")],
    ["skip", (s, repo) => s.SkipQuestion(repo, id(1, 9))],
  ])("come once after the app's own %s", async (_name, act) => {
    const repo = await solo([{ ...draft(1, { 9: asks("ana@example.com") }), ...draft(2) }], config("", 0));
    write(repo, { "firstmate_wake_--json.json": asleep });
    const { service, sent } = newService({ autoWake: true });
    await act(service, repo);
    await sent.syncs(1);
    await waitFor(() => wakes(repo) >= 1);
    await settled();
    expect(wakes(repo)).toBe(1);
  });

  it("do not come after a comment or a Question", async () => {
    const repo = await solo([draft(1)]);
    write(repo, { "firstmate_wake_--json.json": asleep });
    const { service, sent } = newService({ autoWake: true });
    await service.Comment(repo, short(1), "", "Hm.");
    await service.Ask(repo, short(1), ["ben@example.com"], "", "Ben?");
    await sent.syncs(2);
    await settled();
    expect(wakes(repo)).toBe(0);
  });

  it("behind a turn are one", async () => {
    const repo = tempDir();
    write(repo, { "firstmate.hang": "", "firstmate_wake_--json.json": asleep });
    const sent = new Sent();
    const firstmate = new Firstmate(sent.emit, 1000, said().turn);
    firstmate.send(repo, "busy");
    for (let i = 0; i < 3; i++) firstmate.wake(repo);
    remove(repo, "firstmate.hang");
    await waitFor(() => wakes(repo) === 1);
    await settled();
    expect(wakes(repo)).toBe(1);
    expect(lines(repo, "firstmate.trace")).toHaveLength(4);
  });
});

// Issue #66: what a client gets that did not hear the events.
describe("so far", () => {
  const brief = async (service: Service, repo: string) => (await service.FirstmateSoFar(repo)).events.map((e) => `${e.kind}:${e.id}`).join(" ");

  it("has each message with its last event, and the number of the last event", async () => {
    const [repo, other] = [tempDir(), tempDir()];
    write(repo, { "firstmate.echo": "", "firstmate.hang": "" });
    const { service, sent } = newService();
    expect(await service.FirstmateSoFar(repo)).toEqual({ seq: 0, events: [] });
    await service.SendToFirstmate(repo, "first");
    await service.SendToFirstmate(repo, "second");
    await waitFor(() => lines(repo, "firstmate.trace").length);
    expect(await brief(service, repo)).toBe("started:1 queued:2");
    expect(await brief(service, other)).toBe("");
    remove(repo, "firstmate.hang");
    await wait(sent, "answered", 2);
    const { seq, events } = await service.FirstmateSoFar(repo);
    expect(events).toMatchObject([{ id: 1, kind: "answered", reply: "echo: first" }, { id: 2, kind: "answered", message: "second", reply: "echo: second" }]);
    expect(sent.firstmate.map((e) => e.seq)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(seq).toBe(6);
  });

  it("has no wake that said nothing, and no message that was dropped", async () => {
    const repo = tempDir();
    write(repo, { "firstmate.hang": "", "firstmate_wake_--json.json": asleep });
    const sent = new Sent();
    const firstmate = new Firstmate(sent.emit, 0, said().turn);
    firstmate.wake(repo);
    await wait(sent, "started", 1);
    expect(firstmate.soFar(repo).events).toMatchObject([{ id: 1, kind: "started", wake: true }]);
    remove(repo, "firstmate.hang");
    await wait(sent, "idle", 1);
    expect(firstmate.soFar(repo).events).toEqual([]);
    write(repo, { "firstmate.hang": "" });
    firstmate.send(repo, "runs");
    firstmate.send(repo, "waits");
    await firstmate.close();
    expect(firstmate.soFar(repo).events).toMatchObject([{ id: 2, kind: "stopped" }]);
  });

  it("keeps the last 20", async () => {
    const repo = tempDir();
    write(repo, { "firstmate.echo": "" });
    const { service, sent } = newService();
    for (let i = 0; i < 25; i++) await service.SendToFirstmate(repo, `${i}`);
    await wait(sent, "answered", 25);
    expect((await service.FirstmateSoFar(repo)).events.map((e) => e.id)).toEqual(Array.from({ length: 20 }, (_, i) => i + 6));
  });
});

// Issue #77: a First mate works for one clone, so a long turn there holds up no other.
describe("two repositories", () => {
  const two = async () => {
    const repos = [tempDir(), tempDir()] as const;
    for (const repo of repos) write(repo, { "firstmate.echo": "", "firstmate.hang": "", "firstmate_wake_--json.json": asleep });
    const { service, sent } = newService();
    for (const repo of repos) await service.SendToFirstmate(repo, "long");
    await waitFor(() => repos.every((repo) => lines(repo, "firstmate.trace").length));
    return { repos, service, sent };
  };

  it("have turns at the same time, and each its own order", async () => {
    const { repos: [shop, web], service, sent } = await two();
    await service.SendToFirstmate(shop, "shop 2");
    await service.SendToFirstmate(web, "web 2");
    remove(web, "firstmate.hang");
    await wait(sent, "answered", 4);
    const of = (repo: string) => sent.firstmate.filter((e) => e.repository === repo).map((e) => `${e.kind}:${e.id}`).join(" ");
    expect(of(web)).toBe("queued:2 started:2 queued:4 answered:2 started:4 answered:4");
    expect(of(shop)).toBe("queued:1 started:1 queued:3");
    expect(lines(shop, "firstmate.trace")).toHaveLength(1);
  });

  it("are stopped one by one", async () => {
    const { repos: [shop, web], service, sent } = await two();
    await service.StopFirstmate(web);
    expect(sent.firstmate.filter((e) => e.kind === "stopped").map((e) => e.repository)).toEqual([web]);
    expect(service.RunningTurns()).toEqual(['the First mate\'s turn on "long"']);
    await service.StopFirstmate(tempDir()); // one without a turn
    remove(shop, "firstmate.hang");
    expect(await wait(sent, "answered", 1)).toMatchObject({ repository: shop });
  });

  it("are both stopped on closing, and named before it", async () => {
    const { repos: [shop, web], service, sent } = await two();
    await service.SendToFirstmate(shop, "waits");
    await service.SendToFirstmate(web, "waits");
    expect(service.RunningTurns()).toEqual(['the First mate\'s turn on "long"', 'the First mate\'s turn on "long"', "2 messages waiting for the First mate"]);
    await service.StopAll();
    expect(sent.firstmate.filter((e) => e.kind === "stopped").map((e) => e.id)).toEqual([1, 2]);
    expect(sent.firstmate.filter((e) => e.kind === "started")).toHaveLength(2);
  });
});

it("is one for all worktrees of a clone, which share its session", async () => {
  const repo = tempDir();
  const git = (...args: string[]) => execFileSync("git", args, { cwd: repo });
  git("init", "-q");
  git("-c", "user.name=Ana", "-c", "user.email=ana@example.com", "commit", "-q", "--allow-empty", "-m", "first");
  const other = join(tempDir(), "other");
  git("worktree", "add", "-q", other);
  for (const dir of [repo, other]) write(dir, { "firstmate.echo": "", "firstmate.hang": "" });
  const { service, sent } = newService();
  await service.SendToFirstmate(repo, "one");
  await service.SendToFirstmate(other, "two");
  await wait(sent, "started", 1);
  await settled();
  expect(summary(sent)).toBe("queued:1 started:1 queued:2");
  remove(repo, "firstmate.hang");
  await wait(sent, "started", 2);
  expect(summary(sent)).toBe("queued:1 started:1 queued:2 answered:1 started:2");
});

describe("stopping", () => {
  it("interrupts the running turn, and the next message goes on", async () => {
    const repo = tempDir();
    write(repo, { "firstmate.hang": "", "firstmate.echo": "" });
    const { service, sent } = newService();
    await service.SendToFirstmate(repo, "stuck");
    await waitFor(() => lines(repo, "firstmate.trace").length);
    await service.SendToFirstmate(repo, "next");
    await service.StopFirstmate(repo);
    expect(sent.firstmate.filter((e) => e.id === 1).map((e) => e.kind)).toEqual(["queued", "started", "stopped"]);
    remove(repo, "firstmate.hang");
    await wait(sent, "answered", 2);
  });

  // AC-5: closing the window.
  it("ends the turn on closing, drops what waits and takes no more", async () => {
    const repo = tempDir();
    write(repo, { "firstmate.hang": "" });
    const { service, sent } = newService();
    await service.SendToFirstmate(repo, "running");
    await waitFor(() => lines(repo, "firstmate.trace").length);
    await service.SendToFirstmate(repo, "waiting");
    await service.StopAll();
    expect(summary(sent)).toBe("queued:1 started:1 queued:2 stopped:1");
    await expect(service.SendToFirstmate(repo, "late")).rejects.toThrow("the app is closing");
    await settled();
    expect(lines(repo, "firstmate.trace").join()).not.toContain("waiting");
  });
});
