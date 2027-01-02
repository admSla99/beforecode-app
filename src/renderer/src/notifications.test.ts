import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { browser, net, pushKey, screenIs, Stream } from "../../../test/browser";
import { act, cleanup, fireEvent, render, screen } from "../../../test/render";
import { bfc, calls, resetWindow, settle } from "../../../test/window";
import { narrow } from "./lib/screen";
import { times, Web } from "./lib/web";
import { patience } from "./views/Notifications";
import { WebApp } from "./views/WebApp";

// Issue #75: the notifications of a paired device, and what a tap on one opens.
const [shop, web] = ["C:/work/shop", "C:/work/web"];
const normal = { ...times, patience: patience.ms };
const bytes = (text: string) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0)).buffer;

/** phone is what the browser has: its permission, its subscription, and what the service worker says. */
let phone: { permission: string; answer: string; mine: ReturnType<typeof subscription> | null; asked: unknown[]; says: (data: unknown) => Promise<void> };
function subscription(endpoint: string, key = pushKey) {
  const one = { endpoint, options: { applicationServerKey: bytes(key) }, toJSON: () => ({ endpoint, expirationTime: null, keys: { p256dh: "p", auth: "a" } }), unsubscribe: vi.fn(async () => ((phone.mine = null), true)) };
  return one;
}
function has({ worker = true } = {}) {
  const listeners = new Set<(event: { data: unknown }) => void>();
  phone = { permission: "default", answer: "granted", mine: null, asked: [], says: (data) => act(async () => listeners.forEach((listener) => listener({ data }))) };
  const pushManager = {
    getSubscription: async () => phone.mine,
    subscribe: async (options: unknown) => {
      phone.asked.push(options);
      phone.permission = phone.answer;
      if (phone.answer !== "granted") throw new DOMException("no", "NotAllowedError");
      return (phone.mine = subscription("https://fcm.googleapis.com/a"));
    },
  };
  const container = {
    ready: worker ? Promise.resolve({ pushManager }) : new Promise(() => {}),
    startMessages: () => {},
    addEventListener: (_: string, listener: never) => listeners.add(listener),
    removeEventListener: (_: string, listener: never) => listeners.delete(listener),
  };
  Object.defineProperty(navigator, "serviceWorker", { value: container, configurable: true });
  vi.stubGlobal("PushManager", class {});
  vi.stubGlobal("Notification", { get permission() { return phone.permission; } });
}

beforeEach(() => {
  resetWindow();
  browser();
  has();
  screenIs(narrow);
  Object.assign(times, { grace: 0, again: 5 });
  bfc.repositories = [shop, web];
});
afterEach(() => {
  cleanup(); // before the browser is gone
  patience.ms = normal.patience;
  Object.assign(times, normal);
  for (const name of ["serviceWorker", "standalone", "maxTouchPoints"]) delete (navigator as unknown as Record<string, unknown>)[name];
  delete (document as unknown as Record<string, unknown>).visibilityState;
  vi.unstubAllGlobals();
  history.replaceState(null, "", "/");
  localStorage.clear();
});

const wait = (ms = 20) => act(() => new Promise<void>((resolve) => setTimeout(resolve, ms)));
async function open() {
  const page = new Web();
  window.bfc = page.bridge;
  render(WebApp, { web: page });
  await wait();
  await settle();
}
const button = (name: string | RegExp) => screen.getByRole<HTMLButtonElement>("button", { name });
const menu = async (name = "shop") => {
  await fireEvent.click(button(name));
  await settle();
  return screen.queryByRole("region", { name: "Notifications" });
};
const heading = (name: string) => screen.queryByRole("heading", { name });

describe("notifications", () => {
  it("are asked for by a press and nothing else, and turned off again", async () => {
    await open();
    await menu();
    expect([phone.asked, net.push]).toEqual([[], [{ path: "/push/state", body: { endpoint: "" } }]]);
    await fireEvent.click(button("Turn on notifications"));
    await settle();
    expect(phone.asked).toEqual([{ userVisibleOnly: true, applicationServerKey: pushKey }]);
    expect(net.push.at(-1)).toEqual({ path: "/push/on", body: { endpoint: "https://fcm.googleapis.com/a", p256dh: "p", auth: "a" } });
    const { unsubscribe } = phone.mine!;

    // It is so the next time too.
    cleanup();
    await open();
    await menu();
    await fireEvent.click(button("Turn off notifications"));
    await settle();
    expect(net.push.at(-1)).toEqual({ path: "/push/off", body: null });
    expect(unsubscribe).toHaveBeenCalled();
    expect(button("Turn on notifications").disabled).toBe(false);
    expect(phone.asked).toHaveLength(1);
  });

  it("say that they are off when the app forgot this browser, and take a new key", async () => {
    const old = (phone.mine = subscription("https://fcm.googleapis.com/old", "BBBB"));
    await open();
    await menu();
    await fireEvent.click(button("Turn on notifications"));
    await settle();
    expect(old.unsubscribe).toHaveBeenCalled();
    expect(net.subscribed).toBe("https://fcm.googleapis.com/a");
  });

  it("say what to do when they are blocked", async () => {
    phone.answer = "denied";
    await open();
    const part = await menu();
    await fireEvent.click(button("Turn on notifications"));
    await settle();
    expect(part!.textContent).toContain("blocked for this page");
    expect(screen.queryByRole("button", { name: /notifications/ })).toBeNull();
    expect(net.push.map(({ path }) => path)).toEqual(["/push/state"]);
  });

  it("are only in the app on an iPhone", async () => {
    for (const [name, value] of [["standalone", false], ["maxTouchPoints", 5]] as const) Object.defineProperty(navigator, name, { value, configurable: true });
    await open();
    expect((await menu())!.textContent).toContain("Add to Home Screen");
    expect(screen.queryByRole("button", { name: /notifications/ })).toBeNull();
  });

  it("are not there in a browser or a tab that has none", async () => {
    patience.ms = 20;
    has({ worker: false });
    await open();
    await menu();
    await wait(50);
    expect(screen.getByRole("region", { name: "Notifications" }).textContent).toBe("This browser has no notifications.");
  });

  it("are not offered from 880 px on", async () => {
    screenIs();
    await open();
    expect(await menu()).toBeNull();
    expect(screen.getByRole("group", { name: "Repository" })).toBeTruthy();
  });
});

describe("a tap on a notification", () => {
  it("opens the plan in the page that is there, also of another repository, and the conversation", async () => {
    await open();
    await phone.says({ open: "#repository=web&plan=bfc-bbbb" });
    await wait();
    expect(heading("Imports")).toBeTruthy();
    expect(button("web")).toBeTruthy();
    await phone.says({ open: "#repository=shop" });
    await wait();
    expect(heading("Imports")).toBeNull();
    expect(button("shop")).toBeTruthy();
    const { length } = calls.Plan.mock.calls;
    for (const data of [null, {}, { open: 1 }, { open: "" }, { open: "#repository=gone&plan=bfc-bbbb" }]) await phone.says(data);
    await wait();
    expect(calls.Plan.mock.calls.length).toBe(length);
  });

  it("opens the plan in a new page, and leaves the address clean", async () => {
    history.replaceState(null, "", "/#repository=web&plan=bfc-bbbb");
    await open();
    expect(heading("Imports")).toBeTruthy();
    expect(location.hash).toBe("");
    expect(calls.ShowPlan).toHaveBeenCalledWith(web, "bfc-bbbb");
  });

  it("opens the plan when the connection of a phone that woke up is back, but not after the developer went elsewhere", async () => {
    await open();
    const back = async () => {
      net.up = true;
      await act(async () => Stream.last.fail());
      await act(async () => Stream.last.open());
      await wait(40);
    };
    net.up = false;
    await phone.says({ open: "#repository=shop&plan=bfc-bbbb" });
    await wait();
    expect(heading("Imports")).toBeNull();
    await back();
    expect(heading("Imports")).toBeTruthy();

    await fireEvent.click(button(/^Repositories and plans/));
    await fireEvent.click(button(/^First mate of shop/));
    await wait();
    net.up = false;
    await phone.says({ open: "#repository=shop&plan=bfc-bbbb" });
    await wait();
    await fireEvent.click(button(/^Repositories and plans/));
    await fireEvent.click(button(/^First mate of shop/));
    await back();
    expect(heading("Imports")).toBeNull();
  });
});

describe("a page in front", () => {
  const turn = async (to: string) => {
    Object.defineProperty(document, "visibilityState", { value: to, configurable: true });
    await act(async () => void document.dispatchEvent(new Event("visibilitychange")));
    await settle();
  };

  it("says so again and again, until the phone is locked", async () => {
    times.front = 30;
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    await open();
    await wait(100);
    expect(calls.SetFocused.mock.calls.length).toBeGreaterThanOrEqual(3);
    expect(calls.SetFocused.mock.calls.every(([on]) => on)).toBe(true);
    await turn("hidden");
    expect(calls.SetFocused).toHaveBeenLastCalledWith(false);
    const { length } = calls.SetFocused.mock.calls;
    await wait(100);
    expect(calls.SetFocused.mock.calls.length).toBe(length);
    await turn("visible");
    expect(calls.SetFocused).toHaveBeenLastCalledWith(true);
  });
});
