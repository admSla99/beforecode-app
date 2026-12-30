import { expect, it, vi } from "vitest";
import { fits, readComputer, Room } from "./room";

const GiB = 2 ** 30;

it.each([
  [{ idle: 8, available: 32 * GiB, installed: 64 * GiB }, 12], // the processors
  [{ idle: 0.625, available: 32 * GiB, installed: 64 * GiB }, 1], // an exact fit
  [{ idle: 0.6, available: 32 * GiB, installed: 64 * GiB }, 0],
  [{ idle: 16, available: 10.4 * GiB, installed: 64 * GiB }, 2], // a tenth stays free
  [{ idle: 16, available: 2.6 * GiB, installed: 4 * GiB }, 1], // or 512 MiB
  [{ idle: 16, available: 0.1 * GiB, installed: 4 * GiB }, 0],
])("fits by processors and memory: %o", (reading, n) => expect(fits(reading)).toBe(n));

it("reads this computer", async () => {
  const { idle, available, installed } = await readComputer();
  expect(idle).toBeGreaterThanOrEqual(0);
  expect(available).toBeGreaterThan(0);
  expect(available).toBeLessThanOrEqual(installed);
});

/** computer has room for n Crewmates, and a clock that the test moves. */
function computer(n: number) {
  const state = { n, now: 1_000_000, reads: 0, fails: false };
  const onRoom = vi.fn();
  const read = async () => {
    state.reads++;
    if (state.fails) throw new Error("no /proc");
    return { idle: state.n * 0.625, available: 1024 * GiB, installed: 1024 * GiB };
  };
  const room = new Room({ read, onRoom, every: 5, now: () => state.now });
  const readings = async (more = 2) => {
    const target = state.reads + more;
    await vi.waitUntil(() => state.reads >= target);
    await new Promise((r) => setTimeout(r, 1));
  };
  /** granted waits until a reading gave room to one that waits. */
  const granted = async () => {
    onRoom.mockClear();
    await vi.waitUntil(() => onRoom.mock.calls.length > 0);
  };
  return { room, state, onRoom, readings, granted };
}

it("starts one at once, and as many more as fit, each counted until a reading shows it", async () => {
  const { room, state, granted } = computer(3);
  expect(["a1", "a2", "a3", "a4"].map((id) => room.ask(id, "a"))).toEqual([true, false, false, false]);
  await granted();
  // Room for three, of which one just started.
  expect(["a2", "a3", "a4"].map((id) => room.ask(id, "a"))).toEqual([true, true, false]);
  // Later the readings show them: what is free now is for others.
  state.now += 11_000;
  state.n = 1;
  await granted();
  expect(room.ask("a4", "a")).toBe(true);
});

it("gives room to a question before the plans", async () => {
  const { room, state, granted } = computer(0);
  expect(room.ask("a1", "a")).toBe(true);
  room.ask("b1", "b");
  room.ask("q", "questions", true);
  state.now += 11_000;
  state.n = 1;
  await granted();
  expect([room.ask("b1", "b"), room.ask("q", "questions", true)]).toEqual([false, true]);
});

it("starts one also when the reading fails, and no second", async () => {
  const { room, state, readings } = computer(9);
  state.fails = true;
  expect([room.ask("a1", "a"), room.ask("a2", "a")]).toEqual([true, false]);
  await readings();
  expect(room.ask("a2", "a")).toBe(false);
  room.leave("a1");
  expect(room.ask("a2", "a")).toBe(true);
});

it("gives room to the plan with the fewest at work, then to who waits longest", async () => {
  const { room, state, granted } = computer(0);
  expect(room.ask("a1", "a")).toBe(true);
  for (const [id, group] of [["a2", "a"], ["a3", "a"], ["b1", "b"], ["b2", "b"]]) room.ask(id, group);
  const next = async () => {
    state.now += 11_000;
    state.n = 1;
    await granted();
    state.n = 0;
    const got = [["a2", "a"], ["a3", "a"], ["b1", "b"], ["b2", "b"]].filter(([id, group]) => !had.has(id) && room.ask(id, group)).map(([id]) => id);
    got.forEach((id) => had.add(id));
    return got;
  };
  const had = new Set<string>();
  expect(await next()).toEqual(["b1"]);
  expect(await next()).toEqual(["a2"]);
  // One that waits no more gives its place away.
  room.keep("b", new Set());
  expect(await next()).toEqual(["a3"]);
});
