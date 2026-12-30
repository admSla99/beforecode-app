import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { _electron, type ElectronApplication, type Page } from "@playwright/test";

const dirs: string[] = [];

export function tempDir(): string {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), "bfc-e2e-")));
  dirs.push(dir);
  return dir;
}

/** removeDirs removes what tempDir made; what a process still holds stays for the system to clean. */
export function removeDirs(): void {
  for (const dir of dirs.splice(0)) {
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    } catch {
      // in use
    }
  }
}

/**
 * start starts the built app with this home directory, so that a test never
 * touches the developer's files, and with this bfc first on PATH.
 */
export async function start(home: string, bfc: string, env: Record<string, string> = {}): Promise<{ app: ElectronApplication; page: Page }> {
  mkdirSync(configDir(home), { recursive: true });
  const app = await _electron.launch({ args: [root], env: envOf(home, bfc, env) });
  return { app, page: await app.firstWindow() };
}

/** startAgain starts the app a second time beside app, and returns the exit code of the second one. */
export async function startAgain(app: ElectronApplication, home: string, bfc: string): Promise<number | null> {
  const electron = await app.evaluate(() => process.execPath); // on Windows Playwright starts it through cmd
  const second = spawn(electron, [root], { env: envOf(home, bfc), stdio: "ignore" });
  return new Promise((ended, failed) => second.once("error", failed).once("exit", ended));
}

const root = resolve(import.meta.dirname, "..");

function envOf(home: string, bfc: string, env: Record<string, string> = {}): Record<string, string> {
  const ours: Record<string, string> = { HOME: home, USERPROFILE: home, APPDATA: configDir(home), XDG_CONFIG_HOME: configDir(home), ...env };
  const kept = Object.entries(process.env).filter(([name]) => !(name.toUpperCase() in ours) && name.toUpperCase() !== "PATH");
  return { ...(Object.fromEntries(kept) as Record<string, string>), ...ours, PATH: dirname(bfc) + delimiter + process.env.PATH };
}

/** appDir is the folder of the app in the config directory of a home that start used. */
export const appDir = (home: string) => join(configDir(home), "BeforeCode Preview");

/** configDir is the user config directory of a home that start used. */
export const configDir = (home: string) => (process.platform === "darwin" ? join(home, "Library", "Application Support") : join(home, "config"));
