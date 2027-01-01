// The worktree of a Task, and how its commits reach the branch of the plan (ADR
// 0036 and 0048 of admSla99/BeforeCode). Nothing here touches the branch, the
// index or the files that the developer has checked out.
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { rm } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { defaultBranch } from "../gate/gate";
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

/** branchOf finds the branch of the plan: a local one that carries its Short ID, else one of the remote, which it makes a local one of. "" when there is none. */
export async function branchOf(dir: string, reader: PlanReader, clone: Clone, plan: ReadPlan, remote: string | null): Promise<string> {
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
  return "";
}

/** planBranch is the branch of the plan, a new one at HEAD when there is none. */
export async function planBranch(dir: string, reader: PlanReader, clone: Clone, plan: ReadPlan, remote: string | null): Promise<string> {
  const found = await branchOf(dir, reader, clone, plan, remote);
  if (found) return found;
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

/** holder is the checkout that has the branch, "" when none has. */
export const holder = async (dir: string, branch: string) => (await checkouts(dir)).find((one) => one.branch === branch)?.path ?? "";

/** Merged says what became of a merge. When the branch is held or files conflict, nothing changed. */
export type Merged = { to: "merged" } | { to: "held"; by: string } | { to: "conflict"; files: string[] };

/**
 * merge brings the commits of the Task to the branch of the plan, in memory. A
 * checkout that has that branch makes it wait: moving the branch would leave the
 * files there behind.
 */
export async function merge(dir: string, { branch, planBranch }: Worktree, message: string): Promise<Merged> {
  const held = await holder(dir, planBranch);
  if (held) return { to: "held", by: held };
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

/** defaultStart is the commit of the default branch, that of the remote where the clone has one. */
export async function defaultStart(dir: string): Promise<string> {
  return line(dir, ["rev-parse", "--verify", `${(await defaultBranch(dir)).ref || "HEAD"}^{commit}`]);
}

/** labPath is where the worktree of the Crewmate for a question lies. The place follows from its ID alone. */
const labPath = async (dir: string, id: string) => join(await worktreesOf(dir), "crew", id);

const knows = async (dir: string, path: string) => (await checkouts(dir)).some((one) => slashes(followed(one.path)) === slashes(path));

export const hasLaboratory = async (dir: string, id: string) => existsSync(await labPath(dir, id));

/** laboratory is the worktree of a question, made at the commit start with a detached HEAD: there is no branch for it. */
export async function laboratory(dir: string, id: string, start: string): Promise<string> {
  const path = await labPath(dir, id);
  const known = await knows(dir, path);
  if (known && existsSync(join(path, ".git"))) return path;
  if (known) await git(dir, ["worktree", "prune"]);
  await git(dir, ["worktree", "add", "--quiet", "--detach", path, start]);
  return path;
}

/** removeLaboratory removes that worktree with everything in it, and never another one. After a failure, such as a file in use, it can be called again. */
export const removeLaboratory = async (dir: string, id: string) => removeDetached(dir, await labPath(dir, id));

async function removeDetached(dir: string, path: string): Promise<void> {
  const known = await knows(dir, path);
  if (existsSync(path)) {
    if (!known) throw new Error(`${path} is no worktree of this clone, so it is not removed`);
    // The files go first: git forgets the worktree also when it could not
    // delete one, and nothing would find the rest again.
    await rm(path, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
  if (known) await git(dir, ["worktree", "prune"]);
}

/** A pull request as GitHub has it: its newest commit, and the branch that it goes to. */
export interface PullHead {
  number: number;
  head: string;
  base: string;
}

/** How long a fetch of a pull request may take, in ms. */
const fetchTime = 10 * 60_000;

/**
 * fetchPull brings the commits of a pull request into the clone and returns
 * where its change begins. It moves no ref, not even FETCH_HEAD or one of the
 * remote: what it fetched belongs to nothing but the worktree of the check.
 */
export async function fetchPull(dir: string, remote: string, { number, head, base }: PullHead): Promise<string> {
  const from = (await git(dir, ["ls-remote", "--exit-code", remote, `refs/heads/${base}`], undefined, fetchTime).catch((e: Error) => {
    throw new Error(`cannot read the branch ${base} of ${remote}: ${e.message}`);
  })).toString().split("\t", 1)[0];
  await git(dir, ["fetch", "--quiet", "--no-tags", "--no-write-fetch-head", "--no-recurse-submodules", "--refmap=", remote, `refs/pull/${number}/head`, `refs/heads/${base}`], undefined, fetchTime).catch((e: Error) => {
    throw new Error(`cannot fetch pull request #${number} from ${remote}: ${e.message}`);
  });
  await git(dir, ["cat-file", "-e", `${head}^{commit}`]).catch(() => {
    throw new Error(`${remote} does not have ${head.slice(0, 7)}, the head of pull request #${number}`);
  });
  return line(dir, ["merge-base", from, head]).catch(() => {
    throw new Error(`pull request #${number} and ${base} have no commit in common in this clone`);
  });
}

/** checkPath is where the worktree of a plan check by hand lies, one for each plan. */
const checkPath = async (dir: string, shortID: string) => join(await worktreesOf(dir), shortID, "check");

/** checkTree is that worktree, always a new one, at the commit head without a branch. */
export async function checkTree(dir: string, shortID: string, head: string): Promise<string> {
  const path = await checkPath(dir, shortID);
  await removeDetached(dir, path);
  // The commit may be of a stranger: a hook of the developer, such as one that installs packages, would run what is in it.
  await git(dir, ["-c", "core.hooksPath=/dev/null", "worktree", "add", "--quiet", "--detach", path, head]);
  return path;
}

export const removeCheckTree = async (dir: string, shortID: string) => removeDetached(dir, await checkPath(dir, shortID));
