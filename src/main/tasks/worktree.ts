// The worktree of a Task, and how its commits reach the branch of the plan (ADR
// 0036 and 0048 of admSla99/BeforeCode). Nothing here touches the branch, the
// index or the files that the developer has checked out.
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { followed } from "../gate/paths";
import { git, isAncestor, line } from "../plans/git";
import type { Clone, PlanReader, ReadPlan } from "../plans/reader";
import { ConflictError, mergeTree } from "../plans/sync";

export interface Worktree {
  path: string;
  /** The branch of the Task, <plan branch>--T-<n>. */
  branch: string;
  /** The branch of the plan, which its commits go to. */
  planBranch: string;
}

const slashes = (path: string) => path.replaceAll("\\", "/");

/** worktreesOf is the directory of the worktrees of the clone around dir. Claude Code refuses to write beneath .git, so it is in the home directory. */
export async function worktreesOf(dir: string): Promise<string> {
  const base = process.env.BFC_WORKTREES || join(homedir(), ".beforecode", "worktrees");
  const common = slashes(followed(await line(dir, ["rev-parse", "--path-format=absolute", "--git-common-dir"])));
  const name = basename(/^\.git$/i.test(basename(common)) ? dirname(common) : common).replace(/(?<=.)\.git$/, "") || "repo";
  return join(followed(resolve(base)), `${name}-${createHash("sha256").update(common).digest("hex").slice(0, 8)}`);
}

/** checkouts are the working trees of the clone, with the branch that each has checked out, "" for none. */
async function checkouts(dir: string): Promise<{ path: string; branch: string }[]> {
  const parts = (await git(dir, ["worktree", "list", "--porcelain", "-z"])).toString().split("\0\0").filter(Boolean);
  return parts.map((part) => {
    const field = (name: string) => part.split("\0").find((one) => one.startsWith(name))?.slice(name.length) ?? "";
    return { path: field("worktree "), branch: field("branch refs/heads/") };
  });
}

/** branchName is that of a new branch of a plan: its Short ID and its title. */
function branchName(shortID: string, title: string): string {
  const words = title.toLowerCase().normalize("NFD").replace(/\p{Mn}/gu, "").split(/[^a-z0-9]+/).filter(Boolean).join("-");
  const slug = words.length > 48 ? words.slice(0, 48).replace(/(?<=.)-[^-]*$/, "") : words;
  return slug ? `${shortID}-${slug}` : shortID;
}

/** planBranch finds the branch of the plan: a local one that carries its Short ID, else one of the remote, which it makes a local one of, else a new one at HEAD. */
export async function planBranch(dir: string, reader: PlanReader, clone: Clone, plan: ReadPlan, remote: string | null): Promise<string> {
  const refs = (await line(dir, ["for-each-ref", "--format=%(refname)", "refs/heads/", ...(remote ? [`refs/remotes/${remote}/`] : [])])).split("\n");
  const carries = (branch: string) => {
    if (/.--T-[0-9]+$/.test(branch) || /.--review$/.test(branch)) return false; // the worktree of a Task or of the review
    const short = /(?:^|[^0-9a-z])(bfc-[0-9a-z]{4,16})(?:$|[^0-9a-z])/i.exec(branch)?.[1];
    try {
      return !!short && reader.resolve(clone, short).id === plan.id;
    } catch {
      return false; // of no plan, or of several
    }
  };
  for (const prefix of ["refs/heads/", ...(remote ? [`refs/remotes/${remote}/`] : [])]) {
    const found = refs.filter((ref) => ref.startsWith(prefix)).map((ref) => ref.slice(prefix.length)).filter(carries);
    if (found.length > 1) throw new Error(`several branches carry ${reader.shortID(clone, plan)}; delete all but one of them:\n  ${found.join("\n  ")}`);
    if (!found.length) continue;
    if (prefix !== "refs/heads/") await git(dir, ["branch", "--quiet", "--track", found[0], `${remote}/${found[0]}`]);
    return found[0];
  }
  const name = branchName(reader.shortID(clone, plan), plan.title);
  await git(dir, ["branch", "--quiet", "--no-track", name, "HEAD"]);
  return name;
}

/** worktreeFor is the worktree of the Task on the branch of its plan. A Paused Task goes on in the one it has. */
export async function worktreeFor(dir: string, shortID: string, task: string, planBranch: string): Promise<Worktree> {
  const path = join(await worktreesOf(dir), shortID, task);
  const branch = `${planBranch}--${task}`;
  const known = (await checkouts(dir)).find((one) => slashes(followed(one.path)) === slashes(path));
  if (known && existsSync(join(path, ".git"))) {
    if (known.branch !== branch) throw new Error(`the worktree ${path} has ${known.branch || "no branch"} checked out, not ${branch}`);
    return { path, branch, planBranch };
  }
  // Somebody deleted the directory: git still knows the worktree.
  if (known) await git(dir, ["worktree", "prune"]);
  const has = await line(dir, ["for-each-ref", "--format=%(refname)", `refs/heads/${branch}`]);
  await git(dir, ["worktree", "add", "--quiet", ...(has ? [path, branch] : ["--no-track", "-b", branch, path, planBranch])]);
  return { path, branch, planBranch };
}

/**
 * worktreesOfPlan are the worktrees of the Tasks of a plan that are still there,
 * by their Task. It needs no branch of the plan, and makes none.
 */
export async function worktreesOfPlan(dir: string, shortID: string): Promise<Map<string, Worktree>> {
  const root = `${slashes(await worktreesOf(dir))}/${shortID}/`;
  const found = new Map<string, Worktree>();
  for (const { path, branch } of await checkouts(dir)) {
    const place = slashes(followed(path));
    const task = place.startsWith(root) ? place.slice(root.length) : "";
    if (!/^T-[1-9][0-9]*$/.test(task)) continue;
    if (!branch.endsWith(`--${task}`)) throw new Error(`the worktree ${path} has ${branch || "no branch"} checked out, not that of ${task}`);
    found.set(task, { path: join(path), branch, planBranch: branch.slice(0, -`--${task}`.length) });
  }
  return found;
}

/** left says why the worktree has nothing to merge yet, "" when it has, or when its commits may be merged already. */
export async function left({ path, branch, planBranch }: Worktree, merged = false): Promise<string> {
  if (await line(path, ["status", "--porcelain", "--untracked-files=normal"])) return `uncommitted changes in ${path}`;
  return !merged && (await isAncestor(path, `refs/heads/${branch}`, `refs/heads/${planBranch}`)) ? `no commit on ${branch}, so there is nothing to merge into ${planBranch}` : "";
}

/** Merged says what became of a merge. When the branch is held or files conflict, nothing changed. */
export type Merged = { to: "merged" } | { to: "held"; by: string } | { to: "conflict"; files: string[] };

/**
 * merge brings the commits of the Task to the branch of the plan, in memory. A
 * checkout that has that branch makes it wait: moving the branch would leave the
 * files there behind.
 */
export async function merge(dir: string, { branch, planBranch }: Worktree, message: string): Promise<Merged> {
  const held = (await checkouts(dir)).find((one) => one.branch === planBranch);
  if (held) return { to: "held", by: held.path };
  const commitOf = (name: string) => line(dir, ["rev-parse", "--verify", `refs/heads/${name}^{commit}`]);
  const [ours, theirs] = [await commitOf(planBranch), await commitOf(branch)];
  if (await isAncestor(dir, theirs, ours)) return { to: "merged" };
  let next = theirs;
  if (!(await isAncestor(dir, ours, theirs))) {
    try {
      next = await line(dir, ["commit-tree", await mergeTree(dir, planBranch, ours, theirs), "-p", ours, "-p", theirs, "-m", message]);
    } catch (e) {
      if (e instanceof ConflictError) return { to: "conflict", files: e.paths };
      throw e;
    }
  }
  await git(dir, ["update-ref", "-m", `bfc: merge ${branch}`, `refs/heads/${planBranch}`, next, ours]);
  return { to: "merged" };
}

/** remove takes a worktree away whose commits are merged, and its branch. git refuses one with changes. */
export async function remove(dir: string, { path, branch }: Worktree): Promise<void> {
  await git(dir, existsSync(path) ? ["worktree", "remove", path] : ["worktree", "prune"]).catch(async (e: unknown) => {
    // On Windows a file that is open stays, but git has let go of the worktree.
    if ((await checkouts(dir)).some((one) => slashes(followed(one.path)) === slashes(path))) throw e;
  });
  await git(dir, ["branch", "--quiet", "-D", branch]);
}
