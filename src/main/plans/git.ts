// Runs the git of the system (ADR 0001 of admSla99/BeforeCode).
import { execFile } from "node:child_process";

/** The hidden ref that holds the plans. */
export const plansRef = "refs/beforecode/plans";

/** git runs git in dir and returns its stdout; it fails with what git wrote to stderr. */
export function git(dir: string, args: readonly string[], stdin?: string): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const child = execFile("git", ["--literal-pathspecs", ...args], { cwd: dir, windowsHide: true, encoding: "buffer", maxBuffer: Infinity }, (error, stdout, stderr) => {
      if (error) reject(new Error(stderr.toString().trim() || error.message, { cause: error }));
      else resolve(stdout);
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
    if (type !== "blob") throw new Error(`the object ${id} of ${plansRef} is not there; run bfc doctor`);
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

/** author is who git takes as the author of a commit now. */
export async function author(dir: string): Promise<{ name: string; email: string }> {
  let ident: string;
  try {
    ident = (await git(dir, ["var", "GIT_AUTHOR_IDENT"])).toString();
  } catch (e) {
    throw new Error(`cannot tell who you are; set user.name and user.email in git config: ${(e as Error).message}`);
  }
  // "Name <email> 1700000000 +0100"
  const found = /^(.*?) <([^>]+)>/.exec(ident);
  if (!found) throw new Error("set user.email in git config");
  return { name: found[1], email: found[2] };
}
