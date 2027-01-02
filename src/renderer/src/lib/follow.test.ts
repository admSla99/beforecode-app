import { expect, it } from "vitest";
import type { SoFar } from "@shared/types";
import { Follow } from "./follow";

interface Event { seq: number; what: string }
const event = (seq: number, what = `e${seq}`): Event => ({ seq, what });

/** asked is a read whose answer the test gives. */
function asked(follow: Follow<Event>) {
  let answer!: (soFar: SoFar<Event>) => void;
  let fail!: (e: Error) => void;
  const read = follow.read(() => new Promise((resolve, reject) => ([answer, fail] = [resolve, reject])));
  return { read, answer, fail };
}

it("takes the events that came during the read and are not in its answer, each once", async () => {
  const follow = new Follow<Event>();
  const { read, answer } = asked(follow);
  for (const seq of [3, 4, 5]) expect(follow.hear(event(seq))).toBe(true);
  answer({ seq: 4, events: [event(2), event(4)] });
  expect((await read)!.map((e) => e.seq)).toEqual([2, 4, 5]);
});

it("drops an event of the answer that comes after it", async () => {
  const follow = new Follow<Event>();
  const { read, answer } = asked(follow);
  answer({ seq: 4, events: [event(4)] });
  await read;
  expect([follow.hear(event(4)), follow.hear(event(5))]).toEqual([false, true]);
});

it("counts from the start again after the app did", async () => {
  const follow = new Follow<Event>();
  const first = asked(follow);
  first.answer({ seq: 90, events: [] });
  await first.read;
  const second = asked(follow);
  expect(follow.hear(event(2))).toBe(true);
  second.answer({ seq: 1, events: [event(1)] });
  expect((await second.read)!.map((e) => e.seq)).toEqual([1, 2]);
  expect(follow.hear(event(3))).toBe(true);
});

it("gives the answer of the last read only, and none of one that failed", async () => {
  const follow = new Follow<Event>();
  const [old, last] = [asked(follow), asked(follow)];
  last.answer({ seq: 7, events: [event(7)] });
  expect(await last.read).toHaveLength(1);
  old.answer({ seq: 5, events: [] });
  expect(await old.read).toBeNull();
  expect(follow.hear(event(7))).toBe(false);
  const failed = asked(follow);
  failed.fail(new Error("no connection"));
  expect(await failed.read).toBeNull();
  expect(follow.hear(event(8))).toBe(true);
});
