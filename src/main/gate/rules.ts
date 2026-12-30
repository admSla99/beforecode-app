// The rules of the gate that need only the words of a command (ADR 0042 of
// admSla99/BeforeCode): the fixed denials, and the table of commands that only
// an entry of gate.allow permits.
import { commands, nameOf, type Line } from "./line";

export interface Facts {
  /** The name of the default branch, such as "main". */
  defaultBranch: string;
  /** The branch that the session has checked out, "" when detached. */
  current: string;
}

/** The commands of bfc, where one is installed, that are for people. */
const gates = ["submit", "approve", "request-changes", "withdraw", "close", "done", "acknowledge"];

const forcePush = "no force push: ";
const toDefault = "no push to the default branch: ";
const plansRef = "no write to refs/beforecode/: ";

/** pushes says that the line runs git push, the one denial that needs the branches. */
export const pushes = (line: Line) => commands(line).some((words) => gitCommand(words)[0] === "push");

/** fixed is why no config can allow the line, "" when nothing speaks against it. The paths are judged in paths.ts. */
export function fixed(line: Line, facts: Facts): string {
  if (line.written.some(namesPlansRef)) return plansRef + "it writes to refs/beforecode/, which only BeforeCode writes";
  for (const words of commands(line)) {
    const why = fixedCommand(words, facts);
    if (why) return why;
  }
  return "";
}

function fixedCommand(words: string[], facts: Facts): string {
  if (nameOf(words[0]) === "bfc") {
    const command = words.slice(1).find((w) => !w.startsWith("-"));
    return command && gates.includes(command) ? `no Gate: bfc ${command} is a Gate, which is for people` : "";
  }
  const [sub, args] = gitCommand(words);
  const why = sub === "push" ? pushDenial(args, facts) : "";
  if (why) return why;
  return words.some(namesPlansRef) && !readsRefs.has(sub) ? plansRef + "it names refs/beforecode/, which only BeforeCode writes" : "";
}

const namesPlansRef = (word: string) => word.replaceAll("\\", "/").toLowerCase().includes("refs/beforecode");

/** The git commands that cannot change a ref. */
const readsRefs = new Set(["show", "log", "diff", "cat-file", "rev-parse", "ls-tree", "show-ref", "for-each-ref", "rev-list", "merge-base", "ls-remote", "name-rev", "describe", "grep", "blame", "ls-files"]);

/** gitCommand is the command of git and its arguments, "" when words do not run git. */
function gitCommand(words: string[]): [command: string, args: string[]] {
  if (nameOf(words[0]) === "git") {
    for (let i = 1; i < words.length; i++) {
      if (!words[i].startsWith("-")) return [words[i], words.slice(i + 1)];
      if (["-C", "-c", "--git-dir", "--work-tree", "--namespace", "--super-prefix", "--config-env"].includes(words[i])) i++;
    }
  }
  return ["", []];
}

function pushDenial(args: string[], { defaultBranch, current }: Facts): string {
  const plain: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (["-f", "--force", "--mirror", "--force-if-includes"].includes(a) || a.startsWith("--force-with-lease")) return `${forcePush}git push ${a} rewrites what the remote has`;
    if (a === "--all") return `${toDefault}git push --all pushes the default branch ${defaultBranch}`;
    if (["-o", "--push-option", "--repo", "--receive-pack", "--exec"].includes(a)) i++;
    else if (a.startsWith("--")) continue;
    else if (a.startsWith("-") && a.length > 1) {
      if (a.includes("f")) return `${forcePush}git push ${a} rewrites what the remote has`;
    } else plain.push(a);
  }
  const specs = plain.slice(1);
  const forced = specs.find((s) => s.startsWith("+"));
  if (forced) return `${forcePush}the refspec ${forced} forces the update`;
  if (!specs.length && current && current === defaultBranch) return `${toDefault}git push without a refspec pushes the checked-out branch, which is the default branch ${defaultBranch}`;
  for (const s of specs) {
    const colon = s.indexOf(":");
    let to = s.slice(colon + 1).replace(/^refs\/heads\//, "").replace(/^\+/, "");
    if (to === "HEAD" || to === "@") to = current;
    if (to && to === defaultBranch) return `${toDefault}the refspec ${s} updates the default branch ${defaultBranch}`;
  }
  return "";
}

const network = "sends or loads over the network";
const machine = "changes the machine";
const shared = "changes what the clone shares with the developer";
const publishes = "publishes";

/** The programs that are refused whatever their arguments are. */
const programs = new Map([
  ...["curl", "wget", "ssh", "scp", "sftp", "rsync", "nc"].map((name) => [name, network] as const),
  ...["sudo", "powershell", "pwsh", "cmd", "reg", "setx", "taskkill", "pkill", "killall"].map((name) => [name, machine] as const),
]);

export interface Refusal {
  /** The command without the quotes of its arguments. */
  command: string;
  /** What such a command does. */
  group: string;
  /** The entry of gate.allow that permits it. */
  entry: string;
}

/** configReads says that git config with args only shows something. */
const configReads = (args: string[]) => {
  const plain = plainWords(args, "-f", "--file", "--blob", "--type", "--default");
  if (["get", "list"].includes(plain[0]) || args.some((a) => a.startsWith("--get") || a === "--list" || a === "-l")) return true;
  return plain.length === 1 && plain[0] !== "edit" && !args.some((a) => a === "-e" || /^--(edit|unset|remove|rename)/.test(a));
};

/**
 * configChange is the first command of the line that writes to the config of
 * git, null when none does or allow permits it. A worktree has the config of the
 * clone: what an agent sets there, such as user.email, holds for the developer.
 */
export function configChange(line: Line, allow: string[]): Refusal | null {
  const found = commands(line).find((words) => {
    const [sub, args] = gitCommand(words);
    return sub === "config" && !configReads(args);
  });
  const permitted = allow.some((one) => ["git", "git config"].includes(one.split(/\s+/).filter(Boolean).join(" ")));
  return found && !permitted ? { command: found.join(" "), group: shared, entry: "git config" } : null;
}

/** refused is the first command of the line that the table has and no entry of allow permits. An entry permits the commands that start with its words. */
export function refused(line: Line, allow: string[]): Refusal | null {
  for (const words of commands(line)) {
    const [group, entry] = lookUp(words);
    if (!group) continue;
    const permitted = allow.some((one) => {
      const want = one.split(/\s+/).filter(Boolean);
      return want.length > 0 && [words, entry.split(" ")].some((have) => want.every((w, i) => have[i] === w));
    });
    if (!permitted) return { command: words.join(" "), group, entry };
  }
  return null;
}

/** lookUp is the group of a command of the table and its entry in gate.allow. */
function lookUp(words: string[]): [group: string, entry: string] {
  const [name, args] = [nameOf(words[0]), words.slice(1)];
  const group = programs.get(name);
  if (group) return [group, name];
  switch (name) {
    case "git":
      return lookUpGit(words);
    case "gh": {
      const plain = plainWords(args, "-R", "--repo");
      // What follows gh api is a path, not a command.
      if (!ghReads(args, plain)) return [network, ["gh", ...plain.slice(0, plain[0] === "api" ? 1 : 2)].join(" ")];
      break;
    }
    case "npm": {
      const [command] = plainWords(args, "--prefix", "-w", "--workspace");
      if (command === "publish") return [publishes, "npm publish"];
      if (["install", "i", "add"].includes(command) && hasFlag(args, "g", "--global")) return [machine, "npm install -g"];
      break;
    }
    case "cargo":
      if (plainWords(args, "--config", "-C", "-Z").find((w) => !w.startsWith("+")) === "publish") return [publishes, "cargo publish"];
      break;
    case "docker":
      if (plainWords(args, "-c", "--context", "-H", "--host", "--config")[0] === "push") return [publishes, "docker push"];
  }
  return ["", ""];
}

function lookUpGit(words: string[]): [group: string, entry: string] {
  const [sub, args] = gitCommand(words);
  let reads = false;
  switch (sub) {
    case "push":
      return [network, "git push"];
    case "config": {
      const flag = ["--global", "--system"].find((f) => args.includes(f));
      return flag ? [machine, `git config ${flag}`] : ["", ""];
    }
    case "gc":
    case "update-ref":
      break;
    case "clean":
      reads = hasFlag(args, "n", "--dry-run", "e");
      break;
    case "stash":
      reads = ["list", "show"].includes(args[0]);
      break;
    case "worktree":
      reads = args[0] === "list";
      break;
    case "remote":
      reads = [undefined, "show", "get-url"].includes(plainWords(args)[0]);
      break;
    case "branch":
      reads = branchReads(args);
      break;
    default:
      return ["", ""];
  }
  return reads ? ["", ""] : [shared, `git ${sub}`];
}

/** The programs that publish, each with the commands that do. */
const publishers: Record<string, string[]> = {
  ...Object.fromEntries(["npm", "pnpm", "yarn", "bun", "cargo", "poetry", "uv", "vsce", "ovsx", "lerna", "electron-builder"].map((name) => [name, ["publish"]])),
  ...Object.fromEntries(["docker", "podman", "helm", "gem"].map((name) => [name, ["push"]])),
  twine: ["upload"],
  mvn: ["deploy"],
  goreleaser: ["release"],
};

/**
 * ships is why the line would take something out of the worktree of a question,
 * or change what the clone shares, "" when it would not (ADR 0060 of
 * admSla99/BeforeCode). No config lifts it. HEAD stays detached there, so that a
 * merge or a reset moves no branch.
 */
export function ships(line: Line): string {
  for (const words of commands(line)) {
    const why = commandShips(words);
    if (why) return `nothing leaves a question: ${why}`;
  }
  return "";
}

function commandShips(words: string[]): string {
  const [name, args] = [nameOf(words[0]), words.slice(1)];
  if (name === "git") return gitShips(words);
  if (name === "gh" && !ghReads(args, plainWords(args, "-R", "--repo"))) return "gh only shows things here, such as gh pr view";
  // The options of npm with a value, as in the table.
  const plain = plainWords(name === "npm" ? plainWords(args, "--prefix", "-w", "--workspace") : args);
  return plain.some((word) => Object.hasOwn(publishers, name) && publishers[name].includes(word)) ? `\`${words.slice(0, 3).join(" ")}\` publishes` : "";
}

function gitShips(words: string[]): string {
  const [sub, args] = gitCommand(words);
  const flag = (...names: string[]) => args.some((a) => names.includes(a));
  let reads = false;
  switch (sub) {
    case "commit":
    case "commit-tree":
      return `git ${sub} commits, and nothing is committed here`;
    case "push":
    case "send-pack":
    case "send-email":
      return `git ${sub} sends, and nothing is sent from here`;
    case "update-ref":
    case "symbolic-ref":
    case "fast-import":
    case "filter-branch":
    case "replace":
    case "rebase":
      break;
    case "checkout":
      reads = flag("--detach") || restoresFiles(args);
      break;
    case "switch":
      reads = flag("--detach", "-d");
      break;
    case "branch":
      reads = branchReads(args);
      break;
    case "tag":
      reads = !args.length || flag("-l", "--list", "--contains", "--points-at", "--merged");
      break;
    case "stash":
    case "notes":
      reads = ["list", "show"].includes(args[0]);
      break;
    case "worktree":
      reads = args[0] === "list";
      break;
    case "remote":
      reads = [undefined, "show", "get-url"].includes(plainWords(args)[0]);
      break;
    case "config":
      reads = flag("-l", "--list", "list", "get") || args.some((a) => a.startsWith("--get")) || plainWords(args, "-f", "--file").length === 1;
      break;
    case "fetch":
    case "pull": // origin main:copy makes the branch copy
      reads = !plainWords(args).some((w) => w.includes(":") && !w.includes("://") && !w.includes("@"));
      break;
    default:
      return "";
  }
  if (reads) return "";
  if (sub === "checkout" || sub === "switch") return `git ${sub} could work on a branch of the clone; use git switch --detach <commit>, or git checkout <commit> -- <file>`;
  return `git ${sub} ${shared}`;
}

/** restoresFiles says that git checkout with args takes files after --, and neither makes a branch nor goes to one, as `git checkout main --` does. */
function restoresFiles(args: string[]): boolean {
  const end = args.indexOf("--");
  return end >= 0 && end < args.length - 1 && !args.slice(0, end).some((a) => /^(-b|-B|--orphan)/.test(a));
}

const listing = new Set(["--all", "--remotes", "--verbose", "--show-current", "--sort", "--format", "--abbrev", "--no-abbrev", "--column", "--no-column", "--color", "--no-color", "--ignore-case"]);
const filtering = new Set(["--list", "--merged", "--no-merged", "--contains", "--no-contains", "--points-at"]);

/** branchReads says that git branch only lists: every option is one of a listing, and a name stands beside one that takes a pattern or a commit. */
function branchReads(args: string[]): boolean {
  let [names, filters] = [false, false];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    const name = a.split("=")[0];
    if (a === "--sort" || a === "--format") i++; // the next word is its value
    else if (!a.startsWith("-")) names = true;
    else if (/^-[arvli]+$/.test(a)) filters ||= a.includes("l");
    else if (filtering.has(name)) filters = true;
    else if (!listing.has(name)) return false;
  }
  return filters || !names;
}

/** ghReads says that gh with args only shows something. plain is args without the options. */
function ghReads(args: string[], plain: string[]): boolean {
  if (!plain.length || plain[0] === "status" || plain[0] === "help") return true;
  if (args.length === plain.length + 1 && args.at(-1) === "--help") return true;
  return plain[0] !== "api" && ["view", "list", "status", "diff", "checks"].includes(plain[1]);
}

/** plainWords is args without the options, and without the values of the options in valued. */
function plainWords(args: string[], ...valued: string[]): string[] {
  return args.filter((a, i) => {
    // An option that is itself the value of one has none.
    let value = false;
    for (let j = i - 1; j >= 0 && valued.includes(args[j]); j--) value = !value;
    return !value && !a.startsWith("-");
  });
}

/** hasFlag says that args have the option long, or the letter short among joined ones as in -nd, before a --. What follows the letter valued is its value. */
function hasFlag(args: string[], short: string, long: string, valued = ""): boolean {
  const end = args.indexOf("--");
  return (end < 0 ? args : args.slice(0, end)).some((a) => {
    if (a === long) return true;
    if (!/^-(?!-)/.test(a)) return false;
    const letters = a.slice(1);
    const value = valued ? letters.indexOf(valued) : -1;
    return (value < 0 ? letters : letters.slice(0, value)).includes(short);
  });
}
