// Shares the Plans ref with the team: fetch, merge in memory, push (ADR 0004 of
// admSla99/BeforeCode). It never forces a push and never touches the index, the
// working tree or a branch.
import { setTimeout as sleep } from "node:timers/promises";
import { Lock } from "../loop";
import { readConfig } from "./config";
import { git, GitError, line, plansRef } from "./git";
import { NoPlansError } from "./reader";

/** Where a fetch puts the plans of the remote. */
const remoteRef = "refs/beforecode-remote/plans";
const refspec = "+refs/beforecode/*:refs/beforecode-remote/*";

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
  ) {
    super(`conflict with ${remote} in ${paths.length} file(s): ${paths.join(", ")}`);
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

/** mergeTree merges two commits in memory and returns the tree; it fails with a ConflictError. */
export async function mergeTree(dir: string, remote: string, ours: string, theirs: string): Promise<string> {
  // Two clones that were both set up before the first push have no common commit.
  const args = ["merge-tree", "--write-tree", "-z", "--name-only", "--no-messages", "--allow-unrelated-histories", ours, theirs];
  const read = (out: string) => out.split("\0").filter(Boolean);
  try {
    return read((await git(dir, args)).toString())[0];
  } catch (e) {
    // Exit code 1 is a merge with conflicts: the tree, then the files.
    if (e instanceof GitError && e.code === 1) throw new ConflictError(remote, [...new Set(read(e.stdout).slice(1))]);
    throw e;
  }
}

/** Hooks let a test write at the worst moment. */
interface Hooks {
  beforeMove?: () => Promise<void>;
  beforePush?: () => Promise<void>;
}

/** integrate brings the fetched plans into the local ref, and says whether that changed it. */
async function integrate(dir: string, remote: string, hooks: Hooks): Promise<boolean> {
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
      const tree = await mergeTree(dir, remote, ours, theirs);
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
 * what the remote does not have. It says whether the plans here changed.
 */
export function syncPlans(root: string, hooks: Hooks = {}): Promise<boolean> {
  const lock = syncing.get(root) ?? new Lock();
  syncing.set(root, lock);
  return lock.run(() => sync(root, hooks));
}

async function sync(root: string, hooks: Hooks): Promise<boolean> {
  const { remote } = await readConfig(root);
  if (remote === null) throw new Error("sync is off in .beforecode/config.yaml (local mode); plans stay in this clone");
  if (remote.startsWith("-")) throw new Error(`invalid remote name ${JSON.stringify(remote)}`);
  if (!(await tips(root))[0]) throw new NoPlansError("no plans here yet");
  let changed = false;
  for (let left = pushes; left > 0; left--) {
    try {
      await withRemote(root, "fetch from", remote, ["fetch", "--quiet", "--no-tags", "--prune", "--no-write-fetch-head", remote, refspec]);
    } catch (e) {
      // Another program, such as bfc, syncs this clone at this moment.
      if (left === 1 || !(e instanceof GitError) || !/cannot lock ref|unable to write file/.test(e.message)) throw e;
      await sleep(300);
      continue;
    }
    changed = (await integrate(root, remote, hooks)) || changed;
    const [ours, theirs] = await tips(root);
    if (ours === theirs) return changed;
    await hooks.beforePush?.();
    try {
      await withRemote(root, "push to", remote, ["push", "--porcelain", remote, `${plansRef}:${plansRef}`]);
      return changed;
    } catch (e) {
      // "! <from>:<to> [rejected] (fetch first)": the remote has commits that
      // are not here. When two push at the same moment, the remote says
      // instead that it could not lock or update the ref. Any other failure
      // is one.
      if (!(e instanceof GitError) || !(/^!\t\S+\t\[rejected\]/m.test(e.stdout) || /cannot lock ref/.test(e.message))) throw e;
    }
  }
  throw new Error(`others kept pushing plans while the app tried ${pushes} times; the next sync tries again`);
}
