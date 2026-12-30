// The section roles of a config file: what the sessions of a role begin with
// (ADR 0051 of admSla99/BeforeCode). The team's section is in
// .beforecode/config.yaml, a developer's own in a file of their clone.
import { CORE_SCHEMA, load } from "js-yaml";
import { fields, map } from "./format";

/** Settings are what one file says of a role, or all files together. A list that it has takes the place of an earlier one, also an empty list. */
export interface Settings {
  effort?: string;
  /** off, project, all or the names of skills. */
  skills?: string | string[];
  /** Built-in tools beside those of the role. */
  tools?: string[];
  mcp?: string[];
  /** all or the beginnings of commands; of the First mate only. */
  commands?: string | string[];
  /** What one Crewmate may cost, in dollars. */
  max_cost?: number;
  /** on or off. */
  auto_resume?: string;
}

export type Key = keyof Settings;

interface RoleInfo {
  /** The role works for one developer, whose own settings win. */
  personal?: boolean;
  /** The role may write files. */
  edits?: boolean;
  effort: string;
  skills: string;
}

/** The roles with what they begin with. Planning and the independent review think more, because a mistake there costs most later. */
export const roles: Record<string, RoleInfo> = {
  firstmate: { personal: true, effort: "medium", skills: "project" },
  grill: { personal: true, effort: "high", skills: "project" },
  "write-plan": { personal: true, effort: "high", skills: "project" },
  thread: { personal: true, effort: "medium", skills: "project" },
  crewmate: { personal: true, edits: true, effort: "medium", skills: "project" },
  task: { edits: true, effort: "medium", skills: "project" },
  "review-fix": { edits: true, effort: "medium", skills: "project" },
  review: { effort: "high", skills: "off" },
  "plan-check": { effort: "medium", skills: "off" },
  "pull-request": { effort: "low", skills: "off" },
  doctor: { effort: "low", skills: "off" },
};

const ownKeys: Key[] = ["max_cost", "auto_resume"];

/** keysOf are the keys that a role may have. */
export const keysOf = (role: string): Key[] => ["effort", "skills", "tools", "mcp", ...(role === "firstmate" ? (["commands"] as Key[]) : []), ...(role === "crewmate" ? ownKeys : [])];

const efforts = ["low", "medium", "high", "xhigh", "max"];

/** names checks a list of texts. typed is the same list with the types that YAML gives its entries. */
function names(raw: unknown, typed: unknown, what: string, form?: RegExp): string[] {
  if (!Array.isArray(raw) || !Array.isArray(typed)) throw new Error(`must be a list of ${what}`);
  for (const [i, entry] of raw.entries()) {
    if (typeof entry !== "string" || (typed[i] !== null && typeof typed[i] === "object")) throw new Error(`must be a list of ${what}`);
    if (typeof typed[i] !== "string") throw new Error(`entry ${JSON.stringify(entry)} is not a string; quote it`);
    if (!entry.trim()) throw new Error("must not have an empty entry");
    if (form && !form.test(entry)) throw new Error(`entry ${JSON.stringify(entry)} is not one of ${what}`);
  }
  return raw as string[];
}

/** checkTool refuses a tool that would give a role more than knowledge. */
function checkTool(role: string, tool: string): void {
  if (["Edit", "Write", "NotebookEdit", "MultiEdit"].includes(tool) && !roles[role].edits) throw new Error(`cannot add ${tool}: it writes files, and the role ${role} changes none`);
  if (["PowerShell", "Monitor"].includes(tool) || (tool === "Bash" && role === "doctor")) throw new Error(`cannot add ${tool}: it runs commands that the shell gate does not judge`);
  if (tool === "Skill") throw new Error("cannot add Skill; set skills to all");
}

/** valueOf reads the value of one key of a role. */
function valueOf(role: string, key: string, raw: unknown, typed: unknown): Settings[Key] {
  const word = typeof raw === "string" ? raw : JSON.stringify(raw);
  const oneOf = (words: string[], text: string) => {
    if (typeof raw !== "string" || !words.includes(raw)) throw new Error(`must be ${text}, not ${JSON.stringify(word)}`);
    return raw;
  };
  switch (key) {
    case "effort":
      return oneOf(efforts, `one of ${efforts.join(", ")}`);
    case "skills":
      return typeof raw === "string" ? oneOf(["off", "project", "all"], "off, project, all or a list of names") : names(raw, typed, "skill names", /^[A-Za-z0-9][A-Za-z0-9._-]*$/);
    case "tools": {
      const tools = names(raw, typed, "tool names", /^[A-Za-z][A-Za-z0-9]*$/);
      for (const tool of tools) checkTool(role, tool);
      return tools;
    }
    case "mcp":
      return names(raw, typed, "servers of .mcp.json");
    case "commands":
      if (role !== "firstmate") throw new Error("is a key of firstmate only");
      return typeof raw === "string" ? oneOf(["all"], "all or a list of command prefixes") : names(raw, typed, "command prefixes");
    case "auto_resume":
      if (role !== "crewmate") throw new Error("is a key of crewmate only");
      return oneOf(["on", "off"], "on or off");
    case "max_cost":
      if (role !== "crewmate") throw new Error("is a key of crewmate only");
      if (typeof typed !== "number" || !/^(0|[1-9][0-9]{0,6})(\.[0-9]{1,2})?$/.test(word) || typed <= 0) throw new Error(`must be a positive number of dollars with at most two decimals, such as 5 or 2.50, not ${JSON.stringify(word)}`);
      return typed;
    default:
      throw new Error(`is no key of a role; the keys are ${keysOf(role).join(", ")}`);
  }
}

const isMap = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * parseRoles reads the section roles of the text of a config file. An error
 * names file and the key.
 */
export function parseRoles(yaml: string, file: string, personal: boolean): Record<string, Settings> {
  const typed = (load(yaml, { schema: CORE_SCHEMA }) as Record<string, unknown> | undefined)?.roles;
  if (typed === undefined || typed === null) return {};
  if (!isMap(typed)) throw new Error(`${file}: roles must name roles, such as firstmate, each with its keys`);
  const raw = map(fields(yaml), "roles");
  const found: Record<string, Settings> = {};
  for (const [role, body] of Object.entries(raw)) {
    const fail = (what: string) => new Error(`${file}: roles.${role}${what}`);
    if (!Object.hasOwn(roles, role)) throw fail(`: no such role; the roles are ${Object.keys(roles).join(", ")}`);
    if (personal && !roles[role].personal) throw fail(": this is a team setting, because the team relies on what the role makes; change it in .beforecode/config.yaml through a pull request");
    found[role] = {};
    const types = typed[role];
    if (types === null) continue;
    if (!isMap(body) || !isMap(types)) throw fail(` must have keys: ${keysOf(role).join(", ")}`);
    for (const [key, value] of Object.entries(body)) {
      if (!personal && role === "crewmate" && ownKeys.includes(key as Key)) throw fail(`.${key} is a personal setting, because it spends what one developer pays for; it belongs in the file of your clone`);
      try {
        Object.assign(found[role], { [key]: valueOf(role, key, value, types[key]) });
      } catch (e) {
        throw fail(`.${key} ${(e as Error).message}`);
      }
    }
  }
  return found;
}
