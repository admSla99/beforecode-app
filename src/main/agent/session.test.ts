import { chmodSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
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

it("finds claude on PATH, and takes no other file", () => {
  const dir = tempDir();
  const name = process.platform === "win32" ? "claude.exe" : "claude";
  writeFileSync(join(dir, name), "");
  chmodSync(join(dir, name), 0o755);
  expect(findClaude("claude", { PATH: dir })).toBe(join(dir, name));
  expect(findClaude(join(dir, name))).toBe(join(dir, name));
  expect(() => findClaude("claude", { PATH: tempDir() })).toThrow("not on PATH");
});
