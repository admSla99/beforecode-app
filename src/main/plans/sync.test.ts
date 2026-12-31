import { appendFileSync, chmodSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, expect, it } from "vitest";
import { tempDir, waitFor } from "../../../test/fake";
import { newService } from "../../../test/service";
import { fakeGitHub, pull } from "../../../test/github";
import { commitPlans, random, ulids } from "../../../test/plansRef";
import { clone, git, newProject, plainEnvironment, planMD, slow } from "../../../test/repository";
import { approve, by, joined, submit, edit as editPlan } from "../../../test/terminal";
import { PlanReader } from "./reader";
import { GitError } from "./git";
import { ConflictError, fetchRaced, pushRaced, syncPlans } from "./sync";
import { PlanWriter } from "./writer";

const seed = Number(process.env.PLANS_SEED || 1);
const r = random(seed);
const ulid = ulids(r);
const ref = "refs/beforecode/plans";

beforeAll(() => plainEnvironment(tempDir()));

const tip = (dir: string) => git(dir, "rev-parse", ref);
const words = (call: Promise<unknown>) => call.then(() => "", (e: Error) => e.message);
const bodies = async (dir: string, id: string) => (await new PlanReader().plan(dir, id)).messages.map((m) => m.body).sort();
const say = (dir: string, id: string, text: string) => new PlanWriter(new PlanReader()).comment(dir, id, "", text);

/** team is Ana and Ben, who both have the plan of Ana, and their remote. */
async function team() {
  const parent = tempDir();
  const { remote, ana, short } = await newProject(parent);
  await syncPlans(ana);
  const join = async (name: string) => {
    const dir = await clone(remote, parent, name);
    await joined(dir);
    return dir;
  };
  return { remote, ana, ben: await join("Ben"), join, short, parent };
}

it(`ends with the same plans everywhere, and loses nothing (seed ${seed})`, async () => {
  const { remote, ana, ben, join, short } = await team();
  const cy = await join("Cy");
  const sync = { [ana]: () => syncPlans(ana), [ben]: () => syncPlans(ben), [cy]: () => syncPlans(cy) };
  const said: string[] = [];
  let forward = await tip(remote);
  for (let round = 0; round < (slow ? 4 : 8); round++) {
    // Everybody writes or syncs, or both at once, in any order.
    await Promise.all([ana, ben, cy].map(async (dir, who) => {
      const text = `${who} in round ${round}`;
      const write = async () => {
        said.push(text);
        await say(dir, short, text);
      };
      const todo = r.pick([[write], [write, sync[dir]], [sync[dir]], [write, sync[dir]]]);
      if (r.chance(0.5)) await Promise.all(todo.map((step) => step()));
      else for (const step of todo) await step();
    }));
    const now = await tip(remote);
    await git(remote, "merge-base", "--is-ancestor", forward, now); // fails when it moved back
    forward = now;
  }
  for (const dir of [ana, ben, cy, ana, ben]) await sync[dir]();
  const ends = await Promise.all([remote, ana, ben, cy].map(tip));
  expect(new Set(ends).size).toBe(1);
  expect(await bodies(ana, short)).toEqual(said.sort());
  expect(said.length).toBeGreaterThan(slow ? 2 : 8);
}, 180_000);

it("says whether the plans changed, and pushes only what the remote lacks", async () => {
  const { ana, ben, short } = await team();
  const trace = join(tempDir(), "trace");
  const pushed = async (dir: string) => {
    rmSync(trace, { force: true });
    process.env.GIT_TRACE = trace;
    const changed = await syncPlans(dir).finally(() => delete process.env.GIT_TRACE);
    return [changed, readFileSync(trace, "utf8").includes("built-in: git push")];
  };
  expect(await pushed(ana)).toEqual([false, false]);
  await say(ana, short, "One.");
  expect(await pushed(ana)).toEqual([false, true]);
  expect(await pushed(ben)).toEqual([true, false]);
  await say(ana, short, "Two.");
  await say(ben, short, "Three.");
  await syncPlans(ana);
  expect(await pushed(ben)).toEqual([true, true]);
  expect(await git(ben, "log", "-1", "--format=%s %P", ref)).toMatch(/^bfc: merge origin \w+ \w+$/);
}, 180_000);

it("merges clones that were set up apart, without a common commit", async () => {
  const { ana, remote, parent, short } = await team();
  const other = await clone(remote, parent, "Dan");
  const id = ulid();
  await commitPlans(other, { "format-version": "2\n", [`plans/${id}/intent.md`]: "---\ntitle: Apart\n---\n" }, 1_763_500_000, true);
  expect(await syncPlans(other)).toBe(true);
  await syncPlans(ana);
  expect((await new PlanReader().list(ana)).map((plan) => plan.title).sort()).toEqual(["Apart", "Payments"]);
  expect((await new PlanReader().plan(other, short)).title).toBe("Payments");
}, 180_000);

it("writes nothing when both changed a document differently, until a person chose", async () => {
  const { remote, ana, ben, short } = await team();
  const edit = async (dir: string, text: string) => {
    const { plan } = await new PlanReader().plan(dir, short);
    await editPlan(dir, short, plan!.replace("Stripe.", text));
  };
  await edit(ana, "Adyen.");
  await syncPlans(ana);
  await edit(ben, "PayPal.");
  await say(ben, short, "Mine.");
  const before = await Promise.all([tip(ben), tip(remote)]);
  const error = await syncPlans(ben).catch((e: unknown) => e);
  expect(error).toBeInstanceOf(ConflictError);
  expect((error as ConflictError).paths).toEqual([expect.stringMatching(/^plans\/\w{26}\/plan\.md$/)]);
  expect(await Promise.all([tip(ben), tip(remote)])).toEqual(before);
  const { service } = newService({ said: null });
  expect(await service.SyncNow(ben)).toMatchObject({ ok: false, conflict: true, conflicts: [{ short_id: short, title: "Payments", document: "plan.md" }], error: expect.stringContaining("choose which version to keep") as string });

  await service.KeepDocuments(ben, true);
  await syncPlans(ana);
  expect((await new PlanReader().plan(ana, short)).plan).toContain("PayPal.");
  expect(await bodies(ana, short)).toEqual(["Mine."]);
  expect(await tip(ana)).toBe(await tip(remote));
}, 180_000);

it.each(["mine", "theirs"] as const)("keeps the documents of one side whole (%s), all else of both, and every version in the history", async (keep) => {
  const { remote, ana, ben, short } = await team();
  const { id } = await new PlanReader().plan(ana, short);
  const [plan, intent] = [`plans/${id}/plan.md`, `plans/${id}/intent.md`];
  // The Tasks differ at the end only, and one document is gone on one side.
  const text = (who: string) => `${planMD.replace("Stripe.", `${who}.`)}\n${who} at the end.\n`;
  await commitPlans(ana, { [plan]: text("Ana"), [intent]: null }, 1_763_600_000);
  await say(ana, short, "Of Ana.");
  await syncPlans(ana);
  await commitPlans(ben, { [plan]: text("Ben"), [intent]: "---\ntitle: Of Ben\n---\n" }, 1_763_600_000);
  await say(ben, short, "Of Ben.");
  const start = await tip(ben);
  const shown = (dir: string, path: string) => git(dir, "show", `${ref}:${path}`).catch(() => null);
  await expect(syncPlans(ben)).rejects.toMatchObject({ paths: [intent, plan] });

  let written = false;
  const beforeMove = async () => {
    if (!written) await say(ben, short, "Meanwhile.");
    written = true;
  };
  expect(await syncPlans(ben, { beforeMove }, keep)).toBe(true);
  expect([await shown(ben, plan), await shown(ben, intent)]).toEqual(keep === "theirs" ? [text("Ana").trimEnd(), null] : [text("Ben").trimEnd(), "---\ntitle: Of Ben\n---"]);
  await git(ben, "merge-base", "--is-ancestor", start, await tip(ben)); // fails when a version is lost
  expect(await git(ben, "log", "-1", "--format=%b", ref)).toBe(`Kept the ${keep === "mine" ? "local" : "remote"} version of: ${intent}, ${plan}`);
  await syncPlans(ana);
  for (const at of [remote, ana]) expect(await tip(at)).toBe(await tip(ben));
  expect(await bodies(ana, short)).toEqual(["Meanwhile.", "Of Ana.", "Of Ben."]);
}, 180_000);

it("merges and tries again when others push first, a few times only, and never forces", async () => {
  const { remote, ana, short } = await team();
  let races = 0;
  const race = (times: number) => async () => {
    if (races++ < times) await commitPlans(remote, { [`plans/races/${ulid()}.txt`]: "race\n" }, 1_763_600_000 + races);
  };
  const trace = join(tempDir(), "trace");
  process.env.GIT_TRACE = trace;
  try {
    await say(ana, short, "Mine.");
    expect(await syncPlans(ana, { beforePush: race(2) })).toBe(true);
    expect(races).toBe(3);
    expect(await tip(remote)).toBe(await tip(ana));

    races = 0;
    await say(ana, short, "Again.");
    expect(await words(syncPlans(ana, { beforePush: race(99) }))).toContain("others kept pushing");
    expect(races).toBe(5);
  } finally {
    delete process.env.GIT_TRACE;
  }
  // Nothing that was pushed in a race is gone.
  expect((await git(remote, "ls-tree", "--name-only", ref, "plans/races/")).split("\n")).toHaveLength(7);
  const pushes = readFileSync(trace, "utf8").split("\n").filter((line) => line.includes("built-in: git push"));
  expect(pushes).toHaveLength(8);
  for (const line of pushes) expect(line).toMatch(/git push --porcelain origin refs\/beforecode\/plans:refs\/beforecode\/plans$/);
}, 180_000);

it.each([false, true])("keeps a write that comes while it merges (own changes: %s)", async (own) => {
  const { ana, ben, short } = await team();
  await say(ana, short, "Theirs.");
  await syncPlans(ana);
  if (own) await say(ben, short, "Before.");
  let written = false;
  const beforeMove = async () => {
    if (!written) await say(ben, short, "Meanwhile.");
    written = true;
  };
  expect(await syncPlans(ben, { beforeMove })).toBe(true);
  await syncPlans(ana);
  for (const dir of [ana, ben]) expect(await bodies(dir, short)).toEqual([...(own ? ["Before."] : []), "Meanwhile.", "Theirs."]);
}, 180_000);

it("takes turns with another sync of the same clone", async () => {
  const { ana, ben, short } = await team();
  for (let round = 0; round < 4; round++) {
    await say(ben, short, `News ${round}`);
    await syncPlans(ben);
    await Promise.all([syncPlans(ana), syncPlans(ana), syncPlans(ana)]);
    expect(await tip(ana)).toBe(await tip(ben));
  }
  // The second one begins only when the first has ended.
  await say(ana, short, "Mine");
  const order: string[] = [];
  let go = () => {};
  const held = new Promise<void>((resolve) => (go = resolve));
  let reached = () => {};
  const pushing = new Promise<void>((resolve) => (reached = resolve));
  const first = syncPlans(ana, { beforePush: () => (reached(), held) }).then(() => order.push("first"));
  await pushing;
  const second = syncPlans(ana).then(() => order.push("second"));
  await Promise.race([second, new Promise((resolve) => setTimeout(resolve, 2_000))]);
  go();
  await Promise.all([first, second]);
  expect(order).toEqual(["first", "second"]);
}, 180_000);

it("tries again when another program syncs the clone", async () => {
  const { ana, ben, short } = await team();
  await say(ben, short, "News");
  await syncPlans(ben);
  // git keeps this file while it moves the ref.
  const lock = join(ana, ".git", "refs", "beforecode-remote", "plans.lock");
  writeFileSync(lock, "");
  const synced = syncPlans(ana);
  setTimeout(() => rmSync(lock), 800);
  await synced;
  expect(await tip(ana)).toBe(await tip(ben));
}, 180_000);

// The words of git 2.53.0 are recorded, because the git that runs the tests may be a newer one (#57).
it.each([
  ["a locked ref, git 2.53.0", "error: fetching ref refs/beforecode-remote/plans failed: reference already exists", true],
  ["a locked ref, git 2.56.1", "error: cannot lock ref 'refs/beforecode-remote/plans': Unable to create 'plans.lock': File exists.", true],
  ["no remote", "fatal: 'gone.git' does not appear to be a git repository", false],
])("knows whether a fetch met another program: %s", (_, stderr, want) => {
  expect(fetchRaced(new GitError(`cannot fetch from origin: ${stderr}`, 1, ""))).toBe(want);
});

it.each([
  ["the remote has more", "[rejected] (fetch first)", "", true],
  ["another push was faster, git 2.53.0", "[remote rejected] (incorrect old value provided)", "", true],
  ["the ref of the remote is locked, git 2.53.0", "[remote rejected] (reference already exists)", "", true],
  ["the ref of the remote is locked, git 2.56.1", "[remote rejected] (reference already exists)", "remote: error: cannot lock ref 'refs/beforecode/plans'\n", true],
  ["a hook", "[remote rejected] (pre-receive hook declined)", "remote: reference already exists\n", false],
  ["a hook for this ref", "[remote rejected] (hook declined)", "remote: error: hook declined to update refs/beforecode/plans\n", false],
])("knows whether a push met another one: %s", (_, status, said, want) => {
  const stdout = `To remote.git\n!\t${ref}:${ref}\t${status}\nDone\n`;
  expect(pushRaced(new GitError(`cannot push to origin: ${said}error: failed to push some refs to 'remote.git'`, 1, stdout))).toBe(want);
});

it("does not push again when a hook of the remote rejects it", async () => {
  const { remote, ana, short } = await team();
  const hook = join(remote, "hooks", "pre-receive");
  writeFileSync(hook, "#!/bin/sh\necho 'plans are closed' >&2\nexit 1\n");
  chmodSync(hook, 0o755);
  await say(ana, short, "Late.");
  let pushes = 0;
  const beforePush = async () => void pushes++;
  expect(await words(syncPlans(ana, { beforePush }))).toMatch(/^cannot push to origin: [^]*plans are closed/);
  expect(pushes).toBe(1);
}, 180_000);

it("leaves the branch, the index and the working tree alone", async () => {
  const { ana, ben, short } = await team();
  await say(ana, short, "One.");
  await syncPlans(ana);
  await say(ben, short, "Two.");
  writeFileSync(join(ben, "staged.txt"), "staged\n");
  await git(ben, "add", "staged.txt");
  appendFileSync(join(ben, "staged.txt"), "edited\n");
  const state = () => Promise.all([git(ben, "status", "--porcelain=v2", "--branch"), git(ben, "ls-files", "--stage"), git(ben, "for-each-ref", "refs/heads", "refs/remotes")]);
  const before = await state();
  expect(await syncPlans(ben)).toBe(true);
  expect(await state()).toEqual(before);
}, 180_000);

it("gives the reason when it cannot sync, and changes nothing", async () => {
  const { ana, ben, short, parent } = await team();
  await say(ana, short, "Offline.");
  const before = await tip(ana);
  await git(ana, "remote", "set-url", "origin", join(parent, "gone.git"));
  expect(await words(syncPlans(ana))).toMatch(/^cannot fetch from origin: .*gone\.git' does not appear to be a git repository/);
  await git(ana, "remote", "remove", "origin");
  expect(await words(syncPlans(ana))).toContain('git remote "origin" does not exist');
  expect(await tip(ana)).toBe(before);

  const config = join(ben, ".beforecode", "config.yaml");
  const kept = readFileSync(config, "utf8");
  const sync = (text: string) => writeFileSync(config, kept.replace(/^sync:\r?\n(?:[ \t#].*\r?\n)*/m, `sync:\n${text}\n`));
  sync("  enabled: false");
  expect(await words(syncPlans(ben))).toBe("sync is off in .beforecode/config.yaml (local mode); plans stay in this clone");
  sync("  enabled: true\n  remote: --upload-pack=x");
  expect(await words(syncPlans(ben))).toContain("invalid remote name");
  const { service } = newService({ said: null });
  expect(await service.SyncNow(ben)).toMatchObject({ ok: false, conflict: false, error: expect.stringContaining("invalid remote name") as string });
}, 180_000);

it("marks a plan done once its pull request is merged, asks GitHub once a minute, and shares it", async () => {
  const { ana, ben, remote, short } = await team();
  const config = join(ana, ".beforecode", "config.yaml");
  writeFileSync(config, readFileSync(config, "utf8") + "\ndone:\n  on_merge: auto\n");
  let now = Date.now();
  const { gh, asked, pulls } = fakeGitHub([]);
  const { service, sent } = newService({ said: null, gh, now: () => now, timing: { sync: 3_600_000 } });
  await service.OpenRepository(ana);
  await sent.syncs(1);
  expect(asked).toEqual([]); // nothing is in progress
  const later = async (ms: number) => {
    now += ms;
    const before = asked.length;
    const { ok, changed } = await service.SyncNow(ana);
    return [ok, changed, asked.length > before];
  };

  // Ana submits, Ben approves and claims: the plan is in progress.
  await submit(ana, short);
  await syncPlans(ana);
  await syncPlans(ben);
  await approve(ben, short);
  await by().claim(ben, short, "T-1");
  await syncPlans(ben);
  expect(await later(1_000)).toEqual([true, true, false]);
  pulls.push(pull(3, "OPEN", `${short}-payments`));
  expect(await later(60_000)).toEqual([true, false, true]);
  pulls[0].state = "MERGED";
  expect(await later(15_000)).toEqual([true, false, false]);

  // Another repository in between is not the open one.
  now += 60_000;
  const before = asked.length;
  await service.SyncNow(ben);
  expect(asked).toHaveLength(before);
  const state = async () => (await new PlanReader().plan(ana, short)).state;
  expect(await state()).toBe("in-progress");

  expect(await later(0)).toEqual([true, true, true]);
  expect(await state()).toBe("done");
  expect(await tip(remote)).toBe(await tip(ana));
}, 180_000);

it("lets a sync end before it closes", async () => {
  const { ana, remote, short } = await team();
  const { service } = newService({ said: null });
  const comment = service.Comment(ana, short, "", "Last words.");
  await service.StopAll();
  expect(await tip(remote)).toBe(await tip(ana));
  await comment;
  expect(await bodies(ana, short)).toEqual(["Last words."]);
  await waitFor(() => !existsSync(join(ana, ".git", "refs", "beforecode", "plans.lock")));
}, 180_000);
