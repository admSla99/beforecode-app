import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, vi } from "vitest";
import { Bfc, type BfcOptions } from "../src/main/bfc";

/** FakeBfc is test/fakebfc.mjs with this Node.js as bfc. */
export class FakeBfc extends Bfc {}
export const fakeBfc = (options: BfcOptions = {}) => new FakeBfc({ path: process.execPath, prefix: [resolve(import.meta.dirname, "fakebfc.mjs")], ...options });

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
