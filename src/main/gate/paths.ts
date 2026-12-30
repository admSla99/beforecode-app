// The rule of the gate for paths (ADR 0042 of admSla99/BeforeCode): a command
// names none outside the worktree of its session, links followed. The gate sees
// words, not what a program does with them, so most of this tells a path from a
// comment, a pattern or a route.
import { existsSync, lstatSync, readdirSync, readlinkSync, realpathSync } from "node:fs";
import { dirname, isAbsolute, join, parse as parsePath, relative, resolve, sep } from "node:path";

const windows = process.platform === "win32";

/** The devices that a command may always use. */
const devices = ["/dev/null", "/dev/stdin", "/dev/stdout", "/dev/stderr", "/dev/tty", "NUL"];

/** The directories at the root of Linux, of macOS and of the shell of Git for Windows, which are not on the disk of Windows. */
const systemDirs = [
  ...["bin", "boot", "dev", "etc", "home", "lib", "lib64", "media", "mnt", "opt", "private", "proc", "root", "run", "sbin", "srv", "sys", "tmp", "usr", "var"],
  ...["Applications", "Library", "System", "Users", "Volumes"],
  ...["cmd", "cygdrive", "mingw32", "mingw64", "clang64", "clangarm64", "ucrt64"],
];

/** A path with a drive, and the form /c/dir of it in the shell of Git for Windows. */
const drive = /^[A-Za-z]:[\\/]/;
const shellDrive = /^\/([A-Za-z])(\/|$)/;
/** A path on a server or a device: //server/share and //?/C:/dir. */
const networkPath = /^\/\/([.?]|[A-Za-z0-9][A-Za-z0-9$._-]*)\/[^/ ]/;
const homePath = /^~([A-Za-z_][A-Za-z0-9._-]*)?(\/|$)/;
/** A variable or a command that the shell puts the value of in its place. */
const expansion = /[$][A-Za-z0-9_{(@*]|`/;

/** outside is why the commands of a line may not run, "" when every path that they name is in root. A relative one is relative to cwd. */
export function outside(commands: string[][], root: string, cwd: string): string {
  const inside = followed(root);
  for (const [i, words] of commands.entries()) {
    for (const [j, word] of words.entries()) {
      if (j === 0 && opensComment(word, commands.slice(i))) continue;
      const where = leadsOutside(inside, cwd, word);
      if (where) return `no path outside the worktree: ${word} resolves to ${slashes(where)}, outside the worktree ${slashes(inside)} that this session works in; name only paths inside it`;
    }
  }
  return "";
}

const slashes = (path: string) => (windows ? path.replaceAll("\\", "/") : path);

/** placeIn is where in root the file at path is, links followed, "" when it is not in it. A relative path is relative to cwd. */
export function placeIn(root: string, cwd: string, path: string): string {
  const way = relative(followed(root), followed(resolve(cwd, path)));
  return way === ".." || way.startsWith(".." + sep) || isAbsolute(way) ? "" : slashes(way);
}

/**
 * opensComment says that word, the first one of the first of the commands, is
 * the /* of a comment in a text: a later word closes it. As the argument of a
 * command, as in rm -rf /*, it is a pattern of the shell for all of the root.
 */
function opensComment(word: string, commands: string[][]): boolean {
  return /^\/\*+$/.test(word) && commands.some((words, i) => words.some((later, j) => (i > 0 || j > 0) && later.endsWith("*/")));
}

/**
 * leadsOutside is where word leads when that is outside root, "" otherwise. A
 * word is a path when it has a drive or a .. segment, is ~ or ~name or in one of
 * them, or starts with a slash and leads somewhere; so is the value of a
 * --flag=value. Every other word is text or a path inside.
 */
function leadsOutside(root: string, cwd: string, word: string): string {
  const equals = word.startsWith("-") ? word.indexOf("=") : -1;
  for (const c of [word, equals < 0 ? "" : word.slice(equals + 1)]) {
    if (!c || c.includes("://") || devices.includes(c)) continue;
    const slash = c.replaceAll("\\", "/");
    const up = slash.split("/").includes("..");
    let path: string;
    if (homePath.test(slash)) return c; // the home directory is never the worktree
    if (drive.test(c)) path = c;
    else if (slash.startsWith("/")) {
      if (!up && !leadsSomewhere(c, slash)) continue;
      const share = parsePath(c).root;
      if (!windows || (share.length > 1 && share.toLowerCase() === parsePath(root).root.toLowerCase())) path = c;
      else if (c.startsWith("/") && shellDrive.test(slash)) path = `${slash[1].toUpperCase()}:${slash.slice(2) || "/"}`;
      else return c; // rooted, but not at the drive or the share of root
    } else if (up) path = join(cwd, c);
    else continue;
    if (!isAbsolute(path)) return path; // a drive on a system without drives
    const real = followed(path);
    const way = relative(root, real);
    if (way === ".." || way.startsWith(".." + sep) || isAbsolute(way)) return real;
  }
  return "";
}

/**
 * leadsSomewhere says that the word c, whose backslashes are turned in slash,
 * can be a path from the root of a machine: / alone, also as /. or as the /: of
 * a mount, or one whose first part names a system directory, a drive or a server
 * on Windows, or on another system what exists there. The first part may be a
 * pattern of the shell for such a name, or hold a variable or a command, which
 * may be empty: rm -rf "/$DIR". //, /api and /func main/ are text.
 */
function leadsSomewhere(c: string, slash: string): boolean {
  if (slash === "/") return true;
  const first = slash.replace(/^\/+/, "").split("/")[0];
  if (!first) return false;
  if (first === "." || first === ":") return c.startsWith("/"); // \. is a pattern
  const name = first.split(":")[0]; // as in -v /etc:/mnt
  if (systemDirs.includes(name) || c === "/$") return true; // a line is cut at the ( of /$(ls)
  if (!c.includes("\\") && (expansion.test(first) || matchesRoot(first))) return true;
  if (!windows) return name !== "" && !!lstatSync("/" + name, { throwIfNoEntry: false });
  return networkPath.test(slash) || (c.startsWith("/") && driveExists(name)); // \d and \b are patterns, no drives
}

const driveExists = (name: string) => windows && /^[A-Za-z]$/.test(name) && existsSync(`${name}:\\`);

/** matchesRoot says that first, the first part of a rooted word, is a pattern of the shell for a name in the root. */
function matchesRoot(first: string): boolean {
  if (!/[*?[{]/.test(first)) return false;
  const names = windows ? systemDirs : [...systemDirs, ...readdirSync("/")];
  return first
    .split(/[{},]/)
    .filter(Boolean)
    .some((alternative) => {
      if (driveExists(alternative)) return true;
      const pattern = patternOf(alternative);
      // /.* is also /.., the root itself.
      return !!pattern && ((alternative.startsWith(".") && pattern.test("..")) || names.some((name) => pattern.test(name)));
    });
}

/** patternOf is the shell pattern glob, of *, ? and [a-z], as a regular expression; null when it is none. */
function patternOf(glob: string): RegExp | null {
  const text = glob.replaceAll("[!", "[^");
  const parts = text.match(/\*|\?|\[(?!\^\])\^?(?:[^\]\\-](?:-[^\]\\-])?)+\]|[^[]/gu) ?? [];
  if (parts.join("") !== text) return null;
  const source = parts.map((part) => (part === "*" ? ".*" : part === "?" ? "." : part.length > 2 ? part : part.replace(/[\\^$.+()\]{}|/]/, "\\$&")));
  try {
    return new RegExp(`^${source.join("")}$`, "su");
  } catch {
    return null; // a range that goes backwards
  }
}

/** followed is path with every link followed. What does not exist, a link may lead to it, stays as it is written. */
export function followed(path: string, links = 40): string {
  path = resolve(path);
  const rest: string[] = [];
  for (let at = path; ; ) {
    try {
      return join(realpathSync.native(at), ...rest);
    } catch {
      // A link to what is not there yet leads there all the same.
      const target = links > 0 ? linkOf(at) : null;
      if (target !== null) return followed(join(resolve(dirname(at), target), ...rest), links - 1);
    }
    const parent = dirname(at);
    if (parent === at) return path;
    rest.unshift(at.slice(parent.length).replace(/^[\\/]/, ""));
    at = parent;
  }
}

function linkOf(path: string): string | null {
  try {
    return readlinkSync(path);
  } catch {
    return null;
  }
}
