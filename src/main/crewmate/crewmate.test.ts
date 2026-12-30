import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { releasedBfc } from "../../../scripts/bfc.mjs";
import { tempDir } from "../../../test/fake";
import { git, newProject, plainEnvironment, planMD, realBfc, runBfc, withoutClaude } from "../../../test/repository";
import type { Ended, Start } from "../agent/session";
import { PlanReader } from "../plans/reader";
import { PlanWriter } from "../plans/writer";
import { Tasks } from "../tasks/task";
import { Crew } from "./crewmate";

// A Crewmate on real plans. A function takes the place of the model: it uses
// the tools of the session, and asks as Claude Code does before it runs a
// command or writes a file.
const path = releasedBfc();
beforeAll(() => {
  plainEnvironment(tempDir());
  process.env.BFC_WORKTREES = tempDir();
});

interface Hands {
  start: Start;
  /** What the session returns; a test adds its cost. */
  ended: Ended;
  use: (tool: string, input?: object) => Promise<string>;
  /** Why the app refuses it, "" when it does not. */
  may: (tool: string, input: object) => Promise<string>;
  /** Waits for words that are said while the session runs, and reads them. */
  hear: () => Promise<string>;
  /** Writes a file in the worktree and commits it. */
  commit: (file: string, text?: string) => Promise<string>;
}
type Model = (hands: Hands) => Promise<unknown>;

const plan = planMD.replace("- T-1: Add the client.\n", "- T-1: Add the client.\n- T-2: Add the page.\n");
const note = "Added the client.\n\n## Changed\nclient.go\n\n## Acceptance criteria\nAC-1\n\n## Left\nnone";

async function clone() {
  const { ana: dir, short } = await newProject(path, tempDir(), plan);
  const cli = (...args: string[]) => runBfc(path, dir, args);
  const config = join(dir, ".beforecode", "config.yaml");
  writeFileSync(config, readFileSync(config, "utf8").replace(/required_approvals: \d+/, "required_approvals: 0"));
  withoutClaude(dir);
  await cli("approve", short);
  await cli("push");
  const starts: Start[] = [];
  const models: Model[] = [];
  const run = async (start: Start): Promise<Ended> => {
    starts.push(start);
    const use = async (name: string, input: object = {}) => {
      const { content, isError } = (await start.tools.find((one) => one.name === name)!.handler(input as never, {})) as { content: { text: string }[]; isError?: boolean };
      return (isError ? "ERROR " : "") + content[0].text;
    };
    const commit = async (file: string, text = `${file}\n`) => {
      writeFileSync(join(start.dir, file), text);
      await git(start.dir, "add", ".");
      return git(start.dir, "commit", "-q", "-m", `Add ${file}`);
    };
    const ended: Ended = { reply: "", error: "", stopped: false, session: start.session || `s-${starts.length}`, steps: [], usage: null };
    const model = models.shift()!;
    if (model !== dead) start.onStep?.({ kind: "text", text: `Turn ${starts.length}` });
    let open = true;
    const said: { id: string; text: string }[] = [];
    let heard = () => {};
    start.onOpen?.((words) => {
      if (open && !start.signal.aborted) said.push(words);
      heard();
      return open && !start.signal.aborted;
    });
    /** hear waits for words, as a command that runs while somebody says them. */
    const hear = async () => {
      while (!said.length) await new Promise<void>((resolve) => (heard = resolve));
      const { id, text } = said.shift()!;
      start.onRead?.(id);
      return text;
    };
    try {
      await model({ start, ended, use, commit, hear, may: (tool, input) => start.judge!(tool, input as Record<string, unknown>, start.dir) });
      ended.reply = "Done.";
    } catch (e) {
      ended.error = (e as Error).message;
      if (/no conversation/i.test(ended.error)) ended.session = "";
    }
    open = false;
    ended.stopped = start.signal.aborted;
    return ended;
  };
  const reader = new PlanReader();
  const writer = new PlanWriter(reader);
  const crew = () => new Crew({ bfc: realBfc(), reader, writer, tasks: new Tasks(reader, writer), run });
  const work = async (task: string, next: Model[], { words = "", signal = new AbortController().signal, crewmate = crew() } = {}) => {
    models.push(...next);
    if (words) await crewmate.say(dir, short, task, words, "developer");
    return crewmate.work(dir, short, task, signal);
  };
  const shown = async () => JSON.parse(await cli("show", short, "--json", "--no-prs")) as { tasks: { state: string; agent?: string }[]; handoffs: { note: string; agent: string; evidence?: { checks?: object[] } }[]; messages: { id: string; body: string; ref: string; agent: string }[] };
  const states = async () => (await shown()).tasks.map((t) => t.state);
  return { dir, short, cli, starts, models, crew, writer, work, shown, states };
}

/** dead is a session that fails before it does anything. */
const dead: Model = async () => Promise.reject(new Error("API down"));

const does = (file: string, text?: string): Model => async ({ commit, use }) => {
  await commit(file, text);
  await use("run_check", { command: `cat ${file}` });
  expect(await use("report_done", { note })).toBe("Reported. End your turn now.");
};

describe.concurrent("a Crewmate", () => {
  it("does a Task, and its work is merged with what it checked", async ({ expect }) => {
    const { dir, short, work, starts, shown, cli } = await clone();
    const outcome = await work("T-1", [async ({ start, use, commit }) => {
      expect(await use("report_done", { note })).toContain("ERROR nothing was reported: no commit on");
      writeFileSync(join(start.dir, "client.go"), "wrong\n");
      expect(await use("run_check", { command: "grep right client.go", rejects: true })).toMatch(/^passed \(rejects\)/);
      expect(await use("report_done", { note })).toContain("uncommitted changes");
      await commit("client.go", "right\n");
      expect(await use("run_check", { command: "grep right client.go" })).toBe("passed\n\nright");
      expect(await use("run_check", { command: "git push" })).toMatch(/^ERROR .*sends or loads over the network/);
      await use("note_departure", { ref: "plan.md#AC-1", text: "It pays by card only." });
      await use("report_done", { note, unchecked: ["It is fast"] });
    }]);
    expect(outcome).toEqual({ to: "merged" });
    const [start] = starts;
    expect(start).toMatchObject({ mark: `${short}/T-1`, session: "", effort: "medium" });
    expect(start.prompt).toContain("## Your Task: T-1");
    expect(start.prompt).toContain("A card payment succeeds.");
    const { tasks, handoffs, messages } = await shown();
    expect(tasks.map((t) => [t.state, t.agent])).toEqual([["completed", "claude-code"], ["open", undefined]]);
    expect(handoffs[0]).toMatchObject({ note, agent: "claude-code", evidence: { checks: [{ command: "grep right client.go", result: "passed", rejects: true }, { command: "grep right client.go", result: "passed", rejects: false, output: "right" }, { command: "It is fast", result: "unchecked" }] } });
    expect(messages).toMatchObject([{ body: "It pays by card only.", ref: "plan.md#AC-1", agent: "claude-code" }]);
    expect(await git(dir, "show", `${short}-payments:client.go`)).toBe("right");
    const crew = join(dir, ".git", "beforecode", "crew", short);
    expect(existsSync(join(crew, "T-1.json"))).toBe(false);
    expect(readFileSync(join(crew, "T-1.log"), "utf8")).toContain("Turn 1");
    expect(JSON.parse(readFileSync(join(dir, ".git", "beforecode", "usage.jsonl"), "utf8"))).toMatchObject({ role: "task", plan: short, task: "T-1" });
    expect(await cli("doctor").catch((e: { stdout: string }) => e.stdout)).not.toMatch(/FAIL|skipped events +[1-9]|broken/);
  }, 240_000);

  it("runs and writes only what the gate allows", async ({ expect }) => {
    const { dir, work } = await clone();
    const outcome = await work("T-1", [async ({ start, may, use }) => {
      expect(await may("Bash", { command: "go test ./... 2>&1 | tail -n 5" })).toBe("");
      expect(await may("Bash", { command: "git push --force" })).toMatch(/^no force push.*call report_stuck and name this command/);
      expect(await may("Bash", { command: "bfc handoff x T-1 --done" })).toMatch(/^no bfc: /);
      expect(await may("Bash", { command: `cat ${join(dir, "main.go").replaceAll("\\", "/")}` })).toContain("outside the worktree");
      expect(await may("Bash", { command: "git config user.email me@example.com && git add ." })).toContain("changes what the clone shares with the developer");
      expect(await may("Bash", { command: "git config user.email" })).toBe("");
      mkdirSync(join(start.dir, "sub"));
      for (const file of ["new.go", join(start.dir, "sub", "new.go"), "sub/../.gitignore", ".github/x.yml"]) expect([file, await may("Write", { file_path: file })]).toEqual([file, ""]);
      for (const file of [join(dir, "main.go"), "../T-2/x.go", ""]) expect(await may("Edit", { file_path: file })).toContain("is outside the worktree");
      expect(await may("Edit", { file_path: ".git" })).toContain("belongs to git");
      await use("report_stuck", { text: "x" });
    }]);
    // An expectation above that fails would be in the report.
    expect(outcome).toEqual({ to: "waits", report: { kind: "stuck", text: "x" } });
  }, 240_000);

  it("waits with all it has when it is stuck, and goes on when somebody says something", async ({ expect }) => {
    const { dir, short, work, starts, states, crew, shown, writer } = await clone();
    expect(await work("T-1", [async ({ start, use }) => {
      writeFileSync(join(start.dir, "half.go"), "half\n");
      await use("report_stuck", { text: "The test server does not start." });
    }])).toEqual({ to: "waits", report: { kind: "stuck", text: "The test server does not start." } });
    expect(await states()).toEqual(["claimed", "open"]);

    const outcome = await work("T-1", [async ({ start, use, commit }) => {
      expect(readFileSync(join(start.dir, "half.go"), "utf8")).toBe("half\n");
      await commit("half.go", "whole\n");
      await use("report_decision", { question: "Which port?", options: ["80"] });
      await use("report_decision", { question: "Which port?", options: ["80", "81"], recommended: "81" });
    }], { words: "Use make serve." });
    expect(starts[1].session).toBe("s-1");
    expect(starts[1].prompt).toContain("Use make serve.");
    expect(starts[1].prompt).not.toContain("## Your Task");
    expect(outcome).toMatchObject({ to: "waits", report: { kind: "decision", options: ["80", "81"] } });

    // Nobody can help: the author decides, and a new session knows it all.
    await crew().giveBack(dir, short, "T-1");
    const { messages, handoffs } = await shown();
    expect(await states()).toEqual(["paused", "open"]);
    expect(handoffs[0].note).toBe(`It needs a decision of the plan author: Which port?\n\n## Questions\n${messages[0].id}`);
    // bfc would start its own runner for this answer.
    writer.works = () => true;
    await writer.reply(dir, messages[0].id, [], "Port 81.");
    expect(await work("T-1", [does("port.go")])).toEqual({ to: "merged" });
    expect(starts[2].session).toBe("");
    expect(starts[2].prompt).toMatch(/## Questions of these Handoffs[^]*Which port\?[^]*Answer of Ana: Port 81\./);
    await expect(crew().giveBack(dir, short, "T-1")).rejects.toThrow("no Crewmate waits");
  }, 240_000);

  it("is asked once for what is missing, then it is stuck", async ({ expect }) => {
    const { work, starts } = await clone();
    const nothing: Model = async () => "I think I am done.";
    expect(await work("T-1", [nothing, does("a.go")])).toEqual({ to: "merged" });
    expect(starts[1].prompt).toContain("the turn ended without a report");
    expect(starts[1].session).toBe("s-1");
    expect(await work("T-2", [nothing, nothing])).toEqual({ to: "waits", report: { kind: "stuck", text: "Nothing was merged: the turn ended without a report." } });
    expect(await work("T-2", [async () => Promise.reject(new Error("You've hit your limit"))])).toEqual({ to: "waits", report: { kind: "stuck", text: "The session ended with an error: You've hit your limit" } });
  }, 240_000);

  it("resolves a conflict itself, and has to check again", async ({ expect }) => {
    const { dir, short, work, starts } = await clone();
    // Somebody else's work reaches the branch of the plan meanwhile.
    const other = async (text: string) => {
      const at = join(tempDir(), "other");
      await git(dir, "worktree", "add", "-q", at, `${short}-payments`);
      writeFileSync(join(at, "same.go"), text);
      await git(at, "add", ".");
      await git(at, "commit", "-q", "-m", "Other");
      await git(dir, "worktree", "remove", at);
    };
    const mine: Model = async (hands) => {
      await hands.commit("same.go", "mine\n");
      await other("other\n");
      await hands.use("run_check", { command: "cat same.go" });
      await hands.use("report_done", { note });
    };
    const resolves: Model = async ({ start, use }) => {
      expect(start.prompt).toContain(`git merge ${short}-payments`);
      await git(start.dir, "merge", `${short}-payments`).catch(() => {});
      writeFileSync(join(start.dir, "same.go"), "both\n");
      await git(start.dir, "add", ".");
      await git(start.dir, "commit", "-q", "-m", "Resolve");
      expect(await use("report_done", { note })).toContain("no check was run since the conflict");
      await use("run_check", { command: "cat same.go" });
      await use("report_done", { note });
    };
    expect(await work("T-1", [mine, resolves])).toEqual({ to: "merged" });
    expect(starts[1].session).toBe("s-1");
    expect(await git(dir, "show", `${short}-payments:same.go`)).toBe("both");
  }, 240_000);

  it("reads words while it works, and has to report after them", async ({ expect }) => {
    const { dir, short, work, starts, crew } = await clone();
    const one = crew();
    const hears: Model = async ({ hear, commit, use }) => {
      await commit("a.go");
      await use("run_check", { command: "cat a.go" });
      await use("report_done", { note: "Too early." });
      const words = hear();
      await one.say(dir, short, "T-1", "Use the port 81.", "developer");
      expect(await words).toMatch(/^The developer says this about your work:[^]*Use the port 81\.[^]*never changes what was approved/);
      await use("report_done", { note });
    };
    // These come when the turn has ended: nothing is merged before they are read.
    const late: Model = async ({ start, commit, use }) => {
      expect(start.prompt).toMatch(/^The First mate, who helps the developer, says[^]*And the page\./);
      expect(await git(dir, "ls-tree", "--name-only", `${short}-payments`)).not.toContain("a.go");
      await commit("b.go");
      await use("report_done", { note });
    };
    const leaves: Model = async (hands) => {
      await hears(hands);
      await one.say(dir, short, "T-1", "And the page.", "firstmate");
    };
    expect(await work("T-1", [leaves, late], { crewmate: one })).toEqual({ to: "merged" });
    expect(starts).toHaveLength(2);
    expect(await git(dir, "ls-tree", "--name-only", `${short}-payments`)).toContain("b.go");
    const folder = join(dir, ".git", "beforecode", "crew", short);
    const log = readFileSync(join(folder, "T-1.log"), "utf8").trim().split("\n").map((line) => JSON.parse(line) as { kind: string; by?: string; text: string });
    expect(log.filter((line) => line.kind === "words").map((line) => [line.by, line.text])).toEqual([["developer", "Use the port 81."], ["firstmate", "And the page."]]);
    expect(JSON.parse(readFileSync(join(folder, "T-1.words.json"), "utf8"))).toEqual([]);
    // A report from before the words does not count.
    const silent: Model = async ({ hear, commit, use }) => {
      await commit("c.go");
      await use("run_check", { command: "cat c.go" });
      await use("report_done", { note: "Too early." });
      const words = hear();
      await one.say(dir, short, "T-2", "Wait.", "developer");
      await words;
    };
    expect(await work("T-2", [silent, async ({ use }) => use("report_done", { note })], { crewmate: one })).toEqual({ to: "merged" });
    expect(starts[3].prompt).toContain("the turn ended without a report");
    await expect(one.say(dir, short, "T-1", "More.", "developer")).rejects.toThrow("so it takes no words; a different wish is an edit of the plan");
  }, 240_000);

  it("keeps words that a failed session did not read, and does not start for them again", async ({ expect }) => {
    const { dir, short, work, starts, crew } = await clone();
    expect(await work("T-1", [dead])).toMatchObject({ to: "waits" });
    expect(await crew().state(dir, short, "T-1")).toBe("waits");
    await crew().say(dir, short, "T-1", "Try again.", "firstmate");
    expect(await crew().state(dir, short, "T-1")).toBe("yes");
    expect(await work("T-1", [dead])).toMatchObject({ to: "waits" });
    expect(await crew().state(dir, short, "T-1")).toBe("helped");
    await expect(crew().say(dir, short, "T-1", "And again.", "firstmate")).rejects.toThrow("was helped once already");
    await crew().say(dir, short, "T-1", "It is up.", "developer");
    expect(await work("T-1", [does("a.go")])).toEqual({ to: "merged" });
    expect(starts.at(-1)!.prompt).toMatch(/Try again\.[^]*It is up\./);
  }, 240_000);

  it("costs no more than the developer allows, over all its sessions", async ({ expect }) => {
    const { dir, short, work, starts, crew, cli } = await clone();
    await cli("config", "set", "crewmate.max_cost", "2");
    const costs = (usd: number, model: Model): Model => async (hands) => {
      hands.ended.usage = { duration_ms: 1, models: [{ model: "m", input: 0, cache_read: 0, cache_write: 0, output: 0, cost_usd: usd }] };
      return model(hands);
    };
    const over: Model = async ({ ended }) => {
      ended.refused = { by: "cost" };
      throw new Error("Reached maximum budget");
    };
    expect(await work("T-1", [costs(0.5, async ({ use }) => use("report_stuck", { text: "x" }))])).toMatchObject({ to: "waits" });
    expect(starts[0].maxCost).toBe(2);
    expect(starts[0].prompt).toContain("This session has a cost limit.");
    expect(await work("T-1", [costs(1.6, over)], { words: "Go on." })).toEqual({ to: "stopped" });
    expect(starts[1].maxCost).toBe(1.5);
    expect(await crew().state(dir, short, "T-1")).toBe("cost");
    expect(await crew().why(dir, short, "T-1")).toBe("it reached its cost limit ($2.10 of $2.00), and only the developer allows more");
    await expect(crew().say(dir, short, "T-1", "Go on!", "developer")).rejects.toThrow("only the developer allows more. It takes no words before");
    expect(await work("T-1", [])).toEqual({ to: "stopped" }); // no session starts
    // It counts from what was spent.
    await crew().allow(dir, short, "T-1", 1);
    expect(await crew().state(dir, short, "T-1")).toBe("yes");
    // One that reported done is merged, also at the limit.
    expect(await work("T-1", [costs(1, async (hands) => {
      await does("a.go")(hands);
      return over(hands);
    })])).toEqual({ to: "merged" });
    expect(starts[2]).toMatchObject({ maxCost: 1, session: "s-1" });

    writeFileSync(join(dir, ".git", "beforecode", "config.yaml"), "roles: [");
    await expect(work("T-2", [])).rejects.toThrow("config.yaml");
    expect(starts).toHaveLength(3);
  }, 240_000);

  it("goes on after it was stopped, also when its session is gone", async ({ expect }) => {
    const { work, starts, states, dir, short } = await clone();
    const stop = new AbortController();
    expect(await work("T-1", [async ({ commit }) => {
      await commit("a.go");
      stop.abort();
    }], { signal: stop.signal })).toEqual({ to: "stopped" });
    expect(await states()).toEqual(["claimed", "open"]);
    const gone: Model = async () => Promise.reject(new Error("No conversation found with session ID: s-1"));
    expect(await work("T-1", [gone, does("b.go")])).toEqual({ to: "merged" });
    expect(starts.map((s) => s.session)).toEqual(["", "s-1", ""]);
    expect(starts[1].prompt).toContain("interrupted before T-1");
    expect(starts[2].prompt).toContain("## Your Task: T-1");
    expect(await git(dir, "ls-tree", "--name-only", `${short}-payments`)).toContain("a.go\nb.go");
    rmSync(join(dir, ".git", "beforecode", "crew"), { recursive: true });
    await expect(work("T-1", [])).rejects.toThrow("T-1 of " + short + " is completed");
  }, 240_000);
});
