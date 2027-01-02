import { expect, it } from "vitest";
import { callNames, calls } from "@shared/api";
import { allowed, mayCall } from "./allowed";

const refused = ["ChooseRepository", "CloseRepository", "CopyText", "NewDeviceCode", "OpenURL", "PhoneAccess", "Quit", "RememberRepository", "RevokeDevice", "TurnOffPhone", "TurnOnPhone"];

// A new call fails here until somebody decides whether a device may make it.
it("says for every call whether a device may make it", () => {
  expect(Object.keys(allowed).sort()).toEqual([...callNames].sort());
  expect(callNames.filter((name) => !mayCall(name)).sort()).toEqual(refused);
});

it("refuses a call that nobody decided on, and a name that is none", () => {
  expect(mayCall("Plans", {})).toBeNull();
  for (const name of ["", "constructor", "__proto__", "toString", "client", "StopAll", "InstallUpdate", "plans"]) expect(mayCall(name)).toBeNull();
});

it("checks the repository of every call that takes one", () => {
  expect(callNames.filter((name) => allowed[name] === "any").sort()).toEqual(["LastRepository", "Repositories", "SetFocused"]);
  for (const name of callNames) {
    if (allowed[name] === "repository") expect(calls[name][0], name).toBe("string");
    // One without a repository takes no text, which could name a folder.
    if (allowed[name] === "any") expect(calls[name], name).not.toContain("string");
  }
});
