import { beforeAll, beforeEach, expect, it, vi } from "vitest";

// Issue #75: what the service worker does with a notification. Its files are in e2e/web.spec.ts.
const heard = new Map<string, (event: object) => void>();
const worker = {
  page: { id: "1", files: [] },
  addEventListener: (name: string, listener: (event: object) => void) => heard.set(name, listener),
  registration: { showNotification: vi.fn(async () => {}) },
  clients: { matchAll: vi.fn(async (): Promise<object[]> => []), openWindow: vi.fn(async () => null) },
};
const script: string = "./sw.ts"; // it has types of its own

beforeAll(async () => {
  vi.stubGlobal("self", worker);
  await import(/* @vite-ignore */ script);
});
beforeEach(() => vi.clearAllMocks());

/** run is an event, and the end of what it waits for. */
async function run(name: string, event: object): Promise<void> {
  let work: Promise<unknown> = Promise.reject(new Error("it waits for nothing"));
  work.catch(() => {});
  heard.get(name)!({ ...event, waitUntil: (on: Promise<unknown>) => (work = on) });
  await work;
}

it("shows each push, also one that it cannot read", async () => {
  await run("push", { data: { json: () => ({ title: "Question", body: "shop · bfc-1aaa", open: "#repository=shop", tag: "q" }) } });
  expect(worker.registration.showNotification).toHaveBeenLastCalledWith("Question", expect.objectContaining({ body: "shop · bfc-1aaa", data: "#repository=shop", tag: "q" }));
  for (const data of [null, { json: () => JSON.parse("x") as object }]) {
    await run("push", { data });
    expect(worker.registration.showNotification).toHaveBeenLastCalledWith("Something waits for you", expect.objectContaining({ data: "" }));
  }
  expect(worker.registration.showNotification).toHaveBeenCalledTimes(3);
});

it("leads to the page that is there, else to a new one", async () => {
  const notification = { close: vi.fn(), data: "#repository=shop&plan=bfc-1aaa" };
  const page = (focused: boolean, there = true) => {
    const one = { focused, postMessage: vi.fn(), focus: vi.fn(async () => (there ? one : Promise.reject(new Error("gone")))) };
    return one;
  };
  const [behind, front, gone] = [page(false), page(true), page(false, false)];
  worker.clients.matchAll.mockResolvedValue([behind, front]);
  await run("notificationclick", { notification });
  expect(notification.close).toHaveBeenCalled();
  expect(front.postMessage.mock.calls).toEqual([[{ open: notification.data }]]);
  expect([behind.focus.mock.calls, worker.clients.openWindow.mock.calls]).toEqual([[], []]);
  for (const pages of [[], [gone]]) {
    worker.clients.openWindow.mockClear();
    worker.clients.matchAll.mockResolvedValue(pages);
    await run("notificationclick", { notification });
    expect(worker.clients.openWindow.mock.calls).toEqual([["/#repository=shop&plan=bfc-1aaa"]]);
  }
  expect(gone.postMessage).not.toHaveBeenCalled();
});
