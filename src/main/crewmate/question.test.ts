import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, it } from "vitest";
import { releasedBfc } from "../../../scripts/bfc.mjs";
import { tempDir } from "../../../test/fake";
import { git, newProject, plainEnvironment, realBfc, runBfc } from "../../../test/repository";
import type { Ended, Start } from "../agent/session";
import { PlanReader } from "../plans/reader";
import { Questions } from "./question";

// A Crewmate for a question in a real clone. A function takes the place of the model.
const path = releasedBfc();
beforeAll(() => {
  plainEnvironment(tempDir());
  process.env.BFC_WORKTREES = tempDir();
});

interface Hands {
  start: Start;
  ended: Ended;
  use: (tool: string, input?: object) => Promise<string>;
  may: (command: string) => Promise<string>;
}
type Model = (hands: Hands) => Promise<unknown>;

const answers = (answer: string): Model => ({ use }) => use("report_answer", { answer, sure: "high", evidence: "`ls` shows it", not_checked: "none" });
const never = new AbortController().signal;

async function clone() {
  const { ana: dir, short } = await newProject(path, tempDir());
  const starts: Start[] = [];
  const models: Model[] = [];
  const run = async (start: Start): Promise<Ended> => {
    starts.push(start);
    const use = async (name: string, input: object = {}) => {
      const { content, isError } = (await start.tools.find((one) => one.name === name)!.handler(input as never, {})) as { content: { text: string }[]; isError?: boolean };
      if (isError) throw new Error(content[0].text);
      return content[0].text;
    };
    const ended: Ended = { reply: "Done.", error: "", stopped: false, session: start.session || `s-${starts.length}`, steps: [], usage: null };
    start.onStep?.({ kind: "text", text: "Hm." });
    await models.shift()!({ start, ended, use, may: (command) => start.judge!("Bash", { command }, start.dir) }).catch((e: Error) => (ended.error = e.message));
    ended.stopped = start.signal.aborted;
    return ended;
  };
  const questions = new Questions({ bfc: realBfc(), reader: new PlanReader(), run });
  const work = (id: string, next: Model[], signal = never) => {
    models.push(...next);
    return questions.work(dir, id, signal);
  };
  return { dir, short, starts, questions, work, cli: (...args: string[]) => runBfc(path, dir, args) };
}
const asked = { goal: "Why does CI fail?", words: "Please look at why CI fails." };

describe.concurrent("a Crewmate for a question", () => {
  it("answers from a worktree that nothing leaves, and is asked further", async ({ expect }) => {
    const { dir, starts, questions, work, cli } = await clone();
    const before = await Promise.all([git(dir, "for-each-ref", "refs/heads"), git(dir, "status", "--porcelain=v2", "--branch")]);
    const id = await questions.ask(dir, asked);
    expect(id).toMatch(/^crew-[2-9a-z]{4}$/);
    expect(await questions.state(dir, id)).toBe("yes");
    expect(await work(id, [async ({ start, may, use }) => {
      expect(await git(start.dir, "rev-parse", "HEAD")).toBe(await git(dir, "rev-parse", "origin/main"));
      expect(await git(start.dir, "branch", "--show-current")).toBe("");
      expect(await may("npm test")).toBe("");
      expect(await may("git commit -m x")).toContain("nothing leaves a question");
      expect(await start.judge!("Write", { file_path: "try.test.ts" }, start.dir)).toBe("");
      expect(await start.judge!("Write", { file_path: join(dir, "x.ts") }, start.dir)).toContain("is outside the worktree");
      writeFileSync(join(start.dir, "try.test.ts"), "x\n");
      expect(start.tools.map((tool) => tool.name)).toEqual(["report_answer", "report_stuck"]);
      await answers("The lock file is old.")({ start, use } as Hands);
    }])).toEqual({ to: "answered" });
    expect(starts[0]).toMatchObject({ mark: `crew/${id}`, session: "", effort: "medium" });
    expect(starts[0].prompt).toMatch(/Why does CI fail\?[^]*Please look at why CI fails\./);
    expect(await questions.list(dir)).toMatchObject([{ id, ...asked, state: "answered", report: { kind: "answer", sure: "high", text: "The lock file is old.\n\n## Evidence\n`ls` shows it\n\n## Not checked\nnone" } }]);

    // The First mate asks as often as it likes: an answer is no cry for help.
    for (const text of ["Since when?", "Who changed it?"]) {
      await questions.say(dir, id, text, "firstmate");
      expect(await questions.state(dir, id)).toBe("yes");
      expect(await work(id, [answers(text)])).toEqual({ to: "answered" });
      expect(starts.at(-1)).toMatchObject({ session: "s-1", prompt: expect.stringMatching(new RegExp(`^The First mate[^]*${text.replace("?", "\\?")}[^]*needs a plan`)) });
    }
    expect((await questions.findings(dir, id)).map((one) => one.text.split("\n")[0])).toEqual(["The lock file is old.", "Since when?", "Who changed it?"]);
    expect(await Promise.all([git(dir, "for-each-ref", "refs/heads"), git(dir, "status", "--porcelain=v2", "--branch")])).toEqual(before);
    const usage = readFileSync(join(dir, ".git", "beforecode", "usage.jsonl"), "utf8").trim().split("\n").map((line) => JSON.parse(line) as object);
    expect(usage[0]).toMatchObject({ role: "crewmate", crewmate: id });
    expect(await cli("usage")).toContain("crewmate");
  }, 240_000);

  it("begins at the branch of the plan that it is about", async ({ expect }) => {
    const { dir, short, starts, questions, work } = await clone();
    const about = async () => {
      const id = await questions.ask(dir, { ...asked, plan: short });
      let head = "";
      await work(id, [async (hands) => {
        head = await git(hands.start.dir, "log", "-1", "--format=%s");
        await answers("x")(hands);
      }]);
      return head;
    };
    // Without a branch it makes none.
    expect(await about()).toBe("Set up BeforeCode");
    expect(await git(dir, "branch", "--list", `*${short}*`)).toBe("");
    const other = join(tempDir(), "other");
    await git(dir, "worktree", "add", "-q", "-b", `${short}-payments`, other);
    await git(other, "commit", "-q", "--allow-empty", "-m", "Work");
    expect(await about()).toBe("Work");
    expect(starts[1].prompt).toContain("Cards fail.");
    await expect(questions.ask(dir, { goal: "a\nb", words: "x" })).rejects.toThrow("in one line");
    await expect(questions.ask(dir, { goal: "a", words: " " })).rejects.toThrow("are missing");
  }, 240_000);

  it("is asked once for its report, then it is stuck and helped once", async ({ expect }) => {
    const { dir, starts, questions, work, cli } = await clone();
    const id = await questions.ask(dir, asked);
    const nothing: Model = async () => {};
    expect(await work(id, [nothing, nothing])).toEqual({ to: "waits" });
    expect(starts[1].prompt).toContain("ended without a report");
    expect(await questions.state(dir, id)).toBe("waits");
    await questions.say(dir, id, "Read the log.", "firstmate");
    expect(await work(id, [({ use }) => use("report_stuck", { text: "There is no log." })])).toEqual({ to: "waits" });
    await expect(questions.say(dir, id, "Look again.", "firstmate")).rejects.toThrow("was helped once already");
    // The cost limit and a stop are those of every Crewmate.
    await cli("config", "set", "crewmate.max_cost", "1");
    await questions.say(dir, id, "It is in logs/.", "developer");
    expect(await work(id, [async ({ ended }) => {
      ended.usage = { duration_ms: 1, models: [{ model: "m", input: 0, cache_read: 0, cache_write: 0, output: 0, cost_usd: 1 }] };
      ended.refused = { by: "cost" };
      throw new Error("Reached maximum budget");
    }])).toEqual({ to: "stopped" });
    expect((await questions.list(dir))[0]).toMatchObject({ state: "cost", why: "it reached its cost limit ($1.00 of $1.00), and only the developer allows more" });
    await questions.allow(dir, id);
    await questions.stop(dir, id, "developer");
    expect(await questions.state(dir, id)).toBe("stopped");
    expect((await questions.findings(dir, id)).map((one) => one.kind)).toEqual(["stuck", "stuck"]);
  }, 240_000);

  it("closes with its worktree and nothing else, by itself after 7 days", async ({ expect }) => {
    const { dir, starts, questions, work } = await clone();
    const [old, open, stuck] = [await questions.ask(dir, asked), await questions.ask(dir, asked), await questions.ask(dir, asked)];
    await work(old, [async (hands) => {
      mkdirSync(join(hands.start.dir, "node_modules"));
      await answers("Old.")(hands);
    }]);
    await expect(questions.close(dir, open)).rejects.toThrow("works; stop it first");
    await work(open, [answers("New.")]);
    await work(stuck, [({ use }) => use("report_stuck", { text: "x" })]);
    const day = 24 * 3_600_000;
    await questions.closeOld(dir, Date.now() + 6 * day);
    expect(await questions.list(dir)).toHaveLength(3);
    await questions.say(dir, open, "And now?", "developer"); // asked further, so it goes on
    await questions.closeOld(dir, Date.now() + 8 * day);
    expect((await questions.list(dir)).map((one) => one.id).sort()).toEqual([open, stuck].sort());
    expect(starts.map((one) => existsSync(one.dir))).toEqual([false, true, true]);
    expect(await git(dir, "worktree", "list")).not.toContain(old);
    expect((await questions.findings(dir, old))[0].text).toContain("Old.");
    await expect(questions.say(dir, old, "More?", "developer")).rejects.toThrow("is closed and its worktree is gone");
    await expect(questions.close(dir, "crew-../..")).rejects.toThrow("is not the ID of a Crewmate");
  }, 240_000);
});
