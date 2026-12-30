import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { userConfigDir } from "./config";

// AC-7: the directory of os.UserConfigDir in Go, which the old app used.
describe("userConfigDir", () => {
  it("is the one Go names", () => {
    expect(userConfigDir({ APPDATA: "C:\\Users\\ada\\AppData\\Roaming" }, "win32", "")).toBe("C:\\Users\\ada\\AppData\\Roaming");
    expect(userConfigDir({ XDG_CONFIG_HOME: "/x" }, "darwin", "/Users/ada")).toBe(join("/Users/ada", "Library", "Application Support"));
    expect(userConfigDir({ XDG_CONFIG_HOME: "/x" }, "linux", "/home/ada")).toBe("/x");
    expect(userConfigDir({}, "linux", "/home/ada")).toBe(join("/home/ada", ".config"));
  });

  it("refuses what Go refuses", () => {
    expect(() => userConfigDir({}, "win32", "C:\\Users\\ada")).toThrow("APPDATA");
    expect(() => userConfigDir({ XDG_CONFIG_HOME: "x" }, "linux", "/home/ada")).toThrow("XDG_CONFIG_HOME");
  });
});
