import { beforeAll, expect, it } from "vitest";
import { tempDir } from "../../../test/fake";
import { git, plainEnvironment, planMD } from "../../../test/repository";
import { config, draft, id, short, solo, working } from "../../../test/solo";
import { edit } from "./actions";
import { PlanReader } from "./reader";
import { PlanWriter } from "./writer";

// Issue #61: the plan author edits plan.md and the Intent of a draft.
beforeAll(() => plainEnvironment(tempDir()));

const tip = (dir: string) => git(dir, "rev-parse", "refs/beforecode/plans");
const file = async (dir: string, plan: number, name: string) => (await git(dir, "cat-file", "-p", `refs/beforecode/plans:plans/${id(plan)}/${name}`)).trimEnd();
const intentOf = (plan: number) => draft(plan)[`plans/${id(plan)}/intent.md`];
const changed = planMD.replace("A card payment succeeds.", "A card payment is taken.");

const newWriter = () => {
  const reader = new PlanReader();
  return { reader, writer: new PlanWriter(reader) };
};

it("saves what the author typed in one commit, and nothing else", async () => {
  const intent = '---\ntitle: "Plan 1"   # kept\nlabels: [pay]\nrigor: careful\nother: {a: 1}\n---\n\nText.\n';
  const dir = await solo([{ ...draft(1), [`plans/${id(1)}/intent.md`]: intent }]);
  const { reader, writer } = newWriter();
  const [start, before] = [await tip(dir), await reader.plan(dir, short(1))];
  await writer.edit(dir, short(1), "plan.md", changed.replaceAll("\n", "\r\n") + " \n\n", before.plan!);
  await writer.edit(dir, short(1), "intent.md", intent.replace("Text.", "Better text."), before.intent);
  expect(await file(dir, 1, "plan.md")).toBe(changed.trimEnd());
  // The front matter is the author's too: not a letter of it changes on its own.
  expect(await file(dir, 1, "intent.md")).toBe(intent.replace("Text.", "Better text.").trimEnd());
  expect(await reader.plan(dir, short(1))).toMatchObject({ state: "draft", labels: ["pay"], plan: changed });
  const log = await git(dir, "log", "--reverse", "--format=%s", "--name-status", `${start}..refs/beforecode/plans`);
  expect(log.split("\n").filter(Boolean)).toEqual([`bfc edit ${short(1)}`, `M\tplans/${id(1)}/plan.md`, `bfc edit ${short(1)}`, `M\tplans/${id(1)}/intent.md`]);
});

it("is for the plan author, on a draft that has the document", async () => {
  const { [`plans/${id(3)}/plan.md`]: _, ...without } = draft(3);
  const dir = await solo([draft(1), working(2), without]);
  const { reader, writer } = newWriter();
  const start = await tip(dir);
  const both = async (plan: number, reason: string) => {
    await expect(writer.edit(dir, short(plan), "plan.md", changed, planMD)).rejects.toThrow(reason);
    await expect(writer.edit(dir, short(plan), "intent.md", intentOf(plan).replace("Text", "Words"), intentOf(plan))).rejects.toThrow(reason);
    expect((await reader.plan(dir, short(plan))).actions.find((action) => action.name === "edit")).toEqual({ name: "edit", allowed: false, reason });
  };
  await both(2, `${short(2)} is in-progress; only a draft can be edited`);
  // The Grill writes the first plan.md.
  await expect(writer.edit(dir, short(3), "plan.md", changed, "")).rejects.toThrow(`${short(3)} has no plan.md yet; the Grill writes it`);
  await git(dir, "config", "user.email", "ben@example.com");
  await both(1, `only the plan author (ana@example.com) can edit ${short(1)}`);
  await git(dir, "config", "user.email", "ANA@example.com");
  expect((await reader.plan(dir, short(1))).actions.find((action) => action.name === "edit")).toEqual({ name: "edit", allowed: true, reason: "" });
  expect(await tip(dir)).toBe(start);
});

it.each(["in-review", "approved", "in-progress", "done", "closed", "invalid"] as const)("is refused on a plan that is %s", (state) => {
  const ana = { name: "Ana", email: "ana@example.com" };
  expect(edit({ state, shortID: "bfc-1aaa", author: ana } as Parameters<typeof edit>[0], ana)).toBe(`bfc-1aaa is ${state}; only a draft can be edited`);
});

it("names the problems and saves nothing", async () => {
  const dir = await solo([draft(1)]);
  const { writer } = newWriter();
  const start = await tip(dir);
  // The lines are those of the text as it was typed.
  const bad = `\n${planMD.replace("- AC-1: A", "- A")}`;
  const line = bad.split("\n").indexOf("- A card payment succeeds.") + 1;
  await expect(writer.edit(dir, short(1), "plan.md", bad.replace("## Approach", "## Way"), planMD)).rejects.toThrow(new RegExp(`^plan.md was not saved.*\\nline ${line}: not an acceptance criterion.*\\nmissing section "## Approach"\\n`));
  for (const [intent, reason] of [
    ["Text.\n", "front matter is missing"],
    ["---\nlabels: []\n---\n", "title must be one line"],
    ["---\ntitle: X\nrigor: some\n---\n", "rigor must be quick, default or careful"],
    ["---\ntitle: [\n---\n", "Fix this"],
  ]) {
    const refused = writer.edit(dir, short(1), "intent.md", intent, intentOf(1));
    await expect(refused, intent).rejects.toThrow(/^the Intent was not saved/);
    await expect(refused, intent).rejects.toThrow(reason);
  }
  expect(await tip(dir)).toBe(start);
});

it("overwrites nothing that somebody changed meanwhile", async () => {
  const dir = await solo([draft(1)], config("", 0));
  const { reader, writer } = newWriter();
  // Two apps start from the same text.
  const other = newWriter().writer;
  await other.edit(dir, short(1), "plan.md", changed, planMD);
  await other.edit(dir, short(1), "intent.md", intentOf(1).replace("Text", "Words"), intentOf(1));
  const start = await tip(dir);
  await expect(writer.edit(dir, short(1), "plan.md", planMD.replace("Refunds", "Gifts"), planMD)).rejects.toThrow(`somebody changed plan.md of ${short(1)} meanwhile; it was not overwritten`);
  await expect(writer.edit(dir, short(1), "intent.md", intentOf(1).replace("Text", "Mine"), intentOf(1))).rejects.toThrow(`somebody changed the Intent of ${short(1)} meanwhile; it was not overwritten`);
  expect(await tip(dir)).toBe(start);
  const [a, b] = await Promise.allSettled([other, writer].map((one, i) => one.edit(dir, short(1), "plan.md", changed.replace("Refunds", `Gifts ${i}`), changed)));
  expect([a.status, b.status].sort()).toEqual(["fulfilled", "rejected"]);
  expect((await reader.plan(dir, short(1))).plan).toContain(a.status === "fulfilled" ? "Gifts 0" : "Gifts 1");
});
