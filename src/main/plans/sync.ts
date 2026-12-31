// Shares the Plans ref with the team: fetch, merge in memory, push (ADR 0004 of
// admSla99/BeforeCode). It never forces a push and never touches the index, the
// working tree or a branch.
import { setTimeout as sleep } from "node:timers/promises";
import { Lock } from "../loop";
import { readConfig } from "./config";
import { commitMerge, git, GitError, line, plansRef } from "./git";
import { NoPlansError } from "./reader";

/** Where a fetch puts the plans of the remote. */
export const remoteRef = "refs/beforecode-remote/plans";
export const refspec = "+refs/beforecode/*:refs/beforecode-remote/*";

/** How long one fetch or push may take, in ms. */
const timeout = 30_000;

/** How often the app pushes when others keep pushing too. */
const pushes = 5;
/** How often it merges when others keep writing in this clone. */
const merges = 20;

/** ConflictError says that both sides changed the same documents differently. Nothing was written. */
export class ConflictError extends Error {
  constructor(
    remote: string,
    readonly paths: string[],
    /** The tree of the merge, in which these files have both versions. */
    readonly tree = "",
  ) {
    super(`conflict with ${remote} in ${paths.length} file(s): ${paths.join(", ")}`);
  }
}

/** LocalModeError says that the plans of the clone are never pushed. */
export class LocalModeError extends Error {
  constructor() {
    super("sync is off in .beforecode/config.yaml (local mode); plans stay in this clone");
  }
}

/** tips are the commits of the local and of the fetched Plans ref, "" for one that is not there. */
async function tips(dir: string): Promise<[ours: string, theirs: string]> {
  const found = new Map((await line(dir, ["for-each-ref", "--format=%(refname) %(objectname)", plansRef, remoteRef])).split("\n").map((ref) => ref.split(" ") as [string, string]));
  return [found.get(plansRef) ?? "", found.get(remoteRef) ?? ""];
}

/** withRemote runs a fetch or a push, and says of a failure which it was. */
async function withRemote(dir: string, what: string, remote: string, args: string[]): Promise<void> {
  try {
    await git(dir, args, undefined, timeout);
  } catch (e) {
    const known = (await line(dir, ["remote"])).split("\n");
    if (!known.includes(remote)) throw new Error(`git remote ${JSON.stringify(remote)} does not exist; add it with git remote add ${remote} <url>`);
    if (e instanceof GitError) throw new GitError(`cannot ${what} ${remote}: ${e.message}`, e.code, e.stdout);
    throw e;
  }
}

/** fetchPlans brings the plans of the remote to remoteRef, and removes that when the remote has none. */
export async function fetchPlans(dir: string, remote: string): Promise<void> {
  if (remote.startsWith("-")) throw new Error(`invalid remote name ${JSON.stringify(remote)}`);
  await withRemote(dir, "fetch from", remote, ["fetch", "--quiet", "--no-tags", "--prune", "--no-write-fetch-head", remote, refspec]);
}

/** mergeTree merges two commits in memory and returns the tree; it fails with a ConflictError. */
export async function mergeTree(dir: string, remote: string, ours: string, theirs: string): Promise<string> {
  // Two clones that were both set up before the first push have no common commit.
  const args = ["merge-tree", "--write-tree", "-z", "--name-only", "--no-messages", "--allow-unrelated-histories", ours, theirs];
  const read = (out: string) => out.split("\0").filter(Boolean);
  try {
    return read((await git(dir, args)).toString())[0];
  } catch (e) {
    // Exit code 1 is a merge with conflicts: the tree, then the files.
    if (e instanceof GitError && e.code === 1) {
      const [tree, ...paths] = read(e.stdout);
      throw new ConflictError(remote, [...new Set(paths)], tree);
    }
    throw e;
  }
}

/** Side is whose version of a document stays where both sides changed it: that of this clone, or that of the remote. */
export type Side = "mine" | "theirs";

/** Hooks let a test write at the worst moment. */
interface Hooks {
  beforeMove?: () => Promise<void>;
  beforePush?: () => Promise<void>;
}

/** keepSide joins both sides, with the whole version of one for each file of the conflict. The other version stays in the history. */
async function keepSide(dir: string, remote: string, ours: string, theirs: string, { paths, tree }: ConflictError, keep: Side): Promise<boolean> {
  const listed = (await git(dir, ["ls-tree", "-z", "--full-tree", keep === "mine" ? ours : theirs, "--", ...paths])).toString().split("\0").filter(Boolean);
  const blobs = new Map(listed.map((one) => [one.slice(one.indexOf("\t") + 1), one.split(/[ \t]/)[2]]));
  return commitMerge(dir, ours, theirs, `bfc: merge ${remote}\n\nKept the ${keep === "mine" ? "local" : "remote"} version of: ${paths.join(", ")}`, tree, new Map(paths.map((path) => [path, blobs.get(path) ?? ""])));
}

/** integrate brings the fetched plans into the local ref, and says whether that changed it. */
async function integrate(dir: string, remote: string, hooks: Hooks, keep?: Side): Promise<boolean> {
  for (let left = merges; left > 0; left--) {
    const [ours, theirs] = await tips(dir);
    if (!theirs || ours === theirs) return false;
    const base = await line(dir, ["merge-base", ours, theirs]).catch((e: unknown) => {
      if (e instanceof GitError && e.code === 1) return ""; // no common commit
      throw e;
    });
    if (base === theirs) return false;
    let next = theirs;
    if (base !== ours) {
      const tree = await mergeTree(dir, remote, ours, theirs).catch((e: unknown) => {
        if (keep && e instanceof ConflictError) return e;
        throw e;
      });
      if (tree instanceof ConflictError) {
        await hooks.beforeMove?.();
        if (await keepSide(dir, remote, ours, theirs, tree, keep!)) return true;
        continue;
      }
      next = await line(dir, ["commit-tree", tree, "-p", ours, "-p", theirs, "-m", `bfc: merge ${remote}`]);
    }
    await hooks.beforeMove?.();
    try {
      // Only from ours: a write that came meanwhile stays, and is merged.
      await git(dir, ["update-ref", "-m", `bfc: merge ${remote}`, plansRef, next, ours]);
      return true;
    } catch (e) {
      if ((await tips(dir))[0] === ours && !/lock/i.test((e as Error).message)) throw e;
    }
  }
  throw new Error("others keep writing to the plans; nothing was merged");
}

/** One sync runs in a clone at a time: two that fetch the same would write the same files. By the top directory. */
const syncing = new Map<string, Lock>();

/**
 * syncPlans brings the plans of the remote into the clone at root and pushes
 * what the remote does not have. It says whether the plans here changed. A
 * conflict fails with a ConflictError, unless a person chose the side to keep.
 */
export function syncPlans(root: string, hooks: Hooks = {}, keep?: Side): Promise<boolean> {
  const lock = syncing.get(root) ?? new Lock();
  syncing.set(root, lock);
  return lock.run(() => sync(root, hooks, keep));
}

// git 2.53 says only this of a ref that another program holds or has moved, and
// not "cannot lock ref" (#57).
const moved = "(?:reference already exists|incorrect old value provided)";
const fetchMoved = new RegExp(`fetching ref \\S+ failed: ${moved}`);
const pushMoved = new RegExp(`^!\\t\\S+\\t(?:\\[rejected\\]|\\[remote rejected\\] \\(${moved}\\))`, "m");

/** fetchRaced says whether a fetch failed because another program, such as the old BeforeCode, syncs this clone at this moment. */
export const fetchRaced = (e: unknown) => e instanceof GitError && (/cannot lock ref|unable to write file/.test(e.message) || fetchMoved.test(e.message));

/**
 * pushRaced says whether a push failed because the remote got other plans.
 * "! <from>:<to> [rejected] (fetch first)": it has commits that are not here.
 * When two push at the same moment, it says instead that it could not lock or
 * update the ref. Any other failure is one, such as "[remote rejected]
 * (pre-receive hook declined)".
 */
export const pushRaced = (e: unknown) => e instanceof GitError && (pushMoved.test(e.stdout) || /cannot lock ref/.test(e.message));

async function sync(root: string, hooks: Hooks, keep?: Side): Promise<boolean> {
  const { remote } = await readConfig(root);
  if (remote === null) throw new LocalModeError();
  if (!(await tips(root))[0]) throw new NoPlansError("no plans here yet");
  let changed = false;
  for (let left = pushes; left > 0; left--) {
    try {
      await fetchPlans(root, remote);
    } catch (e) {
      if (left === 1 || !fetchRaced(e)) throw e;
      await sleep(300);
      continue;
    }
    changed = (await integrate(root, remote, hooks, keep)) || changed;
    const [ours, theirs] = await tips(root);
    if (ours === theirs) return changed;
    await hooks.beforePush?.();
    try {
      await withRemote(root, "push to", remote, ["push", "--porcelain", remote, `${plansRef}:${plansRef}`]);
      return changed;
    } catch (e) {
      if (!pushRaced(e)) throw e;
    }
  }
  throw new Error(`others kept pushing plans while the app tried ${pushes} times; the next sync tries again`);
}
