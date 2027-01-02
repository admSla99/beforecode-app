// Several repositories that are open at once, for several clients (#65).
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { lines, tempDir, waitFor, write } from "../../test/fake";
import { plainEnvironment } from "../../test/repository";
import { newService, syncsAs, type Sent } from "../../test/service";
import type { Service } from "./service";
import { changeSettings, readSettings } from "./settings";

beforeAll(() => plainEnvironment(tempDir()));

const rest = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** clone is an empty clone whose crewmates and work Said answers. */
function clone(files: Record<string, string> = {}): string {
  const dir = tempDir();
  execFileSync("git", ["init", "-q"], { cwd: dir });
  write(dir, { "work.json": '{"plans":[]}', "sync.json": "", "crew_status_--json.json": '{"crewmates":[],"finished":[]}', ...files });
  return dir;
}

/** synced has the service note each sync in place of running it. */
function synced(service: Service): string[] {
  const dirs: string[] = [];
  syncsAs(service, async (dir) => (dirs.push(dir), {}));
  return dirs;
}

const count = (dirs: string[], dir: string) => dirs.filter((one) => one === dir).length;
const wakes = (dir: string) => lines(dir, "calls.log").filter((l) => l === "firstmate|wake|--json").length;
const stuck = (at: string) => JSON.stringify({
  crewmates: [{ id: "bfc-1aaa/T-1", short_id: "bfc-1aaa", task: "T-1", state: "stuck", last_activity: at, report: { id: "01R", kind: "stuck" } }],
  finished: [],
});
const turns = (sent: Sent, repository: string) => sent.turn.filter((e) => e.repository === repository).map((e) => e.kind);

describe("several open repositories", () => {
  it("all sync, the one on the screen more often", async () => {
    const { service } = newService({ timing: { sync: 20, idle: 200 } });
    const dirs = synced(service);
    await service.OpenRepository("A");
    await service.OpenRepository("B");
    await waitFor(() => count(dirs, "A") >= 4);
    expect(count(dirs, "B")).toBeGreaterThan(count(dirs, "A"));
  });

  it("wake the First mate of the one that is not shown, which still looks at its crewmates", async () => {
    const [a, b] = [clone(), clone()];
    const { service, sent } = newService({ autoWake: true, timing: { work: 20, away: 20, idle: 40 } });
    syncsAs(service, async () => ({}));
    await service.OpenRepository(a);
    await service.OpenRepository(b);
    await waitFor(() => wakes(a) === 1 && wakes(b) === 1);
    write(a, { "crew_status_--json.json": stuck(new Date().toISOString()) });
    await waitFor(() => wakes(a) === 2);
    expect(sent.crew.some((c) => c.repository === a && c.crewmates.length === 1)).toBe(true);
    expect(wakes(b)).toBe(1);
  });

  it("go on when one is closed or its folder is gone", async () => {
    const { service } = newService({ timing: { sync: 20, idle: 20, away: 20, work: 20 } });
    const dirs = synced(service);
    const gone = join(tempDir(), "gone");
    await service.OpenRepository("A");
    await service.OpenRepository(gone);
    await service.OpenRepository("B");
    await service.CloseRepository("A");
    await rest(50); // a sync may have begun
    const before = count(dirs, "A");
    const others = count(dirs, "B");
    await waitFor(() => count(dirs, "B") >= others + 4);
    expect(count(dirs, "A")).toBe(before);
  });

  // At a quit right after the start the window still opens those of its list.
  it("do not hold up the end of the app when one opens meanwhile, and open again when it goes on", async () => {
    const { service } = newService({ timing: { sync: 20, idle: 20 } });
    const dirs = synced(service);
    await service.OpenRepository("A");
    let ended = false;
    const stopping = service.StopForRestart().then((resume) => ((ended = true), resume));
    await service.OpenRepository("B");
    await service.FollowRepository("C");
    await waitFor(() => ended, 3_000);
    const before = dirs.length;
    await rest(80);
    expect(dirs).toHaveLength(before);
    (await stopping)();
    await waitFor(() => ["A", "B", "C"].every((dir) => dirs.slice(before).includes(dir)));
  });

  it("are open again after a restart, and after one that did not come, but not one that was closed", async () => {
    const settings = join(tempDir(), "settings.json");
    const [a, b, closed] = [clone(), clone(), clone()];
    const { service } = newService({ settings, timing: { idle: 20 } });
    const dirs = synced(service);
    for (const dir of [a, b, closed]) {
      await service.OpenRepository(dir);
      await service.RememberRepository(dir);
    }
    await service.OpenRepository(tempDir()); // it did not open, so the window does not keep it
    await service.CloseRepository(closed);
    expect(await service.LastRepository()).toBe(b); // the one on the screen was closed

    const resume = await service.StopForRestart();
    const stopped = dirs.length;
    await rest(80);
    expect(dirs).toHaveLength(stopped);
    resume();
    await waitFor(() => dirs.slice(stopped).includes(a) && dirs.slice(stopped).includes(b));
    await service.StopAll();

    expect(readSettings(settings).repositories).toEqual([b, a]);
    const next = newService({ settings }).service;
    const again = synced(next);
    next.OpenAgain();
    await waitFor(() => again.length >= 2);
    expect(again.sort()).toEqual([a, b].sort());
  });
});

describe("a repository that is not on the screen", () => {
  // Issue #76
  it("is open after an update from an app with the menu, and tells of its crewmates once more", async () => {
    const settings = join(tempDir(), "settings.json");
    const [a, b] = [clone({ "crew_status_--json.json": stuck("2026-01-01T00:00:00Z") }), clone()];
    changeSettings(settings, { repository: b, repositories: [b, a] });
    const { service, sent } = newService({ settings, timing: { away: 20, idle: 20 } });
    synced(service);
    service.OpenAgain();
    const told = () => sent.crew.filter((c) => c.repository === a).length;
    await waitFor(() => told() === 1);
    await rest(100);
    expect(told()).toBe(1);
    await service.FollowRepository(a); // the window came later
    await waitFor(() => told() === 2);
  });

  it("reports a change of its work", async () => {
    const [a, b] = [clone(), clone()];
    const { service, sent } = newService({ timing: { work: 20, away: 20 } });
    synced(service);
    await service.Work(a);
    await service.FollowRepository(a);
    await service.OpenRepository(b);
    await rest(100);
    expect(sent.work.filter((w) => w.repository === a)).toEqual([]);
    write(a, { "work.json": JSON.stringify({ plans: [{ short_id: "bfc-1aaa", title: "Plan", state: "in-progress", phase: null, tasks: [], steps: [] }] }) });
    await waitFor(() => sent.work.some((w) => w.repository === a && w.plans.length === 1));
  });
});

describe("an answer of Claude", () => {
  it("belongs to its repository, also with the same Short ID in another", async () => {
    const [a, b] = [clone({ "answer.hang": "" }), clone({ "answer.hang": "" })];
    const { service, sent } = newService();
    await service.Answer(a, "bfc-1aaa", "01A");
    await service.Answer(b, "bfc-1aaa", "01B");
    expect([await service.Answering(a, "bfc-1aaa"), await service.Answering(b, "bfc-1aaa")]).toEqual(["01A", "01B"]);
    await service.StopAnswer(a, "bfc-1aaa");
    expect([turns(sent, a), turns(sent, b)]).toEqual([["started", "stopped"], ["started"]]);
    expect(await service.Answering(b, "bfc-1aaa")).toBe("01B");
  });

  it("stops when its plan is left, and not when another repository is shown", async () => {
    const [a, b] = [clone({ "answer.hang": "" }), clone()];
    const { service, sent } = newService();
    await service.OpenRepository(a);
    await service.ShowPlan(a, "bfc-1aaa");
    await service.Answer(a, "bfc-1aaa", "01A");
    await service.ShowPlan(a, "bfc-1aaa"); // the same once more
    await service.OpenRepository(b);
    await service.ShowPlan(b, "bfc-2bbb");
    await service.ShowPlan(b, "");
    expect(turns(sent, a)).toEqual(["started"]);
    await service.OpenRepository(a);
    await service.ShowPlan(a, "bfc-1aaa");
    await service.ShowPlan(a, "");
    expect(turns(sent, a)).toEqual(["started", "stopped"]);
  });

  it("goes on while another client shows the plan, and Stop ends it for both", async () => {
    const a = clone({ "answer.hang": "" });
    const { service, sent } = newService();
    const phone = service.client();
    await service.ShowPlan(a, "bfc-1aaa");
    await phone.ShowPlan(a, "bfc-1aaa");
    await service.Answer(a, "bfc-1aaa", "01A");
    await service.ShowPlan(a, "");
    expect(turns(sent, a)).toEqual(["started"]);
    phone.leave(); // it goes away, which is no leaving of the plan
    expect(await service.Answering(a, "bfc-1aaa")).toBe("01A");
    await service.ShowPlan(a, "bfc-1aaa");
    await service.client().ShowPlan(a, "bfc-1aaa");
    await service.StopAnswer(a, "bfc-1aaa");
    expect(turns(sent, a)).toEqual(["started", "stopped"]);
  });
});

// Issue #68: the page on a device follows the list of the window.
it("tells when a repository comes into the list or goes out of it", async () => {
  const { service, sent } = newService();
  synced(service);
  await service.RememberRepository("A");
  await service.RememberRepository("B");
  await service.RememberRepository("A"); // it is there already
  await service.CloseRepository("A");
  expect(sent.repositories).toEqual([
    { repository: "A", repositories: ["A"] },
    { repository: "B", repositories: ["B", "A"] },
    { repository: "A", repositories: ["B"] },
  ]);
});

// Issue #66: a client may be away while the app starts again.
it("numbers the work on from before a restart", async () => {
  const a = clone();
  const before = (await newService().service.Work(a)).seq;
  await rest(30);
  expect((await newService().service.Work(a)).seq).toBeGreaterThan(before);
});

describe("several clients", () => {
  it("share the loops of a repository, and wake its First mate once", async () => {
    const a = clone();
    const { service } = newService({ autoWake: true, timing: { sync: 100 } });
    const dirs = synced(service);
    const phone = service.client(true);
    const began = Date.now();
    await service.OpenRepository(a);
    await phone.OpenRepository(a);
    await waitFor(() => wakes(a) === 1);
    await rest(1_000);
    expect(wakes(a)).toBe(1);
    // One sync for each that shows it, and then those of one loop.
    const ticks = Math.ceil((Date.now() - began) / 100);
    expect(dirs.length).toBeLessThanOrEqual(2 + ticks);
  });

  it("have the repository looked at often while one with the focus shows it", async () => {
    const { service } = newService({ timing: { sync: 20 } });
    const dirs = synced(service);
    const phone = service.client();
    await service.OpenRepository("A");
    await phone.OpenRepository("B");
    await rest(150);
    expect(count(dirs, "B")).toBe(1); // without the focus
    await phone.SetFocused(true);
    await waitFor(() => count(dirs, "B") >= 4);
    const before = count(dirs, "A");
    await waitFor(() => count(dirs, "A") >= before + 3);
    phone.leave();
    await rest(50);
    const left = count(dirs, "B");
    await rest(150);
    expect(count(dirs, "B")).toBe(left);
  });

  it("leave what they opened open", async () => {
    const { service } = newService({ timing: { idle: 20 } });
    const dirs = synced(service);
    const phone = service.client(true);
    await phone.OpenRepository("B");
    phone.leave();
    const before = dirs.length;
    await waitFor(() => dirs.length >= before + 3);
  });
});

describe("what waits for the developer, for the notifications", () => {
  it("is read without taking a change away from the clients, and says who looks", async () => {
    const a = clone({ "inbox.json": JSON.stringify({ identity: { name: "Ada", email: "ada@example.com" }, reviews: [{ plan: "01", short_id: "bfc-1aaa", title: "Pay" }] }) });
    const { service, sent } = newService({ timing: { work: 20 } });
    syncsAs(service, async () => ({}));
    const phone = service.client();
    await service.SetFocused(true);
    await service.OpenRepository(a);
    await waitFor(() => sent.work.length === 1);
    write(a, { "work.json": JSON.stringify({ viewer: { name: "Ada", email: "ada@example.com" }, plans: [{ id: "02", short_id: "bfc-2bbb", title: "Idea", state: "approved", phase: { name: "ready", message: "", waits_on: [{ name: "Ada", email: "ADA@example.com" }] } }] }) });
    expect((await service.Waiting(a)).map(({ kind, plan }) => `${kind} ${plan}`)).toEqual(["Plan to review bfc-1aaa", "Plan waits for you bfc-2bbb"]);
    await waitFor(() => sent.work.length === 2);
    expect(service.Watched(a)).toBe(true);
    await service.SetFocused(false);
    expect(service.Watched(a)).toBe(false);
    await phone.OpenRepository(a);
    await phone.SetFocused(true);
    expect([service.Watched(a), service.Watched("other")]).toEqual([true, false]);
  });
});
