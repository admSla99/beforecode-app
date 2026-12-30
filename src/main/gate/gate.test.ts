import { execFile } from "node:child_process";
import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { releasedBfc } from "../../../scripts/bfc.mjs";
import { denied, free, hiding, leaving, pathsOutside, staying, rootCommands, table, texts, wrappers } from "../../../test/commands";
import { tempDir } from "../../../test/fake";
import { random } from "../../../test/plansRef";
import { inOurWords } from "../../../test/recorded";
import { git, plainEnvironment, runBfc, slow } from "../../../test/repository";
import { judge, type Session, type Verdict } from "./gate";

// The gate in a real worktree, beside bfc hook shell of the released bfc.
const bfc = releasedBfc();
const started = vi.hoisted(() => ({ git: 0 }));
vi.mock("../plans/git", async (original) => {
  const real = await original<typeof import("../plans/git")>();
  return { ...real, git: (...args: Parameters<typeof real.git>) => (started.git++, real.git(...args)) };
});

let root: string;
let clone: string;
let session: Session;

/** repository is a clone with a worktree for T-1, whose default branch has this config after the first lines. */
async function repository(gate = ""): Promise<{ clone: string; session: Session }> {
  const parent = tempDir();
  const dir = join(parent, "clone");
  mkdirSync(dir);
  await git(dir, "init", "-q", "-b", "main");
  await git(dir, "config", "user.name", "Ana");
  await git(dir, "config", "user.email", "ana@example.com");
  await runBfc(bfc, dir, ["init", "--local"]);
  const config = join(dir, ".beforecode", "config.yaml");
  writeFileSync(config, readFileSync(config, "utf8").replace(/^gate:[^]*?(?=^\S|$(?![^]))/m, "") + gate);
  writeFileSync(join(dir, "main.go"), "package main\n");
  await git(dir, "add", ".");
  await git(dir, "commit", "-q", "-m", "Start");
  const wt = join(parent, "worktrees", "bfc-1abc", "T-1");
  await git(dir, "worktree", "add", "-q", "-b", "bfc-1abc-t-1", wt);
  return { clone: dir, session: { mark: "bfc-1abc/T-1", root: wt, folder: join(dir, ".git", "beforecode") } };
}

beforeAll(async () => {
  plainEnvironment(tempDir());
  ({ clone, session } = await repository());
  root = session.root;
});

const decide = (command: string, at = session) => judge(at, command, at.root);

/** released is the verdict of bfc hook shell. */
function released(command: string, { mark, root } = session): Promise<Pick<Verdict, "allow" | "reason">> {
  return new Promise((resolve, reject) => {
    const child = execFile(bfc, ["hook", "shell"], { cwd: root, env: { ...process.env, BFC_RUN: mark } }, (error, stdout) => {
      if (error) return reject(error);
      const said = (JSON.parse(stdout) as { hookSpecificOutput: { permissionDecision: string; permissionDecisionReason: string } }).hookSpecificOutput;
      resolve({ allow: said.permissionDecision === "allow", reason: inOurWords(said.permissionDecisionReason) });
    });
    child.stdin!.end(JSON.stringify({ tool_name: "Bash", tool_input: { command }, cwd: root }));
  });
}

/** spelled is a reason without the place that a path leads to, which bfc writes in its own way for odd ones, such as C:. */
const spelled = (reason: string) => reason.replace(/ resolves to [^]*?, outside the worktree /, " leads outside ");

/** differences are the commands on which the app and bfc do not say the same. */
async function differences(all: string[], at = session): Promise<object[]> {
  const rest = [...all];
  const found: object[] = [];
  await Promise.all(Array.from({ length: slow ? 3 : 8 }, async () => {
    for (let command; (command = rest.pop()) !== undefined; ) {
      const [ours, theirs] = [await decide(command, at), await released(command, at)];
      const said = ours.allow ? `bfc hook shell: ${ours.reason}` : `bfc hook shell denied this command (${ours.step}): ${ours.reason}.`;
      const same = spelled(theirs.reason).startsWith(spelled(said));
      if (!same || ours.allow !== theirs.allow) found.push({ command, ours, theirs });
    }
  }));
  return found;
}

const some = <T>(all: T[], every: number) => all.filter((_, i) => i % (slow ? every * 5 : every) === 0);
const allDenied = Object.values(denied).flat();
const allRefused = Object.values(table).flatMap((entries) => Object.values(entries).flat());

describe("AC-4: the gate decides like the released bfc", () => {
  it("on the commands of its tests", async () => {
    expect(await differences(some([...allDenied, ...allRefused, ...free.filter((c) => c), ...rootCommands, ...texts, ...pathsOutside.map((p) => `cat "${p.replaceAll("\\", "\\\\")}"`)], 1))).toEqual([]);
  }, 240_000);

  it("in the lines that run them or hide them", async () => {
    const lines = [...wrappers, ...hiding].flatMap((form, i) => [allDenied, allRefused, free.filter((c) => c)].map((list) => form.replaceAll("@", () => list[(i * 7) % list.length])));
    // The heredoc of bfc is a text for bfc; the app has no such exception.
    expect(await differences(some(lines, 1))).toEqual([]);
  }, 240_000);

  it("on lines made at random from pieces of commands", async () => {
    const seed = Number(process.env.PLANS_SEED || 1);
    const r = random(seed);
      const pieces = [
      ...["git", "push", "origin", "main", "--force", "curl", "x", "cat", "sh", "-c", "rtk", "run", "proxy", "env", "A=b", "gh", "pr", "view", "stash", "list", "branch", "-D", "for", "do", "then", "refs/beforecode/plans", "HEAD:main"],
      ...["/etc", "/api/x", "../x", "~", "/*", "*/", "/", "//", "a.go", "--output=../x", "/$X", "/{a,b}", "/[a-z]*", "C:/x", "\\d"],
      ...["'", '"', "\\", "$", "`", "$(", "(", ")", "{", "}", "#", ";", "&&", "|", "&", ">", ">>", ">&2", "2>&1", "<", "<<EOF", "EOF", "\n", "\r", "$'"],
    ];
    const lines = Array.from({ length: slow ? 40 : 250 }, () => Array.from({ length: 3 + Math.floor(r.next() * 12) }, () => r.pick(pieces) + (r.next() < 0.75 ? " " : "")).join("")).filter((line) => line.trim());
    expect(await differences(lines), `PLANS_SEED=${seed}`).toEqual([]);
  }, 240_000);
});

describe("AC-1: a path outside the worktree", () => {
  const reason = (path: string) => decide(path).then((v) => (v.allow ? "allowed" : v.reason.split(":")[0]));

  it("is refused in every form", async () => {
    for (const path of [...pathsOutside, clone, join(clone, "no-such-dir", "new")]) {
      const word = `"${path.replaceAll("\\", "\\\\")}"`;
      for (const command of [`cat ${word}`, `git diff --no-index --output=${word}`, `echo x > ${word}`, `bash -c 'cat ${word}'`, `bash <<'EOF'\ncat ${word}\nEOF`]) expect([command, await reason(command)]).toEqual([command, "no path outside the worktree"]);
    }
    for (const command of rootCommands) expect([command, await reason(command)]).toEqual([command, "no path outside the worktree"]);
  });

  it("is not what only looks like one, nor a path inside", async () => {
    for (const command of [...texts, `cat "${join(root, "main.go").replaceAll("\\", "/")}"`]) {
      for (const form of ["@", "git status && @", "bfc evidence run -- @"]) expect([command, await reason(form.replace("@", () => command))]).toEqual([command, "allowed"]);
    }
  });

  it("is found behind a link, also one to what is not there yet", async () => {
    symlinkSync(clone, join(root, "escape"), "junction");
    symlinkSync(join(clone, "later"), join(root, "dangling"), "junction");
    symlinkSync(join(root, "sub"), join(root, "stays"), "junction");
    for (const command of ["cat ./sub/../escape/new", "cat ./x/../dangling/new", `cat "${join(root, "escape", "main.go").replaceAll("\\", "/")}"`]) expect([command, await reason(command)]).toEqual([command, "no path outside the worktree"]);
    expect(await reason("cat ./x/../stays/new")).toBe("allowed");
  });
});

describe("AC-2: gate.allow", () => {
  it("comes from the default branch, not from the worktree, and lifts no fixed denial", async () => {
    const { session } = await repository("gate:\n  allow: [git push, curl]\n");
    const config = join(session.root, ".beforecode", "config.yaml");
    writeFileSync(config, readFileSync(config, "utf8").replace("[git push, curl]", "[ssh, git stash]"));
    await git(session.root, "commit", "-qam", "Widen");
    const all = { "curl http://localhost:8080": "gate.allow permits it", "git push origin x && curl x": "gate.allow permits it", "ssh host": "`ssh host` sends or loads over the network", "curl x; git stash": "`git stash` changes what the clone shares", "git push -f origin x": "no force push", "git push origin main": "no push to the default branch", "git push origin x:refs/beforecode/y": "no write to refs/beforecode/" };
    for (const [command, want] of Object.entries(all)) expect((await decide(command, session)).reason).toContain(want);
    expect(await differences(Object.keys(all), session)).toEqual([]);
  }, 60_000);

  it("that cannot be read permits nothing", async () => {
    const { session } = await repository("gate:\n  allow: curl\n");
    expect(await decide("curl x", session)).toMatchObject({ allow: false, step: "error", reason: expect.stringContaining("the default branch's") });
    expect(await decide("ls", session)).toMatchObject({ allow: true });
  }, 60_000);

  it("may be widened for the work of one session", async () => {
    const at = { ...session, permitted: ["gh pr create"] };
    expect(await decide("gh pr create --fill", at)).toMatchObject({ allow: true });
    expect(await decide("gh pr merge 4", at)).toMatchObject({ allow: false, step: "table" });
  });
});

describe("issue #31 AC-2: the worktree of a question", () => {
  it("lets nothing leave it, whatever gate.allow says, and decides like the released bfc", async () => {
    const { clone, session } = await repository("gate:\n  allow: [git, gh, bfc, npm, curl]\n");
    const root = join(clone, "..", "worktrees", "crew", "crew-ab12");
    await git(clone, "worktree", "add", "-q", "--detach", root);
    const at = { ...session, root, mark: "crew/crew-ab12", question: true };
    for (const command of leaving) expect([command, await decide(command, at)]).toMatchObject([command, { allow: false, step: "fixed", reason: expect.stringContaining("nothing leaves a question") }]);
    for (const command of [...staying, "curl http://localhost"]) expect([command, (await decide(command, at)).allow]).toEqual([command, true]);
    expect(await decide("git push -f", at)).toMatchObject({ reason: expect.stringContaining("no force push") });
    expect(await decide("bfc show x", { ...at, ours: true })).toMatchObject({ allow: false });
    expect(await differences(some([...leaving, ...staying, ...allRefused], 1), at)).toEqual([]);
  }, 240_000);
});

it("AC-5: runs the commands of a real run", async () => {
  const lines = readFileSync(join(import.meta.dirname, "../../../test/manual-run-commands.jsonl"), "utf8").trim().split("\n");
  expect(lines).toHaveLength(43);
  for (const line of lines) expect([line, (await decide((JSON.parse(line) as string).replaceAll("<worktree>", root.replaceAll("\\", "/")))).reason]).toEqual([line, "no rule refuses it"]);
});

it("AC-6: logs each verdict, and refuses what it cannot judge", async () => {
  const at = { ...session, mark: "bfc-2abc/T-1" };
  await decide("git status", at);
  await decide("git push --force", at);
  await decide("./deploy.sh\nssh host", at);
  // A folder that cannot be written changes no verdict.
  expect(await decide("git status", { ...at, folder: join(root, "main.go") })).toMatchObject({ allow: true });
  expect(await judge(at, undefined as unknown as string, root)).toMatchObject({ allow: false, step: "error" });
  const lines = readFileSync(join(at.folder, "run", "bfc-2abc", "gate.log"), "utf8").trim().split("\n").map((line) => JSON.parse(line) as Record<string, string>);
  expect(lines.slice(0, 3).map(({ time, reason, ...rest }) => ({ ...rest, time: /^\d{4}-\d\d-\d\dT[\d:]+Z$/.test(time), reason: reason.split(":")[0].slice(0, 30) }))).toEqual([
    { time: true, session: "bfc-2abc/T-1", command: "git status", step: "allow", verdict: "allow", reason: "no rule refuses it" },
    { time: true, session: "bfc-2abc/T-1", command: "git push --force", step: "fixed", verdict: "deny", reason: "no force push" },
    { time: true, session: "bfc-2abc/T-1", command: "./deploy.sh\nssh host", step: "table", verdict: "deny", reason: "`ssh host` sends or loads over" },
  ]);
});

it("AC-7: starts nothing for a command that no rule touches", async () => {
  started.git = 0;
  for (const command of free) await decide(command);
  expect(started.git).toBe(0);
  await decide("git push origin x");
  expect(started.git).toBeGreaterThan(0);
});
