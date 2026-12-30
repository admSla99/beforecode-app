// The checks of a Task (ADR 0039 of admSla99/BeforeCode). The app runs them and
// records what came out, so a result is never a claim of the agent. The readings
// stay in the clone; the Handoff takes the end of each output along.
import { execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import type { Check, Evidence } from "../plans/format";
import { ulid } from "../plans/format";
import { line } from "../plans/git";
import { ids } from "../plans/ulid";

const windows = process.platform === "win32";

/** What a reading keeps of an output. */
const most = { lines: 40, bytes: 4096 };

/** evidenceOf is where the clone keeps the Evidence of a Task. folder is what BeforeCode keeps in the clone (folderOf). */
export const evidenceOf = (folder: string, shortID: string, task: string) => join(folder, "evidence", shortID, task);

/** endOf is the end of an output that a reading keeps, cut between two characters. */
export function endOf(output: string): string {
  const text = output.replaceAll("\r\n", "\n").replace(/\n+$/, "").split("\n").slice(-most.lines).join("\n");
  const bytes = Buffer.from(text);
  let from = Math.max(0, bytes.length - most.bytes);
  while (from > 0 && from < bytes.length && (bytes[from] & 0xc0) === 0x80) from++;
  return bytes.toString("utf8", from);
}

/** shell is the bash that runs commands. On Windows it is that of Git, as in Claude Code: the bash on PATH may be another system. */
async function shell(): Promise<string> {
  if (!windows) return "bash";
  const known = process.env.CLAUDE_CODE_GIT_BASH_PATH;
  const path = known || resolve(await line(".", ["--exec-path"]), "../../../bin/bash.exe");
  if (!existsSync(path)) throw new Error(`cannot run a command: the bash of Git for Windows is not at ${path}`);
  return path;
}

export interface Run {
  /** The worktree of the Task. */
  dir: string;
  command: string;
  rejects: boolean;
  signal: AbortSignal;
  /** How long it may take, in ms. */
  timeout: number;
}

/** run runs the command and returns its reading. It fails, and there is none, when the command was stopped or took too long. */
export async function run({ dir, command, rejects, signal, timeout }: Run): Promise<Check> {
  const program = await shell();
  signal.throwIfAborted();
  return new Promise((done, fail) => {
    const child = spawn(program, ["-c", command], { cwd: dir, windowsHide: true, detached: !windows, stdio: ["ignore", "pipe", "pipe"] });
    let output = "";
    let why: Error | null = null;
    const take = (text: string) => (output = (output + text).slice(-most.bytes * 16));
    child.stdout.setEncoding("utf8").on("data", take);
    child.stderr.setEncoding("utf8").on("data", take);
    const stop = (reason: string) => {
      why = new Error(reason);
      endTree(child.pid!);
    };
    const aborted = () => stop("the check was stopped");
    const timer = setTimeout(() => stop(`the check took longer than ${timeout / 1000}s and was stopped`), timeout);
    signal.addEventListener("abort", aborted, { once: true });
    const end = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", aborted);
    };
    child.once("error", (e) => {
      end();
      fail(e);
    });
    child.once("exit", (code) => {
      end();
      const settle = () => {
        child.stdout.destroy();
        child.stderr.destroy();
        if (why) fail(why);
        else done({ command, result: (code === 0) !== rejects ? "passed" : "failed", rejects, output: endOf(output) });
      };
      // The rest of the output; something that the command left running may hold the pipes open.
      const late = setTimeout(settle, 1_000);
      child.once("close", () => {
        clearTimeout(late);
        settle();
      });
    });
  });
}

/** endTree ends a process and all that it started. */
function endTree(pid: number): void {
  if (windows) return void execFile("taskkill", ["/PID", String(pid), "/T", "/F"], { windowsHide: true }, () => {});
  try {
    process.kill(-pid, "SIGKILL");
  } catch {
    // it has ended
  }
}

/** record keeps a reading of the Task. Its ID is later than the Claim, also when this clock runs behind. */
export async function record(dir: string, claim: string, check: Check): Promise<void> {
  await mkdir(join(dir, "readings"), { recursive: true });
  await writeFile(join(dir, "readings", `${ids(Date.now(), claim)()}.json`), JSON.stringify(check));
}

const none = (e: NodeJS.ErrnoException) => {
  if (e.code !== "ENOENT") throw e;
  return [];
};

/**
 * evidence is what the clone recorded about the Task since the Claim, with what
 * the agent says beside it: what it did not check, and what is not done.
 * noChecks is the reason to give when there is no reading.
 */
export async function evidence(dir: string, claim: string, said: { unchecked?: string[]; notDone?: string[]; noChecks?: string } = {}): Promise<Evidence> {
  const readings = (await readdir(join(dir, "readings")).catch(none)).filter((name) => name.endsWith(".json") && (ulid(name.slice(0, -5)) ?? "") > claim).sort();
  const checks = await Promise.all(readings.map(async (name) => JSON.parse(await readFile(join(dir, "readings", name), "utf8")) as Check));
  const files = (await readdir(dir, { withFileTypes: true }).catch(none)).filter((file) => file.isFile()).map((file) => file.name).sort();
  const texts = (all: string[] = []) => all.map((one) => one.trim()).filter(Boolean);
  return {
    checks: [...checks, ...texts(said.unchecked).map((command) => ({ command, result: "unchecked" as const, rejects: false, output: "" }))],
    not_done: texts(said.notDone),
    files: await Promise.all(files.map(async (name) => ({ name, sha256: createHash("sha256").update(await readFile(join(dir, name))).digest("hex") }))),
    no_checks: checks.length ? "" : (said.noChecks?.trim() ?? ""),
  };
}
