import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { tempDir } from "../../test/fake";
import { changeSettings, readSettings } from "./settings";

const devices = { port: 7420, origin: "https://computer.example.ts.net:8444" };

it("keeps the access of devices, which is off until it is there", () => {
  const path = join(tempDir(), "settings.json");
  changeSettings(path, { repository: "/a" });
  expect(readSettings(path).devices).toBeNull();
  expect(readFileSync(path, "utf8")).not.toContain("devices");
  changeSettings(path, { devices });
  changeSettings(path, { repository: "/b" });
  expect(readSettings(path)).toMatchObject({ repository: "/b", devices });
});

it.each([
  true,
  {},
  { ...devices, port: 0 },
  { ...devices, port: "7420" },
  { ...devices, port: 70000 },
  { ...devices, origin: "http://computer.example.ts.net" },
  { ...devices, origin: "https://computer.example.ts.net/path" },
  { ...devices, origin: "computer" },
])("is off with %j", (kept) => {
  const path = join(tempDir(), "settings.json");
  writeFileSync(path, JSON.stringify({ repository: "/a", devices: kept }));
  expect(readSettings(path)).toMatchObject({ repository: "/a", devices: null });
});
