import { execFile } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { setUp } from "../src/main/setup";
import { encodeIntent } from "../src/main/plans/format";
import { PlanReader } from "../src/main/plans/reader";
import { PlanWriter } from "../src/main/plans/writer";

// Repositories with plans and a fake Claude Code, for the tests of vitest and of
// Playwright.
const run = promisify(execFile);
const exe = process.platform === "win32" ? ".exe" : "";

/**
 * slow is the Windows of CI, which has two processors and starts a program in
 * seconds when others start too. It compares fewer random plans; Linux, which
 * runs the same tests, compares all.
 */
export const slow = process.platform === "win32" && !!process.env.CI;

/** buildFakeClaude builds test/fakeclaude into dir under this name and returns the binary. */
export async function buildFakeClaude(dir: string, name: string): Promise<string> {
  const out = join(dir, name + exe);
  await run("go", ["build", "-o", out, "."], { cwd: resolve(import.meta.dirname, "fakeclaude") });
  return out;
}

/**
 * plainEnvironment gives this process git without the developer's global or
 * system config; its own is kept in dir. Maintenance is off: it outlives the
 * git command that starts it, and changes a repository while a test removes
 * it (issue #338). The developers are people, not agents.
 */
export function plainEnvironment(dir: string): void {
  const config = join(dir, "gitconfig");
  writeFileSync(config, "[maintenance]\n\tauto = false\n");
  process.env.GIT_CONFIG_GLOBAL = config;
  process.env.GIT_CONFIG_NOSYSTEM = "1";
  delete process.env.CLAUDECODE;
}

export async function git(dir: string, ...args: string[]): Promise<string> {
  return (await run("git", ["-C", dir, ...args])).stdout.trim();
}

/** withoutClaude sees to it that no session in dir finds a Claude Code. */
export function withoutClaude(dir: string): void {
  const config = join(dir, ".beforecode", "config.yaml");
  const text = readFileSync(config, "utf8");
  if (!text.includes("  command: claude\n")) throw new Error("the config does not name claude");
  writeFileSync(config, text.replace("  command: claude\n", "  command: no-claude\n"));
}

export const planMD = `## Context

Cards fail.

## Approach

Stripe.

## Affected areas

payments/

## Out of scope

Refunds.

## Tasks

- T-1: Add the client.

## Acceptance criteria

- AC-1: A card payment succeeds.
`;

/** clone clones the remote into parent/name for the developer name. */
export async function clone(remote: string, parent: string, name: string): Promise<string> {
  const dir = join(parent, name);
  await git(parent, "clone", "-q", remote, dir);
  await git(dir, "config", "user.name", name);
  await git(dir, "config", "user.email", `${name.toLowerCase()}@example.com`);
  return dir;
}

/**
 * newProject makes a bare remote in parent and Ana's clone of it, where she set
 * up BeforeCode and wrote one draft, Payments, with this plan.md. The draft is
 * not pushed yet.
 */
export async function newProject(parent: string, plan = planMD) {
  const remote = join(parent, "remote.git");
  mkdirSync(remote);
  await git(remote, "init", "-q", "--bare", "-b", "main");
  const ana = await clone(remote, parent, "Ana");
  await git(ana, "checkout", "-q", "-b", "main");
  await git(ana, "commit", "-q", "--allow-empty", "-m", "Start");
  await setUp(ana, false);
  await git(ana, "add", ".beforecode");
  await git(ana, "commit", "-q", "-m", "Set up BeforeCode");
  await git(ana, "push", "-q", "origin", "main");
  const writer = new PlanWriter(new PlanReader());
  const short = await writer.create(ana, encodeIntent("Payments", [], "## Problem"));
  await writer.savePlan(ana, short, plan, "");
  return { remote, ana, short };
}
