import { chmodSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { Gh } from "../src/main/github";
import { answer } from "./fakegh.mjs";

/** A pull request as gh prints it. */
export interface Pull {
  number: number;
  state: "OPEN" | "MERGED" | "CLOSED";
  headRefName: string;
  headRefOid: string;
  body: string;
}

export const pull = (number: number, state: Pull["state"], headRefName: string, body = ""): Pull => ({ number, state, headRefName, headRefOid: "a".repeat(40), body });

/** fakeGitHub is a GitHub with these pull requests, and what the app asked it. */
export function fakeGitHub(pulls: Pull[]): { gh: Gh; asked: string[][]; pulls: Pull[] } {
  const asked: string[][] = [];
  return { asked, pulls, gh: async (_dir, args) => (asked.push(args), answer(pulls, args) as string) };
}

/** fakeGh puts the same GitHub in dir as a program, and tells bfc to start it. */
export function fakeGh(dir: string, pulls: Pull[]): void {
  const script = resolve(import.meta.dirname, "fakegh.mjs");
  const [windows, file] = [process.platform === "win32", join(dir, process.platform === "win32" ? "gh.cmd" : "gh")];
  writeFileSync(join(dir, "pulls.json"), JSON.stringify(pulls));
  writeFileSync(file, windows ? `@"${process.execPath}" "${script}" %*\r\n` : `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`);
  chmodSync(file, 0o755);
  Object.assign(process.env, { BFC_GH: file, FAKE_GH: join(dir, "pulls.json") });
}
