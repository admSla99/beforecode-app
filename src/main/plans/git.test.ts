import { execFileSync } from "node:child_process";
import { chmodSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { tempDir } from "../../../test/fake";
import { git, line } from "./git";

it("runs again when it could not read the config for a moment", async () => {
  const dir = tempDir();
  await git(dir, ["init", "-q"]);
  const config = join(dir, ".git", "config");
  const readable = (yes: boolean) => {
    if (process.platform !== "win32") chmodSync(config, yes ? 0o644 : 0);
    else execFileSync("icacls", [config, ...(yes ? ["/remove:d", "*S-1-1-0"] : ["/deny", "*S-1-1-0:(R)"])], { stdio: "ignore" });
  };
  readable(false);
  try {
    const asked = line(dir, ["rev-parse", "--git-common-dir"]);
    setTimeout(() => readable(true), 150);
    expect(await asked).toBe(".git");
  } finally {
    readable(true);
  }
  // Any other failure is one at once.
  await expect(git(dir, ["rev-parse", "--verify", "nothing"])).rejects.toThrow("Needed a single revision");
});
