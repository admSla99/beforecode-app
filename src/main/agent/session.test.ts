import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Options } from "@anthropic-ai/claude-agent-sdk/core";
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { tempDir } from "../../../test/fake";
import { buildFakeClaude } from "../../../test/repository";
import { findClaude, runSession, unexpected, type Start } from "./session";

// The Agent SDK itself, with the fake Claude Code of the tests in place of the real one.
let claude: string;
beforeAll(async () => {
  claude = await buildFakeClaude(tempDir(), "claude");
}, 120_000);
afterEach(() => vi.unstubAllEnvs());

const tools = ["Read", "Grep", "Glob", "mcp__beforecode__list_plans"];
const lines = (...rest: object[]) =>
  rest.map((line) => JSON.stringify({ session_id: "s-1", uuid: "00000000-0000-4000-8000-000000000001", ...line })).join("\n") + "\n";
const init = (offered = tools) => ({ type: "system", subtype: "init", tools: offered, model: "sonnet", claude_code_version: "2.1.358", cwd: "/", mcp_servers: [], permissionMode: "dontAsk", slash_commands: [], apiKeySource: "none", output_style: "default" });
const says = (...content: object[]) => ({ type: "assistant", parent_tool_use_id: null, message: { role: "assistant", content } });
const usage = { "claude-sonnet-5-6": { inputTokens: 1, cacheReadInputTokens: 2, cacheCreationInputTokens: 3, outputTokens: 4, costUSD: 0.5, webSearchRequests: 0, contextWindow: 1 } };
const result = (over: object = {}) => ({ type: "result", subtype: "success", is_error: false, result: "Two plans wait.", duration_ms: 12, modelUsage: usage, model_usage_since_last_result: usage, permission_denials: [], ...over });

function start(fixture: string, over: Partial<Start> = {}): Start {
  const path = join(tempDir(), "fixture.jsonl");
  writeFileSync(path, fixture);
  vi.stubEnv("FAKECLAUDE_FIXTURE", path);
  return { dir: tempDir(), mark: "firstmate", instructions: "Be brief.", claude, model: "sonnet", effort: "medium", extra: [], tools: [], prompt: "What waits?", session: "", signal: new AbortController().signal, ...over };
}

it("runs a turn and keeps what it said, did and used", async () => {
  const args = join(tempDir(), "args");
  vi.stubEnv("FAKECLAUDE_ARGS", args);
  const ended = await runSession(start(lines(init(), says({ type: "text", text: "Let me look." }, { type: "tool_use", id: "t1", name: "mcp__beforecode__list_plans", input: { all: true } }), result()), { session: "s-0" }));
  expect(ended).toEqual({
    reply: "Two plans wait.",
    error: "",
    stopped: false,
    session: "s-1",
    steps: [{ kind: "text", text: "Let me look." }, { kind: "tool_use", tool: "mcp__beforecode__list_plans", tool_id: "t1", input: { all: true } }],
    usage: { duration_ms: 12, models: [{ model: "claude-sonnet-5-6", input: 1, cache_read: 2, cache_write: 3, output: 4, cost_usd: 0.5 }] },
  });
  const given = readFileSync(args, "utf8").replaceAll("\n", " ").replaceAll("=", " ");
  expect(given).toMatch(/--tools Read,Grep,Glob /);
  expect(given).toContain("--permission-mode dontAsk");
  expect(given).toContain("--strict-mcp-config");
  expect(given).toContain("--resume s-0");
  expect(given).toMatch(/--disallowedTools \S*Bash/);
}, 30_000);

it.each([["Bash"], ["Write"], ["mcp__other__run"], ["SomethingNew"]])("does not begin with the tool %s, whatever the settings say", async (tool) => {
  const ended = await runSession(start(lines(init([...tools, tool]), says({ type: "text", text: "I ran it." }), result()), { extra: tool === "Bash" ? ["Bash"] : [] }));
  expect(ended.error).toContain(`more than it may use: ${tool}`);
  expect([ended.steps, ended.reply]).toEqual([[], ""]);
}, 30_000);

it("allows a tool that the settings add, when it runs no command", () => {
  expect(unexpected([...tools, "WebSearch"], ["WebSearch"])).toEqual([]);
  expect(unexpected([...tools, "WebSearch"], [])).toEqual(["WebSearch"]);
  expect(unexpected([...tools, "Bash"], ["Bash"])).toEqual(["Bash"]);
});

it("takes no settings of a folder that may have the work of a stranger", async () => {
  for (const [foreign, sources] of [[false, "user,project,local"], [true, "user"]] as const) {
    const args = join(tempDir(), "args");
    vi.stubEnv("FAKECLAUDE_ARGS", args);
    await runSession(start(lines(init(), result()), { foreign }));
    expect(readFileSync(args, "utf8").replaceAll("\n", " ").replaceAll("=", " ")).toContain(`--setting-sources ${sources} `);
  }
}, 30_000);

it("says why a turn failed", async () => {
  expect((await runSession(start(lines(init(), result({ is_error: true, result: "You've hit your limit" }))))).error).toBe("You've hit your limit");
  expect((await runSession(start(lines(init())))).error).not.toBe("");
  expect((await runSession(start("", { claude: "no-such-claude" }))).error).toBe('cannot start Claude Code: "no-such-claude" is not installed or not on PATH');
}, 60_000);

it.each([["1", 5_000], ["deaf", 12_000]])("ends within 10 seconds when it is stopped (%s)", async (hang, limit) => {
  vi.stubEnv("FAKECLAUDE_HANG", hang);
  const stop = new AbortController();
  const running = runSession(start(lines(init()), { signal: stop.signal }));
  await new Promise((r) => setTimeout(r, 1500));
  const began = Date.now();
  stop.abort();
  expect(await running).toMatchObject({ stopped: true, reply: "" });
  expect(Date.now() - began).toBeLessThan(Math.min(limit, 10_000));
}, 40_000);

/** once a file is there, or a line is in it. */
const until = (check: () => boolean) => vi.waitUntil(check, { timeout: 20_000, interval: 20 });
const words = (id: number, text: string) => ({ id: `00000000-0000-4000-8000-00000000000${id}`, text });

it("reads words when its command ends, and those that come later in a turn of their own", async () => {
  const dir = tempDir();
  const [log, go, input] = [join(dir, "log"), join(dir, "go"), join(dir, "input")].map((path) => path.replaceAll("\\", "/"));
  vi.stubEnv("FAKECLAUDE_STDIN_LOG", input);
  // The command of a turn waits for the file; each turn writes what began it.
  vi.stubEnv("FAKECLAUDE_EXEC", `printf '%s\\n' "$FAKECLAUDE_PROMPT" >> '${log}'; while [ ! -e '${go}' ]; do sleep 0.05; done`);
  const read: string[] = [];
  let say: (words: { id: string; text: string }) => boolean = () => false;
  let more = false;
  const running = runSession(
    start(lines(init(), says({ type: "text", text: "Done so far." }), result()), {
      dir,
      onOpen: (one) => (say = one),
      onRead: (id) => {
        read.push(id);
        if (read.length === 1) more = say(words(2, "And the page."));
      },
    }),
  );
  await until(() => existsSync(log));
  expect(say(words(1, "Use the port 81."))).toBe(true);
  await new Promise((r) => setTimeout(r, 300));
  expect(read).toEqual([]);
  writeFileSync(go, "");
  const ended = await running;
  expect(more).toBe(true);
  expect(read).toEqual([words(1, "").id, words(2, "").id]);
  expect(readFileSync(log, "utf8").trim().split("\n")).toEqual(["What waits?", "And the page."]);
  expect(ended).toMatchObject({ reply: "Two plans wait.", error: "" });
  expect(ended.usage!.models[0]).toMatchObject({ output: 8, cost_usd: 1 });
  expect(say(words(3, "Too late."))).toBe(false);
  expect(readFileSync(input, "utf8")).not.toContain("Too late.");
}, 60_000);

it("leaves no command running when it is stopped, and begins no turn for words that wait", async () => {
  const dir = tempDir();
  const beat = join(dir, "beat").replaceAll("\\", "/");
  vi.stubEnv("FAKECLAUDE_EXEC", `while true; do date +%s%N > '${beat}'; sleep 0.05; done`);
  const stop = new AbortController();
  const read: string[] = [];
  let say: (words: { id: string; text: string }) => boolean = () => false;
  const running = runSession(start(lines(init(), result()), { dir, signal: stop.signal, onOpen: (one) => (say = one), onRead: (id) => read.push(id) }));
  await until(() => existsSync(beat));
  say(words(1, "Never read."));
  stop.abort();
  expect(say(words(2, "Nor this."))).toBe(false);
  expect(await running).toMatchObject({ stopped: true });
  await new Promise((r) => setTimeout(r, 300));
  const last = readFileSync(beat, "utf8");
  await new Promise((r) => setTimeout(r, 1_000));
  expect(readFileSync(beat, "utf8")).toBe(last);
}, 60_000);

const refusal = (status: string, type: string) => ({ type: "rate_limit_event", rate_limit_info: { status, rateLimitType: type, resetsAt: 1_800_000_000 } });
const refused = result({ is_error: true, result: "You've hit your limit" });

it.each([
  ["the subscription", [refusal("rejected", "five_hour")], { by: "usage", resets: 1_800_000_000_000 }],
  ["a week", [refusal("rejected", "seven_day_opus")], { by: "usage", resets: 1_800_000_000_000 }],
  ["credits", [refusal("rejected", "overage")], { by: "spend" }],
  ["none, after it allowed again", [refusal("rejected", "five_hour"), refusal("allowed", "five_hour")], undefined],
  ["none", [], undefined],
])("says which limit refused a turn: %s", async (_name, events, by) => {
  const steps: string[] = [];
  const ended = await runSession(start(lines(init(), ...events, says({ type: "text", text: "You've hit your limit" }), refused), { onStep: (step) => steps.push(step.text!) }));
  expect(ended).toMatchObject({ error: "You've hit your limit" });
  expect(ended.refused).toEqual(by);
  // What Claude Code says of a refusal is no answer.
  expect(steps).toHaveLength(by ? 0 : 1);
}, 30_000);

it("ends at what it may cost", async () => {
  const ended = await runSession(start(lines(init(), says({ type: "text", text: "Hm." }), result()), { maxCost: 0.4 }));
  expect(ended).toMatchObject({ refused: { by: "cost" }, reply: "", usage: { models: [{ cost_usd: 0.5 }] } });
  expect((await runSession(start(lines(init(), result()), { maxCost: 0.6 }))).refused).toBeUndefined();
}, 60_000);

it("finds claude on PATH, and takes no other file", () => {
  const dir = tempDir();
  const name = process.platform === "win32" ? "claude.exe" : "claude";
  writeFileSync(join(dir, name), "");
  chmodSync(join(dir, name), 0o755);
  expect(findClaude("claude", { PATH: dir })).toBe(join(dir, name));
  expect(findClaude(join(dir, name))).toBe(join(dir, name));
  expect(() => findClaude("claude", { PATH: tempDir() })).toThrow("not on PATH");
});

/** worker is a session that works on code, played by messages: use asks as Claude Code asks before a tool runs. */
function worker(judge: Start["judge"], play: (use: (tool: string, id: string) => Promise<string>) => AsyncGenerator<object>) {
  let options: Options | undefined;
  const query = ((given: { options: Options }) => {
    options = given.options;
    const { matcher, hooks } = options.hooks!.PreToolUse![0];
    const use = async (tool: string, id: string) => {
      if (!new RegExp(matcher!).test(tool)) return "not asked";
      const out = (await hooks[0]({ hook_event_name: "PreToolUse", tool_name: tool, tool_input: { command: "ls" }, tool_use_id: id, cwd: "/w" } as never, id, { signal: new AbortController().signal })) as { hookSpecificOutput: { permissionDecision: string; permissionDecisionReason: string } };
      return `${out.hookSpecificOutput.permissionDecision}: ${out.hookSpecificOutput.permissionDecisionReason}`;
    };
    return Object.assign(play(use), { interrupt: async () => {} });
  }) as unknown as Parameters<typeof runSession>[1];
  return { run: () => runSession(start("", { judge }), query), options: () => options! };
}
const hands = [...tools, "Bash", "Edit", "Write"];
const ran = (id: string, over: object = {}) => ({ type: "user", session_id: "s-1", message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: "x", ...over }] } });
const uses = (id: string, name = "Bash") => ({ session_id: "s-1", ...says({ type: "tool_use", id, name, input: { command: "ls" } }) });

it("asks the app before each command and each written file", async () => {
  const asked: unknown[] = [];
  const answers: string[] = [];
  const { run, options } = worker(async (tool, input, cwd) => {
    asked.push([tool, input, cwd]);
    if (tool === "Edit") throw new Error("no disk");
    return tool === "Bash" ? "" : "outside";
  }, async function* (use) {
    yield init(hands);
    for (const [tool, id] of [["Bash", "1"], ["Write", "2"], ["Edit", "3"], ["Read", "4"]]) {
      yield uses(id, tool);
      answers.push(await use(tool, id));
      yield ran(id, { is_error: tool !== "Bash" });
    }
    yield result({ session_id: "s-1" });
  });
  expect(await run()).toMatchObject({ error: "", reply: "Two plans wait." });
  expect(answers).toEqual(["allow: the app allows it", "deny: outside", "deny: it could not be judged: no disk", "not asked"]);
  expect(asked).toHaveLength(3);
  expect(asked[0]).toEqual(["Bash", { command: "ls" }, "/w"]);
  expect(options().hooks!.PreToolUse![0].onFailure).toBe("block");
  expect(options().tools).toEqual(["Read", "Grep", "Glob", "Bash", "Edit", "Write"]);
  expect(options().allowedTools).not.toContain("Bash");
  expect(options().disallowedTools).toContain("PowerShell");
  expect(options().disallowedTools).not.toContain("Bash");
});

it("ends a session in which a command ran that the app was not asked about", async () => {
  const { run } = worker(async () => "", async function* () {
    yield init(hands);
    yield uses("1");
    yield ran("1");
    yield result();
  });
  expect(await run()).toMatchObject({ reply: "", error: expect.stringContaining("without asking the app") });
});
