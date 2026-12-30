// The gate on the shell commands of a session (ADR 0042 of admSla99/BeforeCode).
// A command runs unless a rule refuses it: the fixed denials always, the table
// unless gate.allow permits it. It asks no model. It stops the mistakes of an
// agent that nobody watches, not one that tries to get around it.
import { appendFile, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { configPath, parseConfig } from "../plans/config";
import { rfc3339 } from "../plans/format";
import { git } from "../plans/git";
import { commands, nameOf, parse, type Line } from "./line";
import { outside } from "./paths";
import { configChange, fixed, pushes, refused, ships } from "./rules";

export interface Verdict {
  allow: boolean;
  /** What decided. */
  step: "fixed" | "table" | "allow" | "error";
  reason: string;
}

export interface Session {
  /** <Short ID>/<what it works on>, such as bfc-1abc/T-1. */
  mark: string;
  /** The worktree that it works in. */
  root: string;
  /** What BeforeCode keeps in the clone (folderOf). */
  folder: string;
  /** Commands of the table that this session needs for its own work, as entries of gate.allow. */
  permitted?: string[];
  /**
   * The session is one of this app: it has tools for what BeforeCode does, so it runs
   * no bfc where one is installed, and it leaves the config of git alone, which its worktree shares
   * with the clone of the developer.
   */
  ours?: boolean;
  /** The session looks into a question: nothing leaves its worktree, whatever gate.allow says. */
  question?: boolean;
}

/** judge decides on a command that the session wants to run in cwd, and logs the verdict. It never throws: what it cannot judge does not run. */
export async function judge(session: Session, command: string, cwd: string): Promise<Verdict> {
  let verdict: Verdict;
  try {
    verdict = await decide(session, command, cwd);
  } catch (e) {
    verdict = { allow: false, step: "error", reason: (e as Error).message };
  }
  await log(session, command, verdict);
  return verdict;
}

async function decide({ root, permitted = [], ours = false, question = false }: Session, command: string, cwd: string): Promise<Verdict> {
  const line = parse(command);
  const denial = fixed(line, await facts(line, cwd)) || outside(commands(line), root, cwd);
  if (denial) return { allow: false, step: "fixed", reason: denial };
  if (ours && commands(line).some((words) => nameOf(words[0]) === "bfc")) return { allow: false, step: "fixed", reason: "no bfc: the tools of this session do what it needs of BeforeCode" };
  const left = question ? ships(line) : "";
  if (left) return { allow: false, step: "fixed", reason: left };
  const refusedBy = (allow: string[]) => refused(line, allow) ?? (ours ? configChange(line, allow) : null);
  if (!refusedBy(permitted)) return { allow: true, step: "allow", reason: "no rule refuses it" };
  // The config is read only for a command of the table.
  const refusal = refusedBy([...permitted, ...(await allowed(cwd))]);
  if (!refusal) return { allow: true, step: "allow", reason: "gate.allow permits it" };
  return {
    allow: false,
    step: "table",
    reason: `\`${clip(refusal.command, 120)}\` ${refusal.group}; only a person can permit it, with the entry "${refusal.entry}" in gate.allow of the default branch's ${configPath}`,
  };
}

async function facts(line: Line, dir: string) {
  if (!pushes(line)) return { defaultBranch: "", current: "" };
  const [{ name }, current] = await Promise.all([defaultBranch(dir), answer(dir, "symbolic-ref", "--short", "-q", "HEAD")]);
  return { defaultBranch: name, current: current ?? "" };
}

/** allowed is gate.allow of the config that the default branch has. That of the worktree the session can change. */
async function allowed(dir: string): Promise<string[]> {
  const { ref } = await defaultBranch(dir);
  const data = ref && (await answer(dir, "show", `${ref}:${configPath}`));
  if (!data) return [];
  try {
    return parseConfig(data).allow;
  } catch (e) {
    throw new Error(`the default branch's ${(e as Error).message}`);
  }
}

/** defaultBranch is the name of the default branch and the ref of its commits: that of the remote where the clone has one. ref is "" when there is neither. */
export async function defaultBranch(dir: string): Promise<{ name: string; ref: string }> {
  const remotes = ((await answer(dir, "remote")) ?? "").split(/\s+/).filter(Boolean);
  for (const remote of remotes) {
    const prefix = `refs/remotes/${remote}/`;
    const head = await answer(dir, "symbolic-ref", "-q", prefix + "HEAD");
    if (head?.startsWith(prefix)) return { name: head.slice(prefix.length), ref: head };
  }
  for (const name of ["main", "master"]) {
    for (const ref of [...remotes.map((remote) => `refs/remotes/${remote}/${name}`), `refs/heads/${name}`]) {
      if ((await answer(dir, "rev-parse", "--verify", "-q", ref)) !== null) return { name, ref };
    }
  }
  return { name: "main", ref: "" };
}

/** answer is what git prints, null when it fails. */
const answer = (dir: string, ...args: string[]) =>
  git(dir, args).then(
    (out) => out.toString().trim(),
    () => null,
  );

function clip(text: string, length: number): string {
  const chars = [...text.split(/\s+/).filter(Boolean).join(" ")];
  return chars.length > length ? chars.slice(0, length).join("") + "…" : chars.join("");
}

/** log adds the verdict to gate.log of the plan. One that cannot be written changes no verdict. */
async function log({ folder, mark }: Session, command: string, { allow, step, reason }: Verdict): Promise<void> {
  const dir = join(folder, "run", mark.split("/")[0]);
  const line = { time: rfc3339(Math.floor(Date.now() / 1000)), session: mark, command, step, verdict: allow ? "allow" : "deny", reason };
  try {
    await mkdir(dir, { recursive: true });
    await appendFile(join(dir, "gate.log"), JSON.stringify(line) + "\n");
  } catch {
    // the verdict holds without it
  }
}
