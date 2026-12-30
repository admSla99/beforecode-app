// .beforecode/config.yaml of the working tree (ADR 0003 of admSla99/BeforeCode).
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { fields, integer, map, text, texts } from "./format";

export const configPath = ".beforecode/config.yaml";

/** The newest version of the file that this app knows. */
const newest = 13;

export interface Config {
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
  /** The commands that the gate lets a session run beside its rules (gate.allow). */
  allow: string[];
}

/**
 * readConfig reads what the app needs of the file in root, the defaults
 * without the file. bfc also refuses a file with a mistake elsewhere.
 */
export async function readConfig(root: string): Promise<Config> {
  const data = await readFile(join(root, configPath), "utf8").catch((e: NodeJS.ErrnoException) => {
    if (e.code !== "ENOENT") throw e;
    return null;
  });
  return data === null ? { requiredApprovals: 1, remote: "origin", claude: "claude", model: "", strongest: "", rigor: "", planCheck: false, allow: [] } : parseConfig(data);
}

/** parseConfig reads the text of the file. */
export function parseConfig(data: string): Config {
  const fail = (what: string) => new Error(`${configPath}: ${what}`);
  const config = fields(data);
  const version = integer(config, "version");
  const requiredApprovals = integer(map(config, "approval"), "required_approvals");
  const [sync, claude] = [map(config, "sync"), map(config, "claude")];
  const [enabled, remote] = [text(sync, "enabled").toLowerCase(), text(sync, "remote")];
  if (version === null) throw fail("version is missing");
  if (version > newest) throw fail(`version ${version} is newer than this app understands (${newest})`);
  if (requiredApprovals === null || requiredApprovals < 0) throw fail("approval.required_approvals must be an integer of at least 0");
  if (requiredApprovals === 0 && version < 4) throw fail("approval.required_approvals: 0 (self-approval) needs version 4");
  if (enabled !== "true" && enabled !== "false") throw fail("sync.enabled is missing");
  if (enabled === "true" && !remote) throw fail("sync.remote is required when sync.enabled is true");
  return { requiredApprovals, remote: enabled === "true" ? remote : null, claude: text(claude, "command") || "claude", model: texts(claude, "models")[0] ?? "", strongest: texts(claude, "models").at(-1) ?? "", rigor: text(config, "rigor"), planCheck: text(map(config, "check"), "run") === "auto", allow: texts(map(config, "gate"), "allow") };
}
