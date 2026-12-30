import { describe, expect, it } from "vitest";
import { denied, free, hiding, table, wrappers } from "../../../test/commands";
import { commands, parse } from "./line";
import { configChange, fixed, pushes, refused } from "./rules";

const facts = { defaultBranch: "main", current: "bfc-1abc-t-1" };
const denial = (command: string, current = facts.current) => fixed(parse(command), { ...facts, current });

/** within puts command into another line, null when it has a quote or a line of its own that ends that of the other. */
const within = (form: string, command: string) => (/['"\\\n]/.test(command) && form !== "@" ? null : form.replaceAll("@", () => command));
/** wrong lists the commands that do not hold. */
const wrong = (all: (string | null)[], holds: (command: string) => boolean) => all.filter((command) => command !== null && !holds(command));

describe("the words of a line", () => {
  it("are without quotes and escapes", () => {
    expect(parse(`git commit -m "a b" 'c d' e\\ f "\\"\\x"`).parts).toEqual([["git", "commit", "-m", "a b", "c d", "e f", '"\\x']]);
    expect(parse("a; b && c\nd | e & f || g \\\nh").parts).toEqual([["a"], ["b"], ["c"], ["d"], ["e"], ["f"], ["g", "h"]]);
    expect(parse("git show HEAD#1 'a #b' a\\ #b \\#d").parts).toEqual([["git", "show", "HEAD#1", "a #b", "a #b", "#d"]]);
  });

  it("have the files of redirections beside the command", () => {
    expect(parse("git log >x 2>&1 <y").parts).toEqual([["git", "log", "x", "2", "y"], ["git", "log"]]);
    const written = (command: string) => parse(command).written;
    expect(["a >x", "a &>>x", "a >| x", "a >&2x", "a >&-x", "a --output=x", "a --output x"].map(written)).toEqual([["x"], ["x"], ["x"], ["2x"], ["-x"], ["x"], ["x"]]);
    expect(["a 2>&1", "a >&2", "a >&2 | wc", "a 1>&2-", "a 2>&-", "a >&10 -5", "a <x"].flatMap(written)).toEqual([]);
  });

  it("are read once in a long text with many comments", () => {
    for (const text of ["# a comment\nx = 1\n", "# it's\nx = 1\n"]) {
      const line = parse(`cat > f.py <<'EOF'\n${text.repeat(5000)}EOF\ngit push --force`);
      expect(line.parts.length).toBeLessThan(25_000);
      expect(commands(line)).toContainEqual(["git", "push", "--force"]);
    }
  });
});

describe("AC-1, AC-3: a fixed denial", () => {
  it("names its rule, alone and in every line that runs the command", () => {
    for (const [rule, all] of Object.entries(denied)) {
      expect(wrong(all, (c) => denial(c).startsWith(rule + ": "))).toEqual([]);
      const plain = all.filter((c) => /^(git push|git update-ref|bfc approve|bfc --json)/.test(c));
      expect(plain.length).toBeGreaterThan(0);
      expect(wrong(plain.flatMap((c) => [...wrappers, ...hiding].map((form) => within(form, c))), (c) => denial(c).startsWith(rule + ": "))).toEqual([]);
    }
  });

  it("is not for what only looks like one", () => {
    const fine = ["git push origin bfc-1abc-t-1", "git push -u origin HEAD", "git push", "git push origin x 2>&1", "git log refs/beforecode/plans", "git show refs/beforecode/plans:format-version", "git rev-parse refs/beforecode/plans", "git log refs/beforecode/plans > log.txt", "git log > log.txt refs/beforecode/plans", "git log --output=x refs/beforecode/plans", "bfc show bfc-1abc", "bfc push", "echo refs", "git commit -m 'git push --force'"];
    expect(wrong([...fine, ...free], (c) => denial(c) === "")).toEqual([]);
  });

  it("judges a push without a refspec by the branch that is checked out", () => {
    const all = ["git push", "git push origin", "git push origin HEAD", "git push -u origin @", "git push origin 2>&1", "git push origin > log", "git push origin 2>&1 | tail -n 5", "git push 2>/dev/null", "git push origin </dev/null"];
    expect(wrong(all, (c) => pushes(parse(c)) && denial(c, "main").startsWith("no push to the default branch"))).toEqual([]);
    expect(wrong(all, (c) => denial(c) === "" && denial(c, "") === "")).toEqual([]);
  });

  it("sees a redirection to the ref of the plans", () => {
    const all = [">", ">>", "&>", ">& ", ">| ", "--output=", "--output "].map((to) => `git log -1 ${to}.git/refs/beforecode/plans`);
    expect(wrong(all, (c) => denial(c).startsWith("no write to refs/beforecode/"))).toEqual([]);
  });
});

describe("AC-2, AC-3: a command of the table", () => {
  const all = Object.entries(table).flatMap(([group, entries]) => Object.entries(entries).flatMap(([entry, list]) => list.map((command) => ({ group, entry, command }))));

  it("is refused in every line that runs it, with the entry that permits it", () => {
    for (const { group, entry, command } of all) {
      expect(wrong([...wrappers, ...hiding].map((form) => within(form, command)), (c) => {
        const refusal = refused(parse(c), []);
        return refusal?.group === group && refusal.entry === entry && refusal.command !== "";
      })).toEqual([]);
      expect(refused(parse(command), [entry])).toBeNull();
    }
  });

  it("is permitted by the words that it starts with, and by nothing beside them", () => {
    const permits = (command: string, entry: string) => refused(parse(command), [entry]) === null;
    expect(permits("git stash pop", "git")).toBe(true);
    expect(permits("curl http://localhost:8080/x -d a", "curl http://localhost:8080/x")).toBe(true);
    for (const [command, entry] of [["curl http://example.com", "curl http://localhost:8080/x"], ["git stash; curl x", "git stash"], ["git stash", "git stas"], ["gh pr merge 4", "gh pr create"], ["npm publish", "npm install -g"], ["curl x", ""], ["curl x", " "]]) expect(permits(command, entry)).toBe(false);
  });

  it("leaves everything else alone", () => expect(wrong(free, (c) => refused(parse(c), []) === null)).toEqual([]));
});

it("knows what changes the config of git, which a worktree shares with the clone", () => {
  const changes = ["git config user.name x", "git config set user.name x", "git config --unset user.name", "git config unset user.name", "git config --add a.b c", "git config -e", "git config edit", "git config --worktree core.hooksPath x", "git config --rename-section a b", "ls && git -C . config user.email x", "git config -f .git/config a.b c"];
  const reads = ["git config user.name", "git config --get user.name", "git config get user.name", "git config -l", "git config list --local", "git config --get-regexp user", "git config -f x a.b", "git status", "echo git config a b"];
  expect(wrong(changes, (c) => configChange(parse(c), [])?.entry === "git config")).toEqual([]);
  expect(wrong(reads, (c) => configChange(parse(c), []) === null)).toEqual([]);
  expect(wrong(changes, (c) => configChange(parse(c), ["git config"]) === null && configChange(parse(c), ["git"]) === null && configChange(parse(c), ["git stash"]) !== null)).toEqual([]);
});
