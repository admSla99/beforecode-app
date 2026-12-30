import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { releasedBfc } from "../../../scripts/bfc.mjs";
import { tempDir } from "../../../test/fake";
import { git, plainEnvironment, runBfc } from "../../../test/repository";
import { parseConfig } from "../plans/config";
import { keysOf, roles } from "../plans/roles";
import { readLimits, readRole, setAutoResume, settingsOf } from "./role";

const path = releasedBfc();
beforeAll(() => plainEnvironment(tempDir()));

const base = "version: 13\napproval:\n  required_approvals: 1\nsync:\n  enabled: false\n";

/** clone is a repository with this config of the team on main, and this file of the developer. */
async function clone(team: string, own = "") {
  const dir = tempDir();
  await git(dir, "init", "-q", "-b", "main");
  await git(dir, "config", "user.name", "Ana");
  await git(dir, "config", "user.email", "ana@example.com");
  const write = (file: string, text: string) => {
    mkdirSync(dirname(join(dir, file)), { recursive: true });
    writeFileSync(join(dir, file), text);
  };
  write(".beforecode/config.yaml", team);
  await git(dir, "add", "-A");
  await git(dir, "commit", "-q", "-m", "Config");
  const file = ".git/beforecode/config.yaml";
  if (own) write(file, own);
  return { dir, write, own: () => readFileSync(join(dir, file), "utf8"), bfc: (...args: string[]) => runBfc(path, dir, args) };
}

/** ofBfc is what bfc config says, by role and key. */
async function ofBfc(bfc: (...args: string[]) => Promise<string>) {
  const { roles } = JSON.parse(await bfc("config", "--json")) as { roles: { role: string; settings: Record<string, { value: unknown }> }[] };
  return Object.fromEntries(roles.map((one) => [one.role, Object.fromEntries(Object.entries(one.settings).map(([key, { value }]) => [key, value]))]));
}

/** ours is the same of the app, where bfc shows a list that nobody wrote as empty. */
async function ours(dir: string) {
  const shown = async (role: string) => {
    const found = await settingsOf(dir, role);
    const without = { tools: [], mcp: [], commands: [], max_cost: null, auto_resume: "off" };
    return Object.fromEntries(keysOf(role).map((key) => [key, found[key] ?? without[key as keyof typeof without]]));
  };
  return Object.fromEntries(await Promise.all(Object.keys(roles).map(async (role) => [role, await shown(role)])));
}

const team = `${base}roles:
  firstmate:
    tools: [WebSearch, WebFetch]
    commands: ["go test"]
    mcp: [docs]
  grill:
    effort: max
    skills: [tdd, "123"]
  task:
    effort: low
    tools: [NotebookEdit]
  crewmate:
    effort: high
  review:
`;

describe("the settings of the roles", () => {
  it.concurrent.each([
    ["of nobody", base, ""],
    ["of the team", team, ""],
    ["of the developer over those of the team", team, "roles:\n  firstmate:\n    tools: []\n    commands: all\n  grill:\n    skills: off\n  crewmate:\n    max_cost: 2.50\n    auto_resume: on\n"],
    ["of a file with nothing in it", base, "# mine\nroles:\n"],
  ])("%s are those of bfc config", async (_, config, own) => {
    const { dir, bfc } = await clone(config, own);
    expect(await ours(dir)).toEqual(await ofBfc(bfc));
  });

  it.concurrent("of the team count once they are on the default branch", async () => {
    const { dir, write, bfc } = await clone(base);
    await git(dir, "checkout", "-q", "-b", "mine");
    write(".beforecode/config.yaml", team);
    await git(dir, "commit", "-q", "-am", "More");
    expect((await settingsOf(dir, "grill")).effort).toBe("high");
    expect(await ours(dir)).toEqual(await ofBfc(bfc));
  });

  it.concurrent("decide the tools and the skills of a session", async () => {
    const { dir, write } = await clone(team, "roles:\n  thread:\n    skills: all\n");
    write(".claude/skills/tdd/SKILL.md", "---\nname: tdd\ndescription: Tests first.\n---\n");
    write(".claude/skills/other/SKILL.md", "---\nname: other\ndescription: Another.\n---\n");
    expect(await readRole(dir, dir, "thread")).toEqual({ effort: "medium", tools: ["Skill"], skills: "" });
    expect(await readRole(dir, dir, "firstmate")).toMatchObject({ tools: ["WebSearch", "WebFetch"], skills: expect.stringMatching(/other[^]*tdd/) as string });
    const { skills } = await readRole(dir, dir, "grill");
    expect(skills).toContain("- tdd: Tests first.");
    expect(skills).not.toContain("other");
    expect((await readRole(dir, dir, "review")).skills).toBe("");
  });

  // What stands after the name of the file and the key, bfc says the same.
  it.concurrent.each([
    ["version: 13\nroles:\n  cook: {}\n", "roles.cook: no such role; the roles are firstmate, grill"],
    ["  task:\n    effort: huge\n", 'roles.task.effort must be one of low, medium, high, xhigh, max, not "huge"'],
    ["  task:\n    speed: fast\n", "roles.task.speed is no key of a role; the keys are effort, skills, tools, mcp"],
    ["  task:\n    commands: all\n", "roles.task.commands is a key of firstmate only"],
    ["  review:\n    tools: [Edit]\n", "roles.review.tools cannot add Edit: it writes files, and the role review changes none"],
    ["  task:\n    tools: [PowerShell]\n", "roles.task.tools cannot add PowerShell: it runs commands that the shell gate does not judge"],
    ["  task:\n    tools: [Skill]\n", "roles.task.tools cannot add Skill; set skills to all"],
    ["  task:\n    tools: WebSearch\n", "roles.task.tools must be a list of tool names"],
    ["  task:\n    skills: [1]\n", 'roles.task.skills entry "1" is not a string; quote it'],
    ["  task:\n    mcp: ['']\n", "roles.task.mcp must not have an empty entry"],
    ["  crewmate:\n    max_cost: 5\n", "roles.crewmate.max_cost is a personal setting, because it spends what one developer pays for"],
    ["  - task\n", "roles must name roles, such as firstmate, each with its keys"],
  ])("a mistake in those of the team, %j, is named", async (section, words) => {
    const text = section.startsWith("version") ? base + section.slice(section.indexOf("roles")) : `${base}roles:\n${section}`;
    const { dir, bfc } = await clone(text);
    const said = `the default branch's .beforecode/config.yaml: ${words}`;
    await expect(bfc("config")).rejects.toThrow(said);
    await expect(settingsOf(dir, "firstmate")).rejects.toThrow(said);
  });

  it.concurrent.each([
    ["roles:\n  task:\n    effort: low\n", "roles.task: this is a team setting, because the team relies on what the role makes"],
    ["roles:\n  crewmate:\n    max_cost: 1.234\n", "roles.crewmate.max_cost must be a positive number of dollars"],
    ["roles:\n  crewmate:\n    max_cost: 0\n", "roles.crewmate.max_cost must be a positive number of dollars"],
    ["roles:\n  crewmate:\n    max_cost: '5'\n", "roles.crewmate.max_cost must be a positive number of dollars"],
    ["roles:\n  crewmate:\n    auto_resume: yes\n", 'roles.crewmate.auto_resume must be on or off, not "yes"'],
  ])("a mistake in those of the developer, %j, is named, and stops no role that only the team sets", async (own, words) => {
    const { dir, bfc } = await clone(base, own);
    await expect(bfc("config")).rejects.toThrow(`.git/beforecode/config.yaml: ${words}`);
    for (const read of [() => settingsOf(dir, "crewmate"), () => readLimits(dir), () => setAutoResume(dir, true)]) await expect(read()).rejects.toThrow(`.git/beforecode/config.yaml: ${words}`);
    expect(await settingsOf(dir, "task")).toEqual({ effort: "medium", skills: "project" });
  });

  it.concurrent("of the developer have only the section roles", async () => {
    const { dir } = await clone(base, "version: 13\n");
    await expect(readLimits(dir)).rejects.toThrow(".git/beforecode/config.yaml: version is no key of it; it has only the section roles");
  });
});

describe("Auto resume", () => {
  const cost = "roles:\n  crewmate: # mine\n    # what one may cost\n    max_cost: 2.50\n";
  it.concurrent.each([
    ["no file", "", "roles:\n  crewmate:\n    auto_resume: on\n"],
    ["a comment only", "# mine", "# mine\nroles:\n  crewmate:\n    auto_resume: on\n"],
    ["it off", "roles:\n    crewmate:\n        auto_resume: \"off\" # for now\n    grill:\n        effort: low\n", "roles:\n    crewmate:\n        auto_resume: on # for now\n    grill:\n        effort: low\n"],
    ["another key of the role", cost, cost.replace("    # what", "    auto_resume: on\n    # what")],
    ["another role", "roles:\r\n  grill:\r\n    effort: low\r\n", "roles:\r\n  crewmate:\r\n    auto_resume: on\r\n  grill:\r\n    effort: low\r\n"],
    ["another form", "roles: {crewmate: {max_cost: 5}, thread: {tools: []}}\n", "roles:\n  crewmate:\n    max_cost: 5\n    auto_resume: 'on'\n  thread:\n    tools: []\n"],
  ])("is turned on in a clone with %s, and all else stays", async (_, own, after) => {
    const clone_ = await clone(base, own);
    const { dir, bfc } = clone_;
    const { maxCost } = await readLimits(dir);
    await setAutoResume(dir, true);
    expect(clone_.own()).toBe(after);
    expect(await readLimits(dir)).toEqual({ maxCost, autoResume: true });
    expect(await ours(dir)).toEqual(await ofBfc(bfc));
    await setAutoResume(dir, false);
    expect(await readLimits(dir)).toEqual({ maxCost, autoResume: false });
    expect(clone_.own()).toMatch(/auto_resume: ['"]?off/);
  });
});

// The rules of ADR 0003 of admSla99/BeforeCode. bfc list reads the config as the app does.
describe("the config", () => {
  const with_ = (more: string, version = 13) => base.replace("13", String(version)) + more;
  it.each([
    ["approval: {}\n", "version is missing"],
    [with_("", 14), "version 14 is newer than this app understands (13)"],
    [with_("", 0), "unsupported version 0"],
    [with_("check:\n  requird: true\n"), "check.requird is no key of it"],
    [with_("chek:\n  required: true\n"), "chek is no key of it"],
    [with_("check:\n  required: yes please\n"), 'check.required must be true or false, not "yes please"'],
    [with_("check:\n  run: never\n"), 'check.run must be manual or auto, not "never"'],
    [with_("done:\n  on_merge: always\n"), 'done.on_merge must be offer or auto, not "always"'],
    [with_("done:\n  on_merge: auto\n", 5), "done needs version 6"],
    [with_("claude:\n  models: [a]\n", 7), "claude.models needs version 8"],
    [with_("claude:\n  models: []\n"), "claude.models must be a list of model names"],
    [with_("claude:\n  command: ''\n"), "claude.command must not be empty"],
    [with_("gate:\n  allow: ['']\n"), "gate.allow must not have an empty prefix"],
    [with_("rigor: extreme\n"), 'rigor must be quick, default or careful, not "extreme"'],
    [with_("roles:\n  crewmate:\n    effort: low\n", 12), "roles.crewmate needs version 13"],
    [base.replace("enabled: false", "enabled: true"), "sync.remote is required when sync.enabled is true"],
    ["version: [\n", "unexpected end of the stream"],
    [base.replace("  enabled: false\n", "  interval: 5\n"), "sync.enabled is missing"],
    [base.replace("required_approvals: 1", "required_approvals: -1"), "approval.required_approvals must be an integer of at least 0"],
  ])("%j is refused, as by bfc", async (text, words) => {
    expect(() => parseConfig(text)).toThrow(`.beforecode/config.yaml: ${words}`);
    const { bfc, dir } = await clone(text);
    rmSync(join(dir, ".git", "beforecode"), { recursive: true, force: true });
    await expect(bfc("config")).rejects.toThrow("the default branch's .beforecode/config.yaml");
  });

  it("says what the app goes by", () => {
    expect(parseConfig(with_("claude:\n  models: [a, b]\ncheck:\n  required: true\n  run: auto\ndone:\n  on_merge: auto\ngate:\n  allow: [make]\nrigor: careful\nrun:\n  parallel: 2\n"))).toEqual({
      found: true, requiredApprovals: 1, remote: null, claude: "claude", model: "a", strongest: "b", rigor: "careful", planCheck: true, checkRequired: true, autoDone: true, allow: ["make"], roles: {},
    });
    expect(parseConfig(with_("done:\ncheck:\n"))).toMatchObject({ autoDone: false, checkRequired: false, planCheck: false });
  });
});
