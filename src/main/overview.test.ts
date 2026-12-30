import { beforeAll, describe, expect, it } from "vitest";
import type { WorkPhase } from "@shared/types";
import { tempDir } from "../../test/fake";
import { fakeGitHub, pull, type Pull } from "../../test/github";
import { commitPlans, random, ulids, workedPlan } from "../../test/plansRef";
import { config, id, short, solo, working } from "../../test/solo";
import { recorded } from "../../test/recorded";
import { git, plainEnvironment } from "../../test/repository";
import { Overview } from "./overview";
import { PlanReader } from "./plans/reader";

// Issue #41: the work and the Inbox, against what bfc said of random plans.
const seed = 1;
/** How many plans each of the 10 commits has. */
const size = 10;
const bfcSaid = recorded("overview");
const day = 24 * 3_600_000;

type Answer = { viewer: object; plans: { short_id: string; title: string; state: string; phase: (WorkPhase & { command: string }) | null; tasks: Record<string, unknown>[]; steps: Record<string, unknown>[] }[] };

/** asOurs is an answer of bfc work in the form of the app: a start is a button, and nothing is left out. */
const asOurs = ({ viewer, plans }: Answer) => ({
  viewer,
  plans: plans.map(({ short_id, title, state, phase, tasks, steps }) => {
    const start = /^bfc (run|review)/.test(phase?.command ?? "");
    // Since #53 the app offers it also where no pull request is known.
    const done = /^bfc done/.test(phase?.command ?? "") || /^Every Task is completed, but/.test(phase?.message ?? "");
    return {
      short_id,
      title,
      state,
      phase: phase && { name: phase.name, message: phase.message, waits_on: phase.waits_on, start, ...(done && { done: true }) },
      tasks: tasks.map((task) => ({ holder: null, agent: "", ...task })),
      steps: steps.map((step) => ({ round: 0, verdict: "", number: 0, ...step })),
    };
  }),
});

/** filled is an answer of bfc inbox with what it leaves out when it is empty. */
const filled = (inbox: Record<string, Record<string, unknown>[]> & { work: Record<string, Record<string, unknown>[]> }) => {
  const task = (one: object) => ({ holder: null, agent: "", ...one });
  const { limit: _limit, ...rest } = inbox;
  return {
    ...rest,
    findings: inbox.findings.map((one) => ({ criterion: "", out_of_scope: "", ...one })),
    questions: inbox.questions.map((one) => ({ ref: "", recommended: "", ...one })),
    work: {
      ...inbox.work,
      yours: inbox.work.yours.map((one) => ({ ...one, done: (one.done as object[]).map(task), now: (one.now as object[]).map(task), next: (one.next as object[]).map(task) })),
      ready: inbox.work.ready.map((one) => ({ ...one, task: task(one.task as object) })),
      paused: inbox.work.paused.map((one) => ({ ...one, task: task(one.task as object) })),
    },
  };
};

describe(`the work and the Inbox (seed ${seed})`, () => {
  let dir: string;
  const pulls: Pull[] = [];
  const now = Date.now();

  beforeAll(async () => {
    plainEnvironment(tempDir());
    dir = await solo([], config().replace("enabled: false", "enabled: true\n  remote: origin"));
    await git(dir, "commit", "-q", "--allow-empty", "-m", "Start");
    const r = random(seed);
    const ulid = ulids(r);
    const branches: string[] = [];
    for (let group = 0; group < 10; group++) {
      const files: Record<string, string> = group ? {} : { "format-version": "2\n" };
      for (let i = group * size; i < (group + 1) * size; i++) {
        const at = new Date(now - r.pick([1, 3, 9]) * day);
        const made = workedPlan(r, ulid, at.toISOString().replace(/\.\d+/, ""));
        Object.assign(files, made.files);
        const short = `bfc-${made.id.slice(10, 16).toLowerCase()}`;
        for (const n of r.times(2)) {
          const state = r.pick(["OPEN", "MERGED", "MERGED", "CLOSED"] as const);
          // Those with a low number are too old for the list of all.
          const number = (r.chance(0.2) ? 1 : 1000) + i * 3 + n;
          const by = r.pick(["branch", "text", "unnamed", "wrong"]);
          const branch = by === "branch" ? `${short}-plan` : by === "wrong" ? "bfc-zzzz-plan" : by === "unnamed" ? `${short}-old` : `topic-${number}`;
          if (by === "unnamed") branches.push(branch);
          pulls.push(pull(number, state, branch, by === "text" ? `Text.\r\n\r\nPlan: ${short}\r\n` : ""));
        }
      }
      await commitPlans(dir, files, Math.floor(now / 1000) - 100 + group, !group);
    }
    await git(dir, "fetch", "-q", ".", ...[...new Set(branches)].map((branch) => `HEAD:refs/heads/${branch}`));
    for (let i = 0; i < 40; i++) pulls.push(pull(5000 + i, "OPEN", `other-${i}`));
  }, 120_000);

  const phases = (work: Awaited<ReturnType<Overview["work"]>>) => new Set(work.plans.map((plan) => plan.phase?.name));

  it("say what bfc work says, and find the pull requests that it finds", async () => {
    const { gh } = fakeGitHub(pulls);
    const work = await new Overview(new PlanReader(), gh).work(dir);
    expect(work).toEqual(asOurs(bfcSaid<Answer>("work")));
    // The plans have what the test is about.
    expect([...phases(work)]).toEqual(expect.arrayContaining(["asking", "findings", "merged", "working", "review-blocked", "merge", "stopped", "no-pull-request", "ready", undefined]));
    expect(new Set(work.plans.map((plan) => plan.state))).toContain("done");
    expect(new Set(work.plans.flatMap((plan) => plan.steps.map((step) => step.state)))).toEqual(new Set(["passed", "blocked", "open", "merged"]));
  }, 60_000);

  it("say with bfc why the pull requests are not known", async () => {
    const work = await new Overview(new PlanReader(), () => Promise.reject(new Error("--local leaves gh out\nmore"))).work(dir);
    expect(work).toEqual(asOurs(bfcSaid<Answer>("work --local")));
  }, 60_000);

  it.each([
    ["Ana", "ana@example.com", 1],
    ["Ben", "Ben@example.com", 1],
    ["Ana", "ana@example.com", 0],
  ])("have for %s what bfc inbox lists, with %s and %i Approvals", async (name, email, required) => {
    await git(dir, "config", "user.name", name);
    await git(dir, "config", "user.email", email);
    const { readFileSync, writeFileSync } = await import("node:fs");
    const config = `${dir}/.beforecode/config.yaml`;
    writeFileSync(config, readFileSync(config, "utf8").replace(/required_approvals: \d/, `required_approvals: ${required}`));
    const inbox = await new Overview(new PlanReader(), fakeGitHub(pulls).gh).inbox(dir);
    // bfc does not look for an old pull request here as it does for the work, and gives a blocked Task its text only sometimes.
    const newest = new Set(pulls.map((one) => one.number).sort((a, b) => b - a).slice(0, 100));
    const old = inbox.merges.filter((one) => !newest.has(one.pr));
    const same = { ...inbox, merges: inbox.merges.filter((one) => !old.includes(one)), blocked: inbox.blocked.map((one) => ({ ...one, text: "" })) };
    const theirs = filled((bfcSaid(`inbox of ${name}, ${required}`)) as never);
    expect(same).toEqual({ ...theirs, blocked: (theirs as unknown as typeof same).blocked.map((one) => ({ ...one, text: "" })) });
    expect(inbox.blocked.every((one) => /^Do \d\.$/.test(one.text))).toBe(true);
    if (name === "Ana") for (const list of [inbox.findings, inbox.merges, inbox.blocked, inbox.questions, inbox.submits, inbox.work.yours, inbox.work.ready, inbox.work.paused]) expect(list.length).toBeGreaterThan(0);
    else expect(inbox.work.yours.length + inbox.questions.length).toBeGreaterThan(0);
  }, 60_000);

  it("ask GitHub once for the work and the Inbox after it, and not at all for the clone alone", async () => {
    const { gh, asked } = fakeGitHub(pulls);
    let at = now;
    const overview = new Overview(new PlanReader(), gh, () => at);
    await overview.work(dir, true);
    expect(asked).toEqual([]);
    await overview.work(dir);
    const all = asked.length;
    expect(asked.filter((args) => !args.includes("--search") && !args.includes("--head"))).toHaveLength(1);
    await overview.inbox(dir);
    expect(asked).toHaveLength(all);
    at += 60_000;
    await overview.work(dir);
    expect(asked).toHaveLength(2 * all);
  });
});

it("asks GitHub for nothing in Local mode, and lets the developer finish the plan", async () => {
  plainEnvironment(tempDir());
  const files = working(1);
  const completed = Object.fromEntries(Object.entries(files).map(([path, text]) => [path.replace(/00004\.yaml$/, "00005.yaml"), text.replace("type: claimed\n", "type: completed\n").replace("task: T-1\n", `task: T-1\nhandoff: ${id(1, 9)}\n`)]));
  const dir = await solo([{ ...files, ...completed }]);
  const { gh, asked } = fakeGitHub([pull(1, "OPEN", `${short(1)}-x`)]);
  const overview = new Overview(new PlanReader(), gh);
  expect((await overview.work(dir)).plans[0].phase).toMatchObject({ name: "no-pull-request", done: true, start: false, message: expect.stringContaining("Merge the branch of the plan yourself") as string });
  expect((await overview.inbox(dir)).merges).toEqual([]);
  expect(asked).toEqual([]);
});
