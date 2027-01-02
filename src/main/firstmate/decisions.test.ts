import { expect, it } from "vitest";
import { Decisions } from "./decisions";

const card = (plan: string) => ({ gate: "close" as const, plan, short_id: plan, title: "Plan", words: "Close it" });

// Issue #66: a client that was away during a restart still shows the old card.
it("gives no card the ID of one from before a restart", async () => {
  const before = new Decisions(() => {});
  before.add("repo", card("01A"));
  await new Promise((resolve) => setTimeout(resolve, 30));
  const after = new Decisions(() => {});
  after.add("repo", card("01B"));
  after.add("repo", card("01C"));
  const [b, c] = after.of("repo").map(({ id }) => id);
  expect(new Set([before.of("repo")[0].id, b, c]).size).toBe(3);
  expect(Number.isSafeInteger(c)).toBe(true);
});
