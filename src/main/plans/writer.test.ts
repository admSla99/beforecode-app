import { cpSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import * as decode from "../../../test/decode";
import type { PlanDetail } from "@shared/types";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { releasedBfc } from "../../../scripts/bfc.mjs";
import { tempDir } from "../../../test/fake";
import { newService } from "../../../test/service";
import { blobID, commitPlans, plan as randomPlan, random, ulids } from "../../../test/plansRef";
import { inOurWords } from "../../../test/recorded";
import { git, plainEnvironment, runBfc, realBfc, slow } from "../../../test/repository";
import { PlanReader } from "./reader";
import { timeOf } from "./ulid";
import { PlanWriter } from "./writer";

// The writer beside the released bfc, which reads what the app wrote and does
// the same to a copy of the same plans.
const path = releasedBfc();
const bfc = realBfc();
const seed = Number(process.env.PLANS_SEED || 1);
const r = random(seed);
const ulid = ulids(r);

const shown = (dir: string, id: string) => bfc.json(dir, ["show", id, "--json", "--no-prs"], (said) => decode.planDetail(inOurWords(said)));
const writer = (now?: () => number) => new PlanWriter(new PlanReader(), now);
const words = (call: Promise<unknown>) => call.then(() => "", (e: Error) => e.message.trim());

async function as(dir: string, name: string): Promise<void> {
  await git(dir, "config", "user.name", name);
  await git(dir, "config", "user.email", `${name.toLowerCase()}@example.com`);
}

async function clone(files: Record<string, string>, approvals = 1): Promise<string> {
  const dir = tempDir();
  await git(dir, "init", "-q", "-b", "main");
  await as(dir, "Ana");
  await runBfc(path, dir, ["init", "--local"]);
  const config = join(dir, ".beforecode", "config.yaml");
  writeFileSync(config, readFileSync(config, "utf8").replace(/required_approvals: \d+/, `required_approvals: ${approvals}`));
  if (Object.keys(files).length) await commitPlans(dir, { "format-version": "2\n", ...files }, 1_763_500_000, true);
  return dir;
}

const document = "## Context\n\n## Approach\n\n## Affected areas\n\n## Out of scope\n\n## Tasks\n\n- T-1: Add it.\n\n## Acceptance criteria\n\n- AC-1: It pays.\n";
const person = (name: string) => `author:\n  name: ${name}\n  email: ${name.toLowerCase()}@example.com\nat: 2026-11-16T21:30:00Z\n`;

/** draft is a valid draft of Ana. */
function draft(): { id: string; files: Record<string, string> } {
  const id = ulid();
  const at = `plans/${id}`;
  return {
    id,
    files: {
      [`${at}/intent.md`]: "---\ntitle: Payments\n---\n",
      [`${at}/plan.md`]: document,
      [`${at}/events/${ulid()}.yaml`]: `type: created\nplan: ${id}\n${person("Ana")}short_id: bfc-${id.slice(10, 14).toLowerCase()}\n`,
    },
  };
}

beforeAll(() => plainEnvironment(tempDir()));
afterEach(() => void delete process.env.CLAUDECODE);

/** what of a plan does not depend on the time and the IDs of the writes. */
const outcome = ({ messages, last_activity: _, ...plan }: PlanDetail) => {
  const order = new Map(messages.map((m, i) => [m.id, i]));
  const reasons = plan.actions.map((action) => ({ ...action, reason: action.reason.replace(/[0-9A-Z]{26}/g, (id) => `#${order.get(id)}`) }));
  return { ...plan, actions: reasons, messages: messages.map(({ id: _id, at: _at, reply_to, ...m }) => ({ ...m, reply_to: order.get(reply_to) ?? reply_to })) };
};

// Made here, so that a seed gives the same plans although the tests run beside each other.
const samples = [1, 0].map((approvals) => ({ approvals, plans: [draft(), ...Array.from({ length: slow ? 3 : 8 }, () => randomPlan(r, ulid))] }));
describe.concurrent.each(samples)(`does to a plan what bfc does (seed ${seed}, required_approvals $approvals)`, ({ approvals, plans }) => {
  it("allows, refuses and writes the same, in every state", async ({ expect }) => {
    const ours = await clone(Object.assign({}, ...plans.map((p) => p.files)), approvals);
    const theirs = join(tempDir(), "theirs");
    cpSync(ours, theirs, { recursive: true });
    const reader = new PlanReader();
    const write = new PlanWriter(reader);
    let [allowed, refused] = [0, 0];

    for (const name of ["Ana", "Ben", "Ana"]) {
      await Promise.all([ours, theirs].map((dir) => as(dir, name)));
      const rest = [...plans];
      await Promise.all(Array.from({ length: 3 }, async () => {
        for (let plan; (plan = rest.shift()); ) {
          const { id } = plan;
          /** both does the same in both clones, and compares the words of a refusal. */
          const both = async (what: string, us: Promise<unknown>, them: Promise<unknown>) => {
            const [ourWords, theirWords] = await Promise.all([words(us), words(them)]);
            expect(ourWords.replace(/[0-9A-Z]{26}/g, "ID"), `${name} ${what} ${id}`).toBe(inOurWords(theirWords).replace(/[0-9A-Z]{26}/g, "ID"));
            if (ourWords) refused++;
            else allowed++;
          };
          const open = (await reader.plan(ours, id)).messages.filter((m) => m.answered === false && m.agent);
          if (open.length) await both("skip", write.skip(ours, open[0].id), bfc.run(theirs, ["reply", open[0].id, "--skip", "--json"]));
          await both("comment", write.comment(ours, id, "plan.md#AC-1", " Fine: #1 \r\n\r\nYes\n"), bfc.run(theirs, ["comment", id, "--ref", "plan.md#AC-1", "-m", " Fine: #1 \r\n\r\nYes\n"]));
          await both("submit", write.submit(ours, id), bfc.run(theirs, ["submit", id]));
          await both("approve", write.approve(ours, id, name === "Ben" ? "Looks: good" : ""), bfc.run(theirs, ["approve", id, ...(name === "Ben" ? ["-m", "Looks: good"] : [])]));
        }
      }));
    }
    expect([allowed, refused].every((n) => n > (slow ? 1 : 5)), `${allowed} allowed, ${refused} refused`).toBe(true);
    for (const { id } of plans) {
      const [us, them, read] = await Promise.all([shown(ours, id), shown(theirs, id), reader.plan(ours, id)]);
      expect(read).toEqual(us);
      expect(outcome(us), id).toEqual(outcome(them));
    }
  }, 240_000);
});

it("writes what bfc doctor finds nothing wrong with, one commit of new files each", async () => {
  const plan = draft();
  const dir = await clone(plan.files);
  const write = writer();
  // Texts that YAML would read as something else.
  await git(dir, "config", "user.name", "yes: 'Ana' #1");
  const question = await write.comment(dir, plan.id, "plan.md#context", "Does it retry?\n---\nOr not?", ["Ben@example.com", " AI "]);
  expect(question).toMatchObject({ to: ["Ben@example.com", "ai"], author: { name: "yes: 'Ana' #1" }, body: "Does it retry?\n---\nOr not?", answered: null });
  await as(dir, "Ben");
  const answer = await write.reply(dir, question.id.toLowerCase(), ["ana@example.com"], "Yes.");
  expect(answer).toMatchObject({ reply_to: question.id, agent: "" });
  await as(dir, "Ana");
  await write.reply(dir, answer.id, [], "Thanks.");
  expect(await write.submit(dir, plan.id)).toMatchObject({ state: "in-review", approvals: 0, required_approvals: 1, approvers: [] });
  await as(dir, "Ben");
  expect(await write.approve(dir, plan.id, "Good.")).toMatchObject({ state: "approved", approvals: 1, required_approvals: 1, approvers: ["ben@example.com"] });

  const { messages } = await shown(dir, plan.id);
  expect(messages.map((m) => [m.body, m.answered])).toEqual([["Does it retry?\n---\nOr not?", true], ["Yes.", true], ["Thanks.", null], ["Good.", null]]);
  expect(await runBfc(path, dir, ["doctor"]).catch((e: { stdout: string }) => e.stdout)).not.toMatch(/FAIL|skipped events +[1-9]|broken/);
  const log = await git(dir, "log", "--reverse", "--format=%s|%an", "--name-status", "refs/beforecode/plans~5..refs/beforecode/plans");
  expect(log.split("\n").filter((line) => line.includes("|"))).toEqual(["ask", "reply", "reply", "submit", "approve"].map((c, i) => `bfc ${c} bfc-${plan.id.slice(10, 14).toLowerCase()}|${["yes: 'Ana' #1", "Ben", "Ana", "Ana", "Ben"][i]}`));
  expect(log.split("\n").filter((line) => /^[A-Z]\t/.test(line)).map((line) => line[0])).toEqual(["A", "A", "A", "A", "A", "A"]);
}, 240_000);

it("leaves the branch, the index and the working tree alone", async () => {
  const plan = draft();
  const dir = await clone(plan.files);
  await git(dir, "add", ".beforecode");
  await git(dir, "commit", "-q", "-m", "Start");
  writeFileSync(join(dir, "staged.txt"), "staged\n");
  await git(dir, "add", "staged.txt");
  writeFileSync(join(dir, ".beforecode", "config.yaml"), "edited\n");
  const state = () => Promise.all([git(dir, "status", "--porcelain=v2", "--branch"), git(dir, "ls-files", "--stage"), git(dir, "for-each-ref", "refs/heads")]);
  const before = await state();
  await writer().comment(dir, plan.id, "", "Hello.");
  expect(await state()).toEqual(before);
}, 240_000);

it("loses nothing when others write at the same time, and checks the rule on what they wrote", async () => {
  const plan = draft();
  const dir = await clone(plan.files);
  const say = (who: string) => Array.from({ length: 6 }, (_, i) => `${who} ${i}`);
  // Two writers are two apps: they do not know of each other.
  const [a, b] = [writer(), writer()];
  const [first, second, third] = [say("a"), say("b"), say("bfc")];
  await Promise.all([
    ...first.map((text) => a.comment(dir, plan.id, "", text)),
    ...second.map((text) => b.comment(dir, plan.id, "", text)),
    (async () => {
      for (const text of third) await runBfc(path, dir, ["comment", plan.id, "-m", text]);
    })(),
  ]);
  expect((await shown(dir, plan.id)).messages.map((m) => m.body).sort()).toEqual([...first, ...second, ...third].sort());

  const submits = await Promise.all([words(a.submit(dir, plan.id)), words(b.submit(dir, plan.id))]);
  expect(submits.sort()).toEqual(["", expect.stringContaining("only a draft can be submitted")]);
  expect((await git(dir, "ls-tree", "--name-only", "refs/beforecode/plans", `plans/${plan.id}/events/`)).split("\n")).toHaveLength(2);
}, 240_000);

it("writes an Event that counts, also with a clock that runs behind", async () => {
  const plan = draft();
  const dir = await clone(plan.files);
  const past = Date.parse("2020-01-01T00:00:00Z");
  expect(await writer(() => past).submit(dir, plan.id)).toMatchObject({ state: "in-review" });
  await as(dir, "Ben");
  expect(await writer(() => past).approve(dir, plan.id, "")).toMatchObject({ state: "approved" });
  const events = (await git(dir, "ls-tree", "--name-only", "refs/beforecode/plans", `plans/${plan.id}/events/`)).split("\n").map((file) => timeOf(file.slice(-31, -5)));
  expect(events[1]).toBe(events[0] + 1);
  expect((await shown(dir, plan.id)).state).toBe("approved");
}, 240_000);

it("refuses what makes no sense, and a format that it does not know", async () => {
  const plan = draft();
  const dir = await clone(plan.files);
  const tip = await git(dir, "rev-parse", "refs/beforecode/plans");
  const write = writer();
  expect(await words(write.comment(dir, plan.id, "", " \n"))).toContain("empty");
  expect(await words(write.comment(dir, plan.id, "", "?", ["bob"]))).toBe('"bob" is neither an email address nor ai');
  expect(await words(write.comment(dir, plan.id, "plan.md#Big", "?"))).toContain('ref "plan.md#Big" is not');
  expect(await words(write.reply(dir, "nonsense", [], "?"))).toContain("is not the ULID of a Message");
  expect(await words(write.reply(dir, ulid(), [], "?"))).toContain("in any plan");
  process.env.CLAUDECODE = "1";
  expect(await words(write.submit(dir, plan.id))).toContain("for a person");
  expect(await words(write.approve(dir, plan.id, ""))).toContain("for a person");
  delete process.env.CLAUDECODE;
  writeFileSync(join(dir, ".beforecode", "config.yaml"), "version: 11\napproval:\n  required_approvals: many\n");
  expect(await words(write.submit(dir, plan.id))).toContain("required_approvals");
  expect(await git(dir, "rev-parse", "refs/beforecode/plans")).toBe(tip);
  for (const [version, reason] of [["3\n", "newer"], ["1\n", "migrate"], ["", "unreadable"]]) {
    await commitPlans(dir, { "format-version": version }, 1_763_600_000);
    expect(await words(write.comment(dir, plan.id, "", "?"))).toContain(reason);
  }
}, 240_000);

it("runs no bfc, also for a reply while Tasks are worked on", async () => {
  const plan = draft();
  const at = `plans/${plan.id}`;
  const message = ulid();
  const blob = blobID(document);
  const files = {
    ...plan.files,
    [`${at}/messages/${message}.md`]: `---\n${person("Ben")}to: [ana@example.com]\n---\n\nWhy?\n`,
  };
  const dir = await clone(files);
  const { service } = newService({ said: null }); // there is no bfc to run
  await service.Comment(dir, plan.id, "", "One.");
  await service.Ask(dir, plan.id, ["ben@example.com"], "", "Two?");
  await service.AnswerQuestion(dir, message, "Because.");
  expect(await service.Submit(dir, plan.id)).toMatchObject({ state: "in-review" });
  // Closing waits for a write that runs.
  const last = service.Comment(dir, plan.id, "", "Last.");
  await service.StopAll();
  expect((await shown(dir, plan.id)).messages.at(-1)?.body).toBe("Last.");
  await last;

  const approved = { [`${at}/events/7ZZZZZZZZZ${ulid().slice(10)}.yaml`]: `type: approved\nplan: ${plan.id}\n${person("Ben")}plan_blob: ${blob}\n` };
  await commitPlans(dir, approved, 1_763_600_000);
  expect(await service.Reply(dir, message, [], "Again.")).toMatchObject({ body: "Again.", reply_to: message });
}, 240_000);
