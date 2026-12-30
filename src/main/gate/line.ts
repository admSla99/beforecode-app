// Reads a shell command line as the gate needs it (ADR 0042 and 0059 of
// admSla99/BeforeCode): which commands it runs, each as its words. It starts
// nothing and reads no file. Where the shell could read a line in two ways, the
// commands of both are there, so that neither hides one.

export interface Line {
  /** The words between two separators, without quotes and escapes. */
  parts: string[][];
  /** The files that the line redirects output to. */
  written: string[];
}

const add = (a: Line, b: Line): Line => ({ parts: a.parts.concat(b.parts), written: a.written.concat(b.written) });

/**
 * parse splits command at ;, &, &&, ||, | and newlines. The text of a heredoc
 * is read as commands too, because a shell may run it.
 */
export function parse(command: string): Line {
  const line = readings(command);
  // Git Bash drops a carriage return and other shells take it for a letter.
  return command.includes("\r") ? add(line, readings(command.replaceAll("\r", ""))) : line;
}

/**
 * readings reads command in every way that a # in it can be read: it starts a
 * comment, or it is text, as in ${line%% #*}. The shell starts a comment only
 * outside quotes, so the line after one starts afresh, and the rest from there
 * is judged too, whatever quotes the comment holds.
 */
function readings(command: string): Line {
  const chars = [...command];
  const fresh = new Set<number>();
  const comments: number[] = [];
  let line = read(chars, 0, fresh, comments);
  // read adds to comments while this goes on.
  for (let at = 0; at < comments.length; at++) {
    let next = comments[at];
    while (next < chars.length && chars[next] !== "\n") next++;
    const rest = read(chars, next, fresh, comments);
    line.parts.push(...rest.parts);
    line.written.push(...rest.written);
  }
  return line;
}

/** What may stand before a redirection: the number or the name of its descriptor. */
const descriptorName = /^([0-9]+|\{[A-Za-z_][A-Za-z0-9_]*\})$/;

/** A descriptor after a >, such as &2, &- or &2-, that ends there: >&2x writes the file 2x. */
const duplicates = /^&([0-9]+-?|-)(?=[ \t\n;&|<>()]|$)/;

/**
 * read splits the characters from the one at from. Each # that may start a
 * comment is text here, and its place goes to comments. fresh has the ends of
 * the lines where an earlier reading was outside quotes: from there on this one
 * would find the same, so it stops, which keeps a long text with many comments
 * cheap.
 */
function read(chars: string[], from: number, fresh: Set<number>, comments: number[]): Line {
  const line: Line = { parts: [], written: [] };
  let words: string[] = [];
  let word = "";
  let inWord = false;
  let target = false; // the next word is the file that a redirection writes
  let file = false; // the same, also of one that reads
  let redirected: boolean[] = []; // for each word, whether it belongs to a redirection
  const take = (text: string) => {
    word += text;
    inWord = true;
  };
  const endWord = () => {
    if (inWord) {
      words.push(word);
      redirected.push(file);
      if (target) line.written.push(word);
      target = file = false;
    }
    word = "";
    inWord = false;
  };
  const endNumber = () => {
    file ||= descriptorName.test(word);
    endWord();
    file = false;
  };
  const endPart = () => {
    endWord();
    if (words.length) line.parts.push(words);
    // The file and the descriptor of a redirection are no words of the command,
    // as in >log git push, which is then judged without them too.
    if (redirected.includes(true)) {
      const rest = words.filter((_, i) => !redirected[i]);
      if (rest.length) line.parts.push(rest);
    }
    words = [];
    redirected = [];
    target = file = false;
  };
  const redirect = () => (target = file = true);

  scan: for (let i = from; i < chars.length; i++) {
    const c = chars[i];
    const next = chars[i + 1];
    switch (c) {
      case "\\":
        if (next === undefined) break;
        i++;
        if (next !== "\n") take(next); // else the lines are joined
        break;
      case "'":
        inWord = true;
        for (i++; i < chars.length && chars[i] !== "'"; i++) word += chars[i];
        break;
      case '"':
        inWord = true;
        for (i++; i < chars.length && chars[i] !== '"'; i++) {
          if (chars[i] === "\\" && i + 1 < chars.length && '"\\$`\n'.includes(chars[i + 1])) i++;
          else {
            word += chars[i];
            continue;
          }
          if (chars[i] !== "\n") word += chars[i];
        }
        break;
      case "$":
        if (next === "'") {
          // $'...' can spell any character; a \' does not end it.
          inWord = true;
          for (i += 2; i < chars.length && chars[i] !== "'"; i++) {
            if (chars[i] === "\\" && i + 1 < chars.length) i++;
            word += chars[i];
          }
        } else if (next !== '"') take(c); // the quotes after $" delimit the word
        break;
      case "(":
      case ")":
      case ";":
        endPart();
        break;
      case " ":
      case "\t":
      case "\r":
        endWord();
        break;
      case "\n":
        endPart();
        if (fresh.has(i)) break scan;
        fresh.add(i);
        break;
      case "|":
        endPart();
        if (next === "|" || next === "&") i++;
        break;
      case "&":
        if (next === ">") {
          // &> and &>>: both outputs to a file
          endWord();
          redirect();
          i++;
        } else {
          endPart();
          if (next === "&") i++;
        }
        break;
      case ">": {
        if (next === "(") break; // process substitution
        // >&2 and 2>&1 write no file.
        const same = duplicates.exec(chars.slice(i + 1, i + 40).join(""));
        endNumber();
        if (same) {
          i += same[0].length;
          break;
        }
        redirect();
        while (chars[i + 1] === ">" || chars[i + 1] === "|") i++;
        // What follows the file of >&file is an argument: git push >&log --force.
        if (chars[i + 1] === "&") i++;
        break;
      }
      case "<":
        // The file is a word of its own, so that its path is judged.
        if (next === "(") break;
        endNumber();
        file = true;
        while (chars[i + 1] === "<") i++;
        break;
      default:
        if (c === "#" && !inWord && (i === 0 || " \t\n;&|()".includes(chars[i - 1]))) comments.push(i);
        take(c);
    }
  }
  endPart();
  for (const part of line.parts) {
    // git diff --output=FILE writes a file like a redirection does.
    part.forEach((w, i) => {
      if (w.startsWith("--output=")) line.written.push(w.slice("--output=".length));
      else if (w === "--output" && i + 1 < part.length) line.written.push(part[i + 1]);
    });
  }
  return line;
}

/** nameOf is the command of word without its directory and .exe, in lower case, as Windows finds a program in any case. */
export const nameOf = (word: string) => word.toLowerCase().replaceAll("\\", "/").split("/").at(-1)!.replace(/\.exe$/, "");

/** The commands whose -c argument is a command line. */
const shells = ["sh", "bash", "zsh", "dash", "ksh"];

/** How deep a line may stand in another one. */
const deepest = 3;

/**
 * commands is the words of each command that the line runs, without what only
 * runs another one: bfc evidence run, rtk, NAME=value, env and the words of
 * loops and conditions. The string of sh -c and the like is a line of its own.
 */
export function commands(line: Line, depth = 0): string[][] {
  const all: string[][] = [];
  const inner = (text: string) => {
    if (depth < deepest) all.push(...commands(parse(text), depth + 1));
  };
  for (const part of line.parts) {
    let words = part;
    for (let before = -1; before !== words.length; ) {
      before = words.length; // one wrapper may stand in another
      const [behind, text] = behindRtk(withoutPrefixes(withoutEvidence(words)));
      words = behind;
      if (text) inner(text);
    }
    if (!words.length) continue;
    all.push(words);
    if (!shells.includes(nameOf(words[0]))) continue;
    const at = words.findIndex((w, i) => i > 0 && /^-(?!-).*c$/s.test(w));
    if (at > 0 && at + 1 < words.length) inner(words[at + 1]);
  }
  return all;
}

/** withoutEvidence is what bfc evidence run [--rejects] [--task T-n] [--] runs (ADR 0039). */
function withoutEvidence(words: string[]): string[] {
  while (words.length >= 3 && nameOf(words[0]) === "bfc" && words[1] === "evidence" && words[2] === "run") {
    let i = 3;
    for (; i < words.length && words[i].startsWith("-") && words[i] !== "--"; i++) if (words[i] === "--task") i++;
    words = words.slice(words[i] === "--" ? i + 1 : i);
  }
  return words;
}

const assignment = /^[A-Za-z_][A-Za-z0-9_]*=/;

/** The words of the shell that stand before a command in a loop, a condition or a group. */
const keywords = ["if", "then", "elif", "else", "while", "until", "do", "!", "{"];

/** withoutPrefixes removes what runs another command without being it. */
function withoutPrefixes(words: string[]): string[] {
  while (words.length) {
    const [first] = words;
    if (assignment.test(first) || keywords.includes(first) || ["command", "exec", "nohup", "time"].includes(nameOf(first))) words = words.slice(1);
    else if (nameOf(first) === "env") {
      words = words.slice(1);
      while (words.length && (words[0].startsWith("-") || assignment.test(words[0]))) words = words.slice(["-u", "-C", "-S"].includes(words[0]) ? 2 : 1);
    } else return words;
  }
  return words;
}

/** The commands of rtk that give their arguments to a shell. */
const rtkLines = ["run", "err", "test", "summary"];

/** withoutOptions is words from the first one that is no option. The options of rtk before a command take no value. */
const withoutOptions = (words: string[]) => {
  const at = words.findIndex((w) => !w.startsWith("-"));
  return at < 0 ? [] : words.slice(at);
};

/**
 * behindRtk is what words run when they start rtk, which shortens the output of
 * a command: the words of that command, a line for a shell, or both when rtk may
 * read them either way. A command of rtk itself, such as rtk gain, comes back
 * under its name.
 */
function behindRtk(words: string[]): [words: string[], line: string] {
  if (!words.length || nameOf(words[0]) !== "rtk") return [words, ""];
  const rest = withoutOptions(words.slice(1));
  if (!rest.length) return [words, ""];
  const [name, ...after] = rest;
  const args = withoutOptions(after);
  if (name === "read") return [["head", ...after], ""]; // what rtk makes of cat, head and tail
  const line = rtkLines.includes(name);
  if (name !== "proxy" && !line) return [rest, ""];
  if (name === "run") {
    const text = lineOption(after);
    // The words stay beside it: one may be the file of a redirection.
    if (text !== null) return [words, text];
  }
  if (!args.length) return [words, ""];
  if (args.length === 1) return [[], args[0]];
  return [args, line ? args.join(" ") : ""];
}

/** lineOption is the value of -c or --command among the options that args start with, null without one. */
function lineOption(args: string[]): string | null {
  for (const [i, a] of args.entries()) {
    if (!a.startsWith("-") || a === "--") return null;
    if (a === "-c" || a === "--command") return args[i + 1] ?? "";
    if (a.startsWith("--command=")) return a.slice("--command=".length);
    if (a.startsWith("-c")) return a.slice(2).replace(/^=/, "");
  }
  return null;
}
