// Starts BeforeCode in a repository, or joins one whose remote has plans.
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { Setup } from "@shared/types";
import { configPath, readConfig } from "./plans/config";
import { commitFirst, git, line, plansRef, tip } from "./plans/git";
import { fetchPlans, refspec, remoteRef } from "./plans/sync";
import { checkFormat } from "./plans/writer";

/** The config of a new repository. Without a remote the plans stay in the clone (Local mode). */
const configOf = (alone: boolean, remote: string) => `# BeforeCode configuration. Change it through a pull request.
version: 13

approval:
  # Approvals by people other than the plan author needed before a plan is approved.
  # 0: the plan author may approve their own plan (self-approval).
  required_approvals: ${alone ? 0 : 1}

sync:
  # false: plans stay in this clone and are never pushed.
  enabled: ${!!remote}
${remote && `  # The git remote that receives refs/beforecode/plans.\n  remote: ${JSON.stringify(remote)}\n`}
claude:
  # The command that starts Claude Code: a name on PATH or an absolute path.
  command: claude
`;

/** What a repository without plans has. */
interface Found {
  top: string;
  /** Its config is there already, such as in a clone of a repository that was set up but whose plans were never pushed. */
  config: boolean;
  /** The remote that has or gets the plans, "" for Local mode. */
  remote: string;
}

async function look(dir: string): Promise<Found> {
  const top = await line(dir, ["rev-parse", "--show-toplevel"]).catch((e: Error) => {
    throw new Error(e.message.replace(/^fatal: /, ""));
  });
  const remotes = (await line(top, ["remote"])).split("\n").filter(Boolean);
  const config = await readConfig(top);
  const remote = config.remote ?? "";
  if (config.found) {
    if (remote && !remotes.includes(remote)) throw new Error(`${configPath} names the git remote ${JSON.stringify(remote)}, which this clone does not have; add it with git remote add ${remote} <url>, or change sync in that file`);
    return { top, config: true, remote };
  }
  return { top, config: false, remote: remotes.includes("origin") ? "origin" : (remotes[0] ?? "") };
}

/** hasPlans says whether the clone has the Plans ref. */
const hasPlans = (dir: string) => tip(dir).then(() => true, () => false);

/** addRefspec has every git fetch bring the plans too. */
async function addRefspec(dir: string, remote: string): Promise<void> {
  const known = await line(dir, ["config", "--get-all", `remote.${remote}.fetch`]).catch(() => "");
  if (!known.split("\n").includes(refspec)) await git(dir, ["config", "--add", `remote.${remote}.fetch`, refspec]);
}

/** take brings the plans of the remote into a clone that has none, and says whether the remote has some. */
async function take(top: string, remote: string): Promise<boolean> {
  await fetchPlans(top, remote);
  const theirs = await line(top, ["rev-parse", "--verify", "--quiet", `${remoteRef}^{commit}`]).catch(() => "");
  if (!theirs) return false;
  checkFormat((await git(top, ["show", `${theirs}:format-version`]).catch(() => "")).toString());
  await addRefspec(top, remote);
  await git(top, ["update-ref", "-m", `bfc: take the plans of ${remote}`, plansRef, theirs, "0".repeat(theirs.length)]);
  return true;
}

/**
 * prepare says what a repository without plans needs from the developer, null
 * when it has plans or its remote had some, which are here then. It fails in a
 * folder that is no repository.
 */
export async function prepare(dir: string): Promise<Setup | null> {
  if (await hasPlans(dir)) return null;
  const { top, config, remote } = await look(dir);
  if (!remote) return { config, remote, error: "" };
  try {
    return (await take(top, remote)) ? null : { config, remote, error: "" };
  } catch (e) {
    return { config, remote, error: (e as Error).message };
  }
}

/**
 * setUp starts BeforeCode. A config that is there stays as it is; a new one
 * lets the developer approve their own plans when they work alone. It commits
 * nothing on a branch. A remote that has plans, or cannot be asked, is refused.
 */
export async function setUp(dir: string, alone: boolean): Promise<void> {
  if (await hasPlans(dir)) return;
  const { top, config, remote } = await look(dir);
  if (remote && (await take(top, remote))) return;
  if (!config) {
    const file = join(top, configPath);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, configOf(alone, remote), { flag: "wx" });
  }
  await commitFirst(top, "bfc init", { "format-version": "2\n" });
  if (remote) await addRefspec(top, remote);
}
