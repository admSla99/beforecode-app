// What the sessions of the app have in common beside their prompt: the settings
// of their role, and their line in the usage log of the clone (ADR 0050 and 0051
// of admSla99/BeforeCode).
import { appendFile, mkdir, readdir, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { Bfc } from "../bfc";
import { fields, rfc3339, splitFrontMatter, text } from "../plans/format";
import { git } from "../plans/git";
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

/** readRole reads the settings of a role: those of the team and of the developer. */
export async function readRole(bfc: Bfc, dir: string, root: string, name: string): Promise<Role> {
  const settings = await settingsOf(bfc, dir, name);
  const skills = settings.skills?.value;
  return {
    effort: String(settings.effort?.value ?? "medium"),
    // With "all" Claude Code has the skills itself.
    tools: [...((settings.tools?.value as string[] | undefined) ?? []), ...(skills === "all" ? ["Skill"] : [])],
    skills: skills === "off" || skills === "all" ? "" : await skillsOf(root, Array.isArray(skills) ? (skills as string[]) : null),
  };
}

/** settingsOf fails when the settings cannot be read. */
async function settingsOf(bfc: Bfc, dir: string, name: string): Promise<Record<string, { value: unknown }>> {
  const { roles } = JSON.parse(await bfc.run(dir, ["config", "--json"])) as { roles: { role: string; settings: Record<string, { value: unknown }> }[] };
  return roles.find((one) => one.role === name)?.settings ?? {};
}

/**
 * readLimits reads what the developer set for each Crewmate of the clone: what
 * it may cost in dollars, 0 for no limit, and whether work that waited at the
 * limit of the subscription goes on by itself.
 */
export async function readLimits(bfc: Bfc, dir: string): Promise<{ maxCost: number; autoResume: boolean }> {
  const settings = await settingsOf(bfc, dir, "crewmate");
  return { maxCost: Number(settings.max_cost?.value ?? 0), autoResume: settings.auto_resume?.value === "on" };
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
 * prompt. Left out are that of bfc for the developer's own sessions, and those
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
