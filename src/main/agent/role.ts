// What the sessions of the app have in common beside their prompt: the settings
// of their role, and their line in the usage log of the clone (ADR 0050 and 0051
// of admSla99/BeforeCode).
import { appendFile, mkdir, readdir, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { dump } from "js-yaml";
import { defaultBranch } from "../gate/gate";
import { writeWhole } from "../kept";
import { configPath, parseConfig } from "../plans/config";
import { fields, rfc3339, splitFrontMatter, text } from "../plans/format";
import { git, line } from "../plans/git";
import { parseRoles, roles, type Settings } from "../plans/roles";
import { ids } from "../plans/ulid";
import type { Ended } from "./session";

/** folderOf is what BeforeCode keeps in the clone of dir. */
export async function folderOf(dir: string): Promise<string> {
  return join((await git(dir, ["rev-parse", "--path-format=absolute", "--git-common-dir"])).toString().trim(), "beforecode");
}

export interface Role {
  effort: string;
  /** Built-in tools beside those that read. One that runs commands never counts (session.ts). */
  tools: string[];
  /** The skills of the repository for the end of a prompt. */
  skills: string;
}

/** Where a developer's own settings are, beside the files of the clone. They are never committed. */
const personalPath = async (dir: string) => join(await folderOf(dir), "config.yaml");
const personalName = ".git/beforecode/config.yaml";

/** parsePersonal reads the text of the file. It has the section roles and nothing else. */
function parsePersonal(data: string): Record<string, Settings> {
  let other: string | undefined;
  try {
    other = Object.keys(fields(data)).find((name) => name !== "roles");
  } catch (e) {
    throw new Error(`${personalName}: ${(e as Error).message}`);
  }
  if (other) throw new Error(`${personalName}: ${other} is no key of it; it has only the section roles`);
  return parseRoles(data, personalName, true);
}

const readPersonalFile = async (dir: string): Promise<string> =>
  readFile(await personalPath(dir), "utf8").catch((e: NodeJS.ErrnoException) => {
    if (e.code !== "ENOENT") throw e;
    return "";
  });

/** ownSettings are those of the developer in this clone. */
const ownSettings = async (dir: string) => parsePersonal(await readPersonalFile(dir));

/** teamSettings are those of the default branch: a branch that somebody checks out must not give their First mate more. */
async function teamSettings(dir: string): Promise<Record<string, Settings>> {
  const { ref } = await defaultBranch(dir);
  const data = ref ? await line(dir, ["show", `${ref}:${configPath}`]).catch(() => "") : "";
  try {
    return data ? parseConfig(data).roles : {};
  } catch (e) {
    throw new Error(`the default branch's ${(e as Error).message}`);
  }
}

/**
 * settingsOf are the settings of a role as they are now: what it begins with,
 * then the team's, then for a role that works for one developer their own. The
 * last one that has a key wins, with its whole value.
 */
export async function settingsOf(dir: string, name: string): Promise<Settings> {
  const { effort, skills, personal } = roles[name];
  const [team, own] = await Promise.all([teamSettings(dir), personal ? ownSettings(dir) : {}]);
  return { effort, skills, ...team[name], ...(own as Record<string, Settings>)[name] };
}

/** readRole reads the settings of a role for a session in root. */
export async function readRole(dir: string, root: string, name: string): Promise<Role> {
  const { effort = "medium", tools = [], skills } = await settingsOf(dir, name);
  return {
    effort,
    // With "all" Claude Code has the skills itself.
    tools: [...tools, ...(skills === "all" ? ["Skill"] : [])],
    skills: skills === "off" || skills === "all" ? "" : await skillsOf(root, Array.isArray(skills) ? skills : null),
  };
}

/**
 * readLimits reads what the developer set for each Crewmate of the clone: what
 * it may cost in dollars, 0 for no limit, and whether work that waited at the
 * limit of the subscription goes on by itself. The team sets neither.
 */
export async function readLimits(dir: string): Promise<{ maxCost: number; autoResume: boolean }> {
  const { crewmate } = await ownSettings(dir);
  return { maxCost: crewmate?.max_cost ?? 0, autoResume: crewmate?.auto_resume === "on" };
}

/**
 * withAutoResume is the text of the file with the key set, and all else in it
 * as it was. Lines are changed in place, so that the comments stay; a file in
 * another form than the usual one is written anew.
 */
function withAutoResume(data: string, value: string): string {
  const own = parsePersonal(data);
  const wanted = { ...own, crewmate: { ...own.crewmate, auto_resume: value } };
  const eol = data.includes("\r\n") ? "\r\n" : "\n";
  const comment = "[ \\t]*(?:#.*)?";
  const tries = [
    data.replace(new RegExp(`^([ \\t]+auto_resume:[ \\t]*)["']?(?:on|off)["']?(?=${comment}\\r?$)`, "m"), `$1${value}`),
    data.replace(new RegExp(`^([ \\t]+crewmate:${comment}\\r?\\n)([ \\t]+)(?=\\S)`, "m"), `$1$2auto_resume: ${value}${eol}$2`),
    data.replace(new RegExp(`^(roles:${comment}\\r?\\n)([ \\t]+)(?=\\S)`, "m"), `$1$2crewmate:${eol}$2$2auto_resume: ${value}${eol}$2`),
    `${data}${data && !data.endsWith("\n") ? eol : ""}roles:${eol}  crewmate:${eol}    auto_resume: ${value}${eol}`,
  ];
  const right = (text: string) => {
    try {
      return isDeepStrictEqual(parsePersonal(text), wanted);
    } catch {
      return false;
    }
  };
  return tries.find(right) ?? dump({ roles: wanted }, { lineWidth: -1 });
}

/** setAutoResume writes crewmate.auto_resume in the developer's own file, whole or not at all: a session may read it at any moment. */
export async function setAutoResume(dir: string, on: boolean): Promise<void> {
  const data = await readPersonalFile(dir);
  await writeWhole(await personalPath(dir), withAutoResume(data, on ? "on" : "off"));
}

/** recordUsage adds a session to the usage of the clone. */
export async function recordUsage(folder: string, role: string, plan: string, began: number, ended: Ended, about: { task?: string; crewmate?: string } = {}): Promise<void> {
  const path = join(folder, "usage.jsonl");
  await mkdir(dirname(path), { recursive: true });
  const line = { id: ids(Date.now())(), at: rfc3339(Math.floor(began / 1000)), role, ...(plan && { plan }), ...(about.task && { task: about.task }), ...(about.crewmate && { crewmate: about.crewmate }), duration_ms: ended.usage?.duration_ms ?? Date.now() - began, reported: !!ended.usage, models: ended.usage?.models };
  await appendFile(path, JSON.stringify(line) + "\n");
}

/** Where the skills of a repository lie. */
const places = [".claude/skills", ".agents/skills"];

/**
 * skillsOf lists the skills of the repository, or those named, for the end of a
 * prompt. Left out are that of the old BeforeCode for the developer's own sessions, and those
 * that only a person starts.
 */
async function skillsOf(root: string, names: string[] | null): Promise<string> {
  const found = new Map<string, string>();
  for (const place of places) {
    for (const name of await readdir(join(root, place)).catch(() => [])) {
      if (name === "beforecode" || found.has(name) || (names && !names.includes(name))) continue;
      const path = `${place}/${name}/SKILL.md`;
      try {
        const front = fields(splitFrontMatter((await readFile(join(root, path), "utf8")).replace(/^\ufeff/, "").replaceAll("\r\n", "\n"))!.front);
        if (text(front, "disable-model-invocation") !== "true") found.set(name, `- ${name}: ${text(front, "description")} (\`${path}\`)`);
      } catch {
        // no skill that can be read
      }
    }
  }
  if (!found.size) return "";
  return `\n\n## Skills of this repository\n\nBefore you do what one of these skills is for, read its file and follow it:\n\n${[...found.values()].join("\n")}`;
}
