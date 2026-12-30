// Runs the git of the system (ADR 0001 of admSla99/BeforeCode).
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";

/** line is what git prints, without the end of the line. */
export const line = async (dir: string, args: string[]) => (await git(dir, args)).toString().trim();

/** The hidden ref that holds the plans. */
export const plansRef = "refs/beforecode/plans";

/** GitError is a git that failed. Its text is what git wrote to stderr. */
export class GitError extends Error {
  constructor(
    message: string,
    /** The exit code; null when git did not start or was stopped. */
    readonly code: number | null,
    readonly stdout: string,
  ) {
    super(message);
  }
}

/** What git says when it cannot read the config, in the words of its versions. */
const unreadableConfig = /^fatal: (unknown error occurred while reading the configuration files|unable to access '[^']*config': Permission denied)/m;

/**
 * git runs git in dir and returns its stdout; it fails with a GitError. timeout
 * is in ms, 0 for none. On Windows a git cannot read the config while another one
 * replaces it, as each that makes or deletes a branch does. It ends before it
 * does anything then, and runs again.
 */
export async function git(dir: string, args: readonly string[], stdin?: string, timeout = 0): Promise<Buffer> {
  for (let left = 10; ; left--) {
    try {
      return await once(dir, args, stdin, timeout);
    } catch (e) {
      if (!left || !unreadableConfig.test((e as Error).message)) throw e;
      await sleep(50);
    }
  }
}

function once(dir: string, args: readonly string[], stdin: string | undefined, timeout: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const child = execFile("git", ["--literal-pathspecs", ...args], { cwd: dir, windowsHide: true, encoding: "buffer", maxBuffer: Infinity, timeout }, (error, stdout, stderr) => {
      if (!error) return resolve(stdout);
      // Node.js reports a folder that is gone as a program that is missing.
      const missing = (error as NodeJS.ErrnoException).code === "ENOENT";
      if (missing) return reject(new GitError(existsSync(dir) ? "git is not installed, or not on PATH" : `${dir} is not there any more`, null, ""));
      const text = error.killed ? `git ${args[0]} took longer than ${timeout / 1000}s` : stderr.toString().trim() || error.message;
      reject(new GitError(text, typeof error.code === "number" ? error.code : null, stdout.toString()));
    });
    // A git that ended early has said why; the broken pipe says nothing more.
    child.stdin?.on("error", () => {});
    child.stdin?.end(stdin);
  });
}

/** An entry beneath a tree: its path and its object. */
export interface Entry {
  path: string;
  dir: boolean;
  id: string;
}

/** entries lists everything in commit, each directory before what is in it. */
export async function entries(dir: string, commit: string): Promise<Entry[]> {
  const out = (await git(dir, ["ls-tree", "-r", "-t", "-z", "--full-tree", commit])).toString();
  return out
    .split("\0")
    .filter(Boolean)
    .map((line) => {
      const tab = line.indexOf("\t");
      const [, type, id] = line.slice(0, tab).split(" ");
      return { path: line.slice(tab + 1), dir: type === "tree", id };
    });
}

/** blobs reads the text of these blobs with one git. */
export async function blobs(dir: string, ids: Iterable<string>): Promise<Map<string, string>> {
  const texts = new Map<string, string>();
  const wanted = [...new Set(ids)];
  if (!wanted.length) return texts;
  const data = await git(dir, ["cat-file", "--batch"], wanted.join("\n") + "\n");
  // Each object is "<id> <type> <size>\n<content>\n", a missing one "<id> missing\n".
  for (let at = 0; at < data.length; ) {
    const end = data.indexOf(10, at);
    const [id, type, size] = data.toString("utf8", at, end).split(" ");
    if (type !== "blob") throw new Error(`the object ${id} of ${plansRef} is not there: the repository is damaged`);
    const from = end + 1;
    at = from + Number(size) + 1;
    texts.set(id, data.toString("utf8", from, at - 1));
  }
  return texts;
}

/**
 * lastChanged is, for each plan, the newest time in Unix seconds of a commit
 * that changed one of its files. With since only the commits after it count.
 */
export async function lastChanged(dir: string, since: string, commit: string): Promise<Map<string, number>> {
  // --full-history keeps the commits on a merged side, also when the merge
  // equals the other side.
  const log = ["log", "--full-history", "--format=%x00%ct", "--name-only", "--no-renames", since ? `${since}..${commit}` : commit, "--", "plans"];
  const changed = new Map<string, number>();
  for (const part of (await git(dir, log)).toString().split("\0").slice(1)) {
    const [time, ...paths] = part.trim().split("\n");
    for (const path of paths) {
      const plan = path.split("/")[1];
      // The newest, not the first: the clocks of other computers differ.
      if (Number(time) > (changed.get(plan) ?? 0)) changed.set(plan, Number(time));
    }
  }
  return changed;
}

/** isAncestor says whether commit a is in the history of b; no when a is gone. */
export const isAncestor = (dir: string, a: string, b: string) =>
  git(dir, ["merge-base", "--is-ancestor", a, b]).then(
    () => true,
    () => false,
  );

/** identity is a person and the time, as git writes them in a commit: "Name <email> 1700000000 +0100". */
async function identity(dir: string, of: "AUTHOR" | "COMMITTER"): Promise<string> {
  return (await git(dir, ["var", `GIT_${of}_IDENT`])).toString().trim();
}

/** author is who git takes as the author of a commit now. */
export async function author(dir: string): Promise<{ name: string; email: string }> {
  let ident: string;
  try {
    ident = await identity(dir, "AUTHOR");
  } catch (e) {
    throw new Error(`cannot tell who you are; set user.name and user.email in git config: ${(e as Error).message}`);
  }
  const found = /^(.*?) <([^>]+)>/.exec(ident);
  if (!found) throw new Error("set user.email in git config");
  return { name: found[1], email: found[2] };
}

/** tip is the commit of the Plans ref. */
export const tip = async (dir: string) => (await git(dir, ["rev-parse", "--verify", "--quiet", `${plansRef}^{commit}`])).toString().trim();

const data = (text: string) => `data ${Buffer.byteLength(text)}\n${text}\n`;

/**
 * commitMerge joins the commits ours and theirs in the Plans ref with this tree,
 * in which each path of files is the blob it names, or gone with "". Like
 * commit it returns false, and changes nothing, when the ref is not at ours any
 * more.
 */
export async function commitMerge(dir: string, ours: string, theirs: string, message: string, tree: string, files: Map<string, string>): Promise<boolean> {
  const changes = [...files].map(([path, blob]) => (blob ? `M 100644 ${blob} ${path}\n` : `D ${path}\n`));
  return importInto(dir, ours, message, `merge ${theirs}\nM 040000 ${tree} \n${changes.join("")}`);
}

/**
 * commit adds new files to the Plans ref in one commit on parent. It returns
 * false, and changes nothing, when the ref is not at parent any more. It never
 * touches the index, the working tree or a branch.
 */
export async function commit(dir: string, parent: string, message: string, files: Record<string, string>): Promise<boolean> {
  return importInto(dir, parent, message, inline(files));
}

/** commitFirst makes the first commit of the Plans ref, and fails when there is one already. */
export async function commitFirst(dir: string, message: string, files: Record<string, string>): Promise<void> {
  if (await tip(dir).then(() => true, () => false)) throw new Error("this clone has plans already");
  if (!(await importInto(dir, "", message, inline(files)))) throw new Error("another program writes the plans of this clone; try again");
}

const inline = (files: Record<string, string>) => Object.entries(files).map(([path, text]) => `M 100644 inline ${path}\n${data(text)}`).join("");

/** importInto makes a commit on parent, "" for none, of these commands of git fast-import. */
async function importInto(dir: string, parent: string, message: string, commands: string): Promise<boolean> {
  const [by, committer] = await Promise.all([identity(dir, "AUTHOR"), identity(dir, "COMMITTER")]);
  const input = `commit ${plansRef}\nauthor ${by}\ncommitter ${committer}\n${data(message + "\n")}${parent && `from ${parent}\n`}${commands}`;
  try {
    // Without --force it moves the ref only forward, and only from where it
    // found it.
    await git(dir, ["fast-import", "--quiet", "--done"], input + "done\n");
    return true;
  } catch (e) {
    // Another process may hold the lock of the ref for a moment.
    if ((await tip(dir).catch(() => "")) === parent && !/lock/i.test((e as Error).message)) throw e;
    return false;
  }
}
