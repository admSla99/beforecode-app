import { expect, it } from "vitest";
import { recorded } from "../../../test/recorded";
import { scan } from "./document";
import documents from "../../../test/recorded/document.json";

// What bfc 0.12.0 found wrong with each plan.md. It said no more than the first
// problem of an after: line, because it stored no such document.
it.each(Object.keys(documents))("finds in %j what bfc found", (document) => {
  const theirs = recorded("document")<string[]>(document);
  const { problems } = scan(document);
  const after = problems.filter((one) => / after: /.test(one));
  expect(after.length ? after.slice(0, 1) : problems).toEqual(theirs);
});

it("names every problem of the after: lines", () => {
  const tasks = "- T-1: a\n  after: none\n- T-2: b\n  after: T-3, T-9, T-2, none, t-1\n- T-3: c\n  after: T-1\n  after: T-2\n";
  const document = ["Context", "Approach", "Affected areas", "Out of scope", "Tasks"].map((one) => `## ${one}\n`).join("") + `${tasks}## Acceptance criteria\n- AC-1: x\n`;
  expect(scan(document).problems.map((one) => one.replace(/^line \d+: /, ""))).toEqual([
    "T-3 after: has more than one line",
    "T-2 after: names Task T-3 below it",
    "T-2 after: names unknown Task T-9",
    "T-2 after: names itself (T-2)",
    "T-2 after: none cannot be combined with Task IDs",
    'T-2 after: invalid Task ID "t-1"',
  ]);
});
