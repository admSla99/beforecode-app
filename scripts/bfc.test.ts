import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { expect, it } from "vitest";
import { checkSum, older, pinned, releasedBfc } from "./bfc.mjs";

it("has the released bfc of each version", () => {
  for (const version of [pinned, older]) expect(execFileSync(releasedBfc(version), ["version"], { encoding: "utf8" }).trim()).toBe(`bfc v${version}`);
});

it("takes only the archive with the checksum of the release", () => {
  const data = Buffer.from("an archive");
  const sum = createHash("sha256").update(data).digest("hex");
  expect(() => checkSum("bfc.zip", data, sum)).not.toThrow();
  expect(() => checkSum("bfc.zip", Buffer.from("another"), sum)).toThrow("SHA-256");
  expect(() => checkSum("bfc.zip", data, undefined)).toThrow("no checksum");
});
