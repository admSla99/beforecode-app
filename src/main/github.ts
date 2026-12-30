// The GitHub CLI of the developer, with their sign-in. The app starts it without a shell.
import { execFile } from "node:child_process";

/** Gh runs gh in dir and returns what it prints. */
export type Gh = (dir: string, args: string[], stdin?: string) => Promise<string>;

export const gh: Gh = (dir, args, stdin = "") =>
  new Promise((resolve, reject) => {
    const child = execFile("gh", args, { cwd: dir, windowsHide: true, timeout: 60_000, maxBuffer: 64 * 1024 * 1024 }, (error, out, err) => {
      if (!error) return resolve(out);
      const missing = (error as NodeJS.ErrnoException).code === "ENOENT";
      reject(new Error(missing ? "gh, the GitHub CLI, is not installed (https://cli.github.com)" : `gh ${args.slice(0, 2).join(" ")}: ${err.trim() || error.message}`));
    });
    child.stdin?.on("error", () => {});
    child.stdin?.end(stdin);
  });
