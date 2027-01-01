// One turn of Claude Code through the Agent SDK. It runs the claude that the
// user installed and signed in to; the app brings none.
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, statSync } from "node:fs";
import { delimiter, isAbsolute, join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import type { HookCallback, Options, PreToolUseHookInput, query as Query, SDKMessage, SDKResultMessage } from "@anthropic-ai/claude-agent-sdk/core";
import { server, type Tool } from "./tools";

/** How long a stopped turn may take to end by itself, in ms. */
const grace = 5_000;

/** How long the command of an interrupted turn may take to end, in ms: its result comes first, and Windows would leave the command running. */
const lastCommand = 1_000;

/** The built-in tools of every session of the app: they read. */
const builtIn = ["Read", "Grep", "Glob"];

/** Those of a session that works on code beside them. The app decides on each use of one. */
const hands = ["Bash", "Edit", "Write"];

/** Tools that run commands or write files, which no settings give to a session. */
const forbidden = new Set(["Bash", "PowerShell", "Monitor", "Edit", "MultiEdit", "Write", "NotebookEdit", "Task", "Agent", "KillShell", "BashOutput"]);

/** Step is a text or a tool call of the turn, as the log keeps it. */
export interface Step {
  kind: "text" | "tool_use";
  text?: string;
  tool?: string;
  tool_id?: string;
  input?: unknown;
}

export interface Usage {
  duration_ms: number;
  models: { model: string; input: number; cache_read: number; cache_write: number; output: number; cost_usd: number }[];
}

/** Words are said to a session that runs. id is a UUID. */
export interface Words {
  id: string;
  text: string;
}

export interface Ended {
  reply: string;
  /** Why it failed; "" when it did not. */
  error: string;
  stopped: boolean;
  /** The session to go on with, "" when none began. */
  session: string;
  steps: Step[];
  /** null when Claude Code did not say. */
  usage: Usage | null;
  /** The limit that ended or refused the turn; error has the words of Claude Code. */
  refused?: Refused;
}

/**
 * Refused says which limit it was: that of the session (cost), one of the
 * subscription that resets by itself (usage), or used up credits or a spending
 * cap, where a person has to help (spend). resets is in ms, 0 when it is not known.
 */
export type Refused = { by: "cost" } | { by: "usage"; resets: number } | { by: "spend" };

export interface Start {
  dir: string;
  /** What the session is, for the hooks of the old BeforeCode, where a repository has them: "firstmate", or <Short ID>/<role>. */
  mark: string;
  /** What the agent is told in the system prompt. */
  instructions: string;
  /** The command that starts Claude Code, from the config. */
  claude: string;
  model: string;
  effort: string;
  /** Built-in tools that the settings of the developer add. */
  extra: string[];
  tools: Tool[];
  prompt: string;
  /** The session to go on with, "" for a new one. */
  session: string;
  /** What the turn may cost, in dollars; none without it. */
  maxCost?: number;
  signal: AbortSignal;
  /**
   * Gives the session the tools that run commands and write files. It is asked
   * before each use of one, and returns why not, "" when it may.
   */
  judge?: (tool: string, input: Record<string, unknown>, cwd: string) => Promise<string>;
  /** The folder may have the work of a stranger: none of its settings count, which could run commands as hooks. */
  foreign?: boolean;
  /** Hears of the session as soon as Claude Code names it. */
  onSession?: (session: string) => void;
  /**
   * Is called once the session takes words, with what says them to it. That
   * returns false once the session takes none any more. Words that it took but
   * did not read are not in onRead.
   */
  onOpen?: (say: (words: Words) => boolean) => void;
  /** Hears which words the session read: when the command that it ran had ended, or in a turn of their own. */
  onRead?: (id: string) => void;
  /** Hears of each step as it comes, but not of what Claude Code says when a limit refuses the turn. */
  onStep?: (step: Step) => void;
}

/** findClaude is the program that command names, itself or on PATH. */
export function findClaude(command: string, env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string {
  const names = platform === "win32" && !/\.exe$/i.test(command) ? [`${command}.exe`] : [command];
  const dirs = isAbsolute(command) || /[\\/]/.test(command) ? [""] : (env.PATH ?? env.Path ?? "").split(delimiter).filter(Boolean);
  for (const dir of dirs) {
    for (const name of names) {
      const path = dir ? join(dir, name) : resolve(name);
      if (existsSync(path) && statSync(path).isFile()) return path;
    }
  }
  throw new Error(`cannot start Claude Code: "${command}" is not installed or not on PATH`);
}

/** unexpected lists the tools that the session has and must not have. works says that it works on code. */
export const unexpected = (tools: string[], extra: string[], works = false) =>
  tools.filter((tool) => !(works && hands.includes(tool)) && (forbidden.has(tool) || !(builtIn.includes(tool) || extra.includes(tool) || tool.startsWith(`mcp__${server}__`))));

/** sum adds the usage of a further turn. */
function sum(a: Usage | null, b: Usage | null): Usage | null {
  if (!a || !b) return a ?? b;
  const models = new Map(a.models.map((one) => [one.model, one]));
  for (const { model, ...more } of b.models) {
    const had = models.get(model) ?? { model, input: 0, cache_read: 0, cache_write: 0, output: 0, cost_usd: 0 };
    models.set(model, { model, input: had.input + more.input, cache_read: had.cache_read + more.cache_read, cache_write: had.cache_write + more.cache_write, output: had.output + more.output, cost_usd: had.cost_usd + more.cost_usd });
  }
  return { duration_ms: a.duration_ms + b.duration_ms, models: [...models.values()] };
}

function usageOf(result: SDKResultMessage, resumed: boolean): Usage | null {
  // modelUsage is the sum of the session; what the turn used is beside it.
  const turn = (result as { model_usage_since_last_result?: SDKResultMessage["modelUsage"] }).model_usage_since_last_result ?? (resumed ? null : result.modelUsage);
  if (!turn) return null;
  const models = Object.entries(turn).map(([model, u]) => ({ model, input: u.inputTokens, cache_read: u.cacheReadInputTokens, cache_write: u.cacheCreationInputTokens, output: u.outputTokens, cost_usd: u.costUSD }));
  return { duration_ms: result.duration_ms, models };
}

/** runSession runs one turn and never throws for what goes wrong in it. query is that of the SDK, or of a test. */
export async function runSession(start: Start, query?: typeof Query): Promise<Ended> {
  const ended: Ended = { reply: "", error: "", stopped: false, session: "", steps: [], usage: null };
  const sdk = await import("@anthropic-ai/claude-agent-sdk/core");
  const extra = start.extra.filter((tool) => !forbidden.has(tool));
  const { judge } = start;
  const offered = [...builtIn, ...extra, ...(judge ? hands : [])];
  /** The uses of these tools that the app decided on, by their ID. */
  const judged = new Set<string>();
  const decide: HookCallback = async (input) => {
    const { tool_name, tool_input, tool_use_id, cwd } = input as PreToolUseHookInput;
    let why: string;
    try {
      // Words that are left may begin a turn after the interrupt.
      why = start.signal.aborted ? "the session was stopped" : await judge!(tool_name, tool_input as Record<string, unknown>, cwd);
    } catch (e) {
      why = `it could not be judged: ${(e as Error).message}`;
    }
    judged.add(tool_use_id);
    return { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: why ? "deny" : "allow", permissionDecisionReason: why || "the app allows it" } };
  };
  const kill = new AbortController();
  let finished: () => void = () => {};
  const done = new Promise<void>((resolve) => (finished = resolve));
  /** What is said and not written to the session yet, and what it did not read yet. */
  const said: Words[] = [];
  const unread = new Set<string>();
  let more: () => void = () => {};
  let takes = true;
  const say = (words: Words) => {
    if (!takes || start.signal.aborted) return false;
    said.push(words);
    unread.add(words.id);
    more();
    return true;
  };
  const line = (text: string, uuid?: string) => ({ type: "user" as const, message: { role: "user" as const, content: [{ type: "text" as const, text }] }, parent_tool_use_id: null, ...(uuid && { uuid: uuid as `${string}-${string}-${string}-${string}-${string}` }) });
  async function* input() {
    yield line(start.prompt);
    // The tools answer over the input, so it stays open.
    for (let over = false; !over; ) {
      for (let words; (words = said.shift()); ) yield line(words.text, words.id);
      over = await Promise.race([done.then(() => true), new Promise<false>((resolve) => (more = () => resolve(false)))]);
    }
  }
  let child: ChildProcess | undefined;
  let errors = "";
  const used = new Set<string>();
  /** The limit that refuses requests now. */
  let limit: { type: string; resets: number } | null = null;
  let timer: NodeJS.Timeout | undefined;
  let stop = () => {};
  try {
    const options: Options = {
      cwd: start.dir,
      pathToClaudeCodeExecutable: findClaude(start.claude),
      // The marks tell the hooks of the old BeforeCode that this is no session of the developer.
      env: { ...process.env, BFC_RUN: start.mark, BFC_SESSION: start.mark, CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: "1" },
      abortController: kill,
      // Started here, so that no console window opens on Windows and a claude
      // that does not listen can be ended: the SDK would wait for it.
      spawnClaudeCodeProcess: ({ command, args, cwd, env }) => {
        const started = spawn(command, args, { cwd, env, windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
        started.stderr.setEncoding("utf8").on("data", (data: string) => (errors = (errors + data).slice(-4000)));
        child = started;
        return started;
      },
      systemPrompt: { type: "preset", preset: "claude_code", append: start.instructions },
      settingSources: start.foreign ? ["user"] : ["user", "project", "local"],
      strictMcpConfig: true,
      mcpServers: { [server]: sdk.createSdkMcpServer({ name: server, alwaysLoad: true, tools: start.tools as Parameters<typeof sdk.createSdkMcpServer>[0]["tools"], timeout: 35 * 60_000 }) },
      tools: offered,
      allowedTools: [...builtIn, ...extra, `mcp__${server}`],
      disallowedTools: [...forbidden].filter((tool) => !offered.includes(tool)),
      ...(judge && { hooks: { PreToolUse: [{ matcher: `^(${hands.join("|")})$`, hooks: [decide], onFailure: "block" as const }] } }),
      // Nobody is asked: what is not allowed is refused.
      permissionMode: "dontAsk",
      effort: start.effort as Options["effort"],
      ...(start.maxCost !== undefined && { maxBudgetUsd: start.maxCost }),
      ...(start.model && { model: start.model }),
      ...(start.session && { resume: start.session }),
      // Claude Code says then which words it read.
      ...(start.onOpen && { extraArgs: { "replay-user-messages": null } }),
    };
    const running = (query ?? sdk.query)({ prompt: input(), options });
    stop = () => {
      ended.stopped = true;
      void running.interrupt().catch(() => {});
      timer = setTimeout(() => {
        child?.kill("SIGKILL");
        kill.abort();
      }, grace);
    };
    if (start.signal.aborted) stop();
    else start.signal.addEventListener("abort", stop, { once: true });
    start.onOpen?.(say);
    for await (const message of running as AsyncIterable<SDKMessage>) {
      if ("session_id" in message && message.session_id && message.session_id !== ended.session) {
        ended.session = message.session_id;
        start.onSession?.(ended.session);
      }
      if (message.type === "system" && message.subtype === "init") {
        const more = unexpected(message.tools, extra, !!judge);
        if (more.length) {
          kill.abort();
          throw new Error(`Claude Code offers this session more than it may use: ${more.join(", ")}. The turn did not begin`);
        }
      } else if (message.type === "rate_limit_event") {
        const { status, rateLimitType, resetsAt } = message.rate_limit_info;
        limit = status === "rejected" ? { type: rateLimitType ?? "", resets: (resetsAt ?? 0) * 1000 } : null;
      } else if (message.type === "assistant" && !message.parent_tool_use_id) {
        for (const block of message.message.content) {
          const step: Step | null = block.type === "text" ? { kind: "text", text: block.text } : block.type === "tool_use" ? { kind: "tool_use", tool: block.name, tool_id: block.id, input: block.input } : null;
          if (!step) continue;
          ended.steps.push(step);
          if (!limit) start.onStep?.(step);
          if (step.kind === "tool_use" && hands.includes(step.tool!)) used.add(step.tool_id!);
        }
      } else if (message.type === "user" && "isReplay" in message && message.isReplay) {
        if (message.uuid && unread.delete(message.uuid)) start.onRead?.(message.uuid);
      } else if (message.type === "user" && Array.isArray(message.message.content)) {
        // A result of a tool that nobody asked the app about: the hook did not
        // run, and the gate with it.
        const past = message.message.content.some((block) => block.type === "tool_result" && !block.is_error && used.has(block.tool_use_id) && !judged.has(block.tool_use_id));
        if (past) throw new Error("Claude Code ran a command or wrote a file without asking the app, so the session was ended");
      } else if (message.type === "result") {
        ended.usage = sum(ended.usage, usageOf(message, !!start.session || ended.usage !== null));
        [ended.reply, ended.error] = ["", ""];
        if (message.subtype === "success" && !message.is_error) ended.reply = message.result;
        else ended.error = ("errors" in message && message.errors.join("; ")) || ("result" in message && message.result) || "Claude Code reported an error";
        if (message.subtype === "error_max_budget_usd") ended.refused = { by: "cost" };
        else if (ended.error && limit) ended.refused = /^(five_hour|seven_day)/.test(limit.type) ? { by: "usage", resets: limit.resets } : { by: "spend" };
        // Words that came as the turn ended get a turn of their own.
        if (unread.size && !ended.stopped && !ended.error) continue;
        takes = false;
        if (ended.stopped) {
          await sleep(lastCommand);
          // The SDK gives it time to end, in which words that wait would begin a turn.
          child?.kill("SIGKILL");
        }
        break;
      }
    }
    if (!ended.reply && !ended.error) ended.error = "the turn ended without a reply";
  } catch (e) {
    ended.error ||= errors.trim() || (e as Error).message;
  } finally {
    takes = false;
    finished();
    clearTimeout(timer);
    start.signal.removeEventListener("abort", stop);
    // Ends the process, and what it still runs, when the turn is over.
    kill.abort();
  }
  return ended;
}
