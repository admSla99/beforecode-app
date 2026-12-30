import { appendFileSync, existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, vi } from "vitest";
import { Bfc, type BfcOptions } from "../src/main/bfc";
import type { RunTurn } from "../src/main/firstmate/queue";
import type { Answer } from "../src/main/turns";
import * as decode from "../src/shared/decode";

/** fakeProgram runs test/fakebfc.mjs with this Node.js as bfc. */
export const fakeProgram = (options: BfcOptions = {}) => new Bfc({ path: process.execPath, prefix: [resolve(import.meta.dirname, "fakebfc.mjs")], ...options });

const kept = (dir: string, name: string) => existsSync(join(dir, name));
const nap = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * FakeBfc says what the parts of the app that a test does not try say, from
 * files in the folder of a repository: <command>.json, or <command>.err for a
 * failure, by the arguments joined with "_" or by the first alone. Each call is
 * a line in calls.log. The turns of the First mate and of Claude wait while
 * firstmate.hang and answer.hang are there.
 */
export class FakeBfc extends Bfc {
  override run = async (dir: string, args: readonly string[]): Promise<string> => {
    if (args[0] === "version") return JSON.stringify({ version: "v9.9.9" });
    this.log(dir, args);
    return this.said(dir, args);
  };

  private log(dir: string, args: readonly string[]): void {
    appendFileSync(join(dir, "calls.log"), `${args.join("|")}\n`);
  }

  private said(dir: string, args: readonly string[]): string {
    for (const name of [args.join("_"), args[0]]) {
      if (kept(dir, `${name}.err`)) throw new Error(readFileSync(join(dir, `${name}.err`), "utf8").replace(/^Error: /, "").trim());
      if (kept(dir, `${name}.json`)) return readFileSync(join(dir, `${name}.json`), "utf8");
    }
    throw new Error(`unknown command "${args.join(" ")}" for "bfc"`);
  }

  /** turn is a turn of the First mate: with firstmate.echo its reply is the message, else that of the file. */
  turn: RunTurn = async (dir, message, signal) => {
    const args = message === null ? ["firstmate", "wake", "--json"] : ["firstmate", "-m", message, "--json"];
    const trace = (what: string) => appendFileSync(join(dir, "firstmate.trace"), `${what}|${args.join("|")}\n`);
    this.log(dir, args);
    trace("start");
    if (kept(dir, "firstmate.delay")) await nap(150);
    while (kept(dir, "firstmate.hang") && !signal.aborted) await nap(5);
    trace("end");
    if (signal.aborted) throw new Error("stopped");
    if (message !== null && kept(dir, "firstmate.echo")) return `echo: ${message}`;
    const events = this.said(dir, args).trim().split("\n").map((line) => JSON.parse(line) as { kind?: string; text?: string });
    return events.findLast((event) => event.kind === "reply")?.text ?? null;
  };

  /** answer is an answer of Claude to a Question: the lines of answer.stream, then the reply of answer.json. */
  answer: Answer = async (dir, question, signal, line) => {
    const args = ["answer", question, "--json"];
    this.log(dir, args);
    for (const text of kept(dir, "answer.stream") ? readFileSync(join(dir, "answer.stream"), "utf8").trim().split("\n") : []) line(text);
    while (kept(dir, "answer.hang") && !signal.aborted) await nap(5);
    if (signal.aborted) throw new Error("stopped");
    return decode.message(JSON.parse(this.said(dir, args)));
  };
}
export const fakeBfc = () => new FakeBfc({});

const dirs: string[] = [];
// After all tests of the file: the services of a test end after it, and
// nothing may write into a directory that is going away.
afterAll(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 });
});

/** tempDir is a directory that goes away after the tests of the file. */
export function tempDir(): string {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), "bfc-app-")));
  dirs.push(dir);
  return dir;
}

/** write puts files into dir. */
export function write(dir: string, files: Record<string, string>): void {
  for (const [name, data] of Object.entries(files)) writeFileSync(join(dir, name), data);
}

export const remove = (dir: string, name: string) => rmSync(join(dir, name), { force: true });

/** waitFor waits until check returns something true, and returns it. */
export const waitFor = <T>(check: () => T, timeout = 10_000) =>
  vi.waitUntil(check, { timeout, interval: 10 });

/** lines are the lines of a file in dir, none when it is not there. */
export const lines = (dir: string, name: string) =>
  existsSync(join(dir, name)) ? readFileSync(join(dir, name), "utf8").split("\n").filter(Boolean) : [];

/** calls are the calls of the fake bfc in dir, without sync. */
export const calls = (dir: string) => lines(dir, "calls.log").filter((l) => l !== "sync");
