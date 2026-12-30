// .beforecode/config.yaml of the working tree (ADR 0003 of admSla99/BeforeCode).
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { fields, integer, map, text, texts } from "./format";
import { parseRoles, type Settings } from "./roles";

export const configPath = ".beforecode/config.yaml";

/** The newest version of the file that this app knows. */
const newest = 13;

export interface Config {
  /** There is a file; else these are the defaults. */
  found: boolean;
  /** The Approval policy; 0 is Self-approval. */
  requiredApprovals: number;
  /** The remote that has the plans of the team; null in Local mode. */
  remote: string | null;
  /** The command that starts Claude Code. */
  claude: string;
  /** The model of its sessions, "" for the default of Claude Code. */
  model: string;
  /** The strongest of its models, for a review. */
  strongest: string;
  /** How much proof the plans of the repository need, "" when it does not say. */
  rigor: string;
  /** Whether a pull request is checked against its plan once it is open (check.run: auto). */
  planCheck: boolean;
  /** Whether a plan is done only with a passing plan check of each of its pull requests (check.required). */
  checkRequired: boolean;
  /** Whether a plan is marked done by itself once its pull requests are merged (done.on_merge: auto). */
  autoDone: boolean;
  /** The commands that the gate lets a session run beside its rules (gate.allow). */
  allow: string[];
  /** What the team sets for the sessions of a role. */
  roles: Record<string, Settings>;
}

/** The keys of the file, and the version that brought each. */
const keys: Record<string, number> = {
  version: 1,
  approval: 1,
  "approval.required_approvals": 1,
  sync: 1,
  "sync.enabled": 1,
  "sync.remote": 1,
  "sync.interval": 2,
  claude: 3,
  "claude.command": 3,
  "claude.enforce": 3,
  "claude.exempt": 7,
  "claude.models": 8,
  check: 5,
  "check.required": 5,
  "check.run": 5,
  done: 6,
  "done.on_merge": 6,
  gate: 9,
  "gate.allow": 9,
  "gate.model": 9,
  rigor: 10,
  run: 11,
  "run.parallel": 11,
  roles: 12,
};

/** Without the file a repository has the defaults. */
const defaults: Config = { found: false, requiredApprovals: 1, remote: "origin", claude: "claude", model: "", strongest: "", rigor: "", planCheck: false, checkRequired: false, autoDone: false, allow: [], roles: {} };

/** readConfig reads the file in root, the defaults without it. */
export async function readConfig(root: string): Promise<Config> {
  const data = await readFile(join(root, configPath), "utf8").catch((e: NodeJS.ErrnoException) => {
    if (e.code !== "ENOENT") throw e;
    return null;
  });
  return data === null ? defaults : parseConfig(data);
}

/** parseConfig reads the text of the file. A key that the app does not know is a mistake: a setting with a typing error would else be ignored. */
export function parseConfig(data: string): Config {
  const fail = (what: string) => new Error(`${configPath}: ${what}`);
  let config: Record<string, unknown>;
  try {
    config = fields(data);
  } catch (e) {
    throw fail((e as Error).message);
  }
  const version = integer(config, "version");
  if (version === null) throw fail("version is missing");
  if (version > newest) throw fail(`version ${version} is newer than this app understands (${newest})`);
  if (version < 1) throw fail(`unsupported version ${version}`);
  const known = (name: string) => {
    if (!Object.hasOwn(keys, name)) throw fail(`${name} is no key of it`);
    if (version < keys[name]) throw fail(`${name} needs version ${keys[name]}`);
  };
  for (const name of Object.keys(config)) {
    known(name);
    if (["approval", "sync", "claude", "check", "done", "gate", "run"].includes(name)) for (const key of Object.keys(section(name))) known(`${name}.${key}`);
  }
  /** A section without anything in it is the text "" here. */
  function section(name: string): Record<string, unknown> {
    return config[name] === "" ? {} : map(config, name);
  }
  const flag = (name: string, key: string): boolean | null => {
    const value = text(section(name), key);
    if (value === "" && !(key in section(name))) return null;
    if (!/^(true|false|True|False|TRUE|FALSE)$/.test(value)) throw fail(`${name}.${key} must be true or false, not ${JSON.stringify(value)}`);
    return value.toLowerCase() === "true";
  };
  /** oneOf is the value of a key that has a few, "" without it. */
  const oneOf = (value: string, name: string, values: string[]): string => {
    if (value && !values.includes(value)) throw fail(`${name} must be ${values.slice(0, -1).join(", ")} or ${values.at(-1)}, not ${JSON.stringify(value)}`);
    return value;
  };
  const requiredApprovals = integer(section("approval"), "required_approvals");
  const [sync, claude, gate] = [section("sync"), section("claude"), section("gate")];
  const [enabled, remote] = [flag("sync", "enabled"), text(sync, "remote")];
  if (requiredApprovals === null || requiredApprovals < 0) throw fail("approval.required_approvals must be an integer of at least 0");
  if (requiredApprovals === 0 && version < 4) throw fail("approval.required_approvals: 0 (self-approval) needs version 4");
  if (enabled === null) throw fail("sync.enabled is missing");
  if (enabled && !remote) throw fail("sync.remote is required when sync.enabled is true");
  if ("command" in claude && !text(claude, "command")) throw fail("claude.command must not be empty");
  flag("claude", "enforce");
  const models = texts(claude, "models");
  if ("models" in claude && (!models.length || models.some((model) => !model.trim()))) throw fail("claude.models must be a list of model names, without an empty one");
  const allow = texts(gate, "allow");
  if (allow.some((prefix) => !prefix.trim())) throw fail("gate.allow must not have an empty prefix");
  const roles = parseRoles(data, configPath, false);
  if (roles.crewmate && version < 13) throw fail("roles.crewmate needs version 13");
  return {
    found: true,
    requiredApprovals,
    remote: enabled ? remote : null,
    claude: text(claude, "command") || "claude",
    model: models[0] ?? "",
    strongest: models.at(-1) ?? "",
    rigor: oneOf(text(config, "rigor"), "rigor", ["quick", "default", "careful"]),
    planCheck: oneOf(text(section("check"), "run"), "check.run", ["manual", "auto"]) === "auto",
    checkRequired: flag("check", "required") ?? false,
    autoDone: oneOf(text(section("done"), "on_merge"), "done.on_merge", ["offer", "auto"]) === "auto",
    allow,
    roles,
  };
}
