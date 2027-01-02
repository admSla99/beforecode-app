import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { browser, net, Stream } from "../../../test/browser";
import { act, cleanup, fireEvent, render, screen, within } from "../../../test/render";
import { bfc, calls, firstmate, resetWindow, settle } from "../../../test/window";
import { times, Web } from "./lib/web";
import { deviceName, WebApp } from "./views/WebApp";

// Issue #68: the page in the browser of a paired device.
const [shop, web] = ["C:/work/shop", "C:/work/web"];
const normal = { ...times };

beforeEach(() => {
  resetWindow();
  browser();
  Object.assign(times, { grace: 0, again: 5 });
  bfc.repositories = [shop, web];
});
afterEach(() => {
  cleanup(); // before the browser is gone
  Object.assign(times, normal);
  vi.unstubAllGlobals();
  history.replaceState(null, "", "/");
});

const wait = (ms = 20) => act(() => new Promise<void>((resolve) => setTimeout(resolve, ms)));
async function open() {
  const page = new Web();
  window.bfc = page.bridge;
  render(WebApp, { web: page });
  await wait();
  await settle();
  return page;
}
const text = () => document.body.textContent!;
const box = () => screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message to the First mate" });
const send = async (words: string) => {
  await fireEvent.input(box(), { target: { value: words } });
  await fireEvent.keyDown(box(), { key: "Enter" });
  await settle();
};
const button = (name: string | RegExp) => screen.getByRole<HTMLButtonElement>("button", { name });
const ran = () => Object.values(calls).reduce((n, call) => n + call.mock.calls.length, 0);

describe("a device that is not paired", () => {
  it("sees only the page to pair, and then all repositories", async () => {
    net.paired = false;
    await open();
    expect(screen.getByRole("heading", { name: "Pair this device" })).toBeTruthy();
    expect(screen.queryByRole("navigation")).toBeNull();
    expect([ran(), Stream.all.length]).toEqual([0, 0]);

    const code = screen.getByRole("textbox", { name: "Code from the computer" });
    await fireEvent.input(screen.getByRole("textbox", { name: "Name of this device" }), { target: { value: "My phone" } });
    await fireEvent.input(code, { target: { value: "WRONG" } });
    await fireEvent.click(button("Pair"));
    expect(screen.getByRole("alert").textContent).toContain("this code is wrong");
    await fireEvent.input(code, { target: { value: net.code } });
    await fireEvent.click(button("Pair"));
    await wait();
    expect(net.pairs).toEqual([{ code: "WRONG", name: "My phone" }, { code: net.code, name: "My phone" }]);
    expect(within(screen.getByRole("navigation", { name: "Plans" })).getAllByRole("button", { name: /^First mate of/ })).toHaveLength(2);
  });

  it("takes the code from the link, which it then leaves", async () => {
    net.paired = false;
    history.replaceState(null, "", `/#code=${net.code}`);
    await open();
    expect(location.hash).toBe("");
    await fireEvent.click(button("Pair"));
    await wait();
    expect(net.pairs).toMatchObject([{ code: net.code }]);
    expect(screen.getByRole("navigation", { name: "Plans" })).toBeTruthy();
  });

  it("names itself", () => {
    expect(deviceName("Mozilla/5.0 (iPhone; CPU iPhone OS 19_0 like Mac OS X)")).toBe("iPhone");
    expect(deviceName("Mozilla/5.0 (Linux; Android 16; Pixel 9)")).toBe("Android phone");
    expect(deviceName("x")).toBe("Device");
  });

  it("is what a revoked one is, with nothing left on the page", async () => {
    await open();
    net.paired = false;
    await act(async () => Stream.last.fail(true));
    await wait();
    expect(screen.getByRole("heading", { name: "Pair this device" })).toBeTruthy();
    expect(text()).not.toContain("Imports");
    const streams = Stream.all.length;
    await wait(50);
    expect(Stream.all.length).toBe(streams);

    // Paired again, it waits for its stream: the app answers no device without one.
    const opens = vi.spyOn(Stream.prototype, "open").mockImplementation(() => {});
    await fireEvent.input(screen.getByRole("textbox", { name: "Code from the computer" }), { target: { value: net.code } });
    await fireEvent.click(button("Pair"));
    await wait();
    expect(screen.queryByRole("navigation")).toBeNull();
    opens.mockRestore();
    await act(async () => Stream.last.open());
    await settle();
    expect(screen.getByRole("navigation", { name: "Plans" })).toBeTruthy();
  });

  it("is seen from a refused call too", async () => {
    await open();
    net.paired = false;
    await send("Hello");
    expect(screen.getByRole("heading", { name: "Pair this device" })).toBeTruthy();
  });
});

describe("a paired device", () => {
  it("talks to the First mate and hears of it", async () => {
    await open();
    expect(calls.SetFocused).toHaveBeenCalled();
    await send("Plan it");
    expect(calls.SendToFirstmate.mock.calls).toEqual([[shop, "Plan it"]]);
    await act(async () => Stream.last.say("firstmate", firstmate("answered", 1, { seq: 1, message: "Plan it", reply: "Planned." })));
    expect(text()).toContain("Planned.");
  });

  it("is not offered what it may not do", async () => {
    await open();
    await fireEvent.click(button("shop"));
    expect(within(screen.getByRole("group", { name: "Repository" })).getAllByRole("button").map((b) => b.textContent)).toEqual(["Sync now"]);
    for (const name of ["Quit", "ChooseRepository", "CloseRepository"] as const) expect(await window.bfc.calls[name](shop)).toMatchObject({ ok: false });
    cleanup();
    bfc.repositories = [];
    await open();
    expect(screen.getByRole("heading", { name: "No repository is in the list" })).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("keeps the repository on its screen for itself", async () => {
    await open();
    await fireEvent.click(button(/^First mate of web/));
    await settle();
    expect(calls.RememberRepository).not.toHaveBeenCalled();
    cleanup();
    await open();
    expect(button(/^First mate of web/).getAttribute("aria-current")).toBe("page");
    cleanup();
    bfc.repositories = [shop];
    await open(); // it is gone from the list
    expect(calls.Plans).toHaveBeenLastCalledWith(shop);
  });

  it("opens links and copies in its browser", async () => {
    await open();
    const opened = { opener: window as unknown };
    const openWindow = vi.spyOn(window, "open").mockReturnValue(opened as Window);
    const writeText = vi.fn(async () => {});
    vi.stubGlobal("navigator", { userAgent: "", clipboard: { writeText } });
    expect(await window.bfc.calls.OpenURL("https://example.com/")).toMatchObject({ ok: true });
    expect(opened.opener).toBeNull();
    await window.bfc.calls.OpenURL("javascript:alert(1)");
    expect(openWindow.mock.calls).toEqual([["https://example.com/", "_blank"]]);
    openWindow.mockReturnValue(null);
    expect(await window.bfc.calls.OpenURL("https://example.com/")).toMatchObject({ ok: false });
    openWindow.mockRestore();
    await window.bfc.calls.CopyText("bfc-aaaa");
    expect(writeText).toHaveBeenCalledWith("bfc-aaaa");
    expect([calls.OpenURL.mock.calls, calls.CopyText.mock.calls]).toEqual([[], []]);
  });

  it("follows the list of the window", async () => {
    await open();
    const added = "C:/work/api";
    await act(async () => Stream.last.say("repositories", { repository: added, repositories: [added, shop, web] }));
    await settle();
    const names = () => within(screen.getByRole("navigation", { name: "Plans" })).getAllByRole("button", { name: /^First mate/ }).map((b) => b.textContent!.replace(/\s+/g, " ").trim());
    expect(names()).toEqual(["First mate of api", "First mate of shop", "First mate of web"]);
    await act(async () => Stream.last.say("repositories", { repository: shop, repositories: [added, web] }));
    await settle();
    expect(names()).toEqual(["First mate of api", "First mate of web"]);
    expect(button(/^First mate of web/).getAttribute("aria-current")).toBe("page");
  });
});

describe("without a connection", () => {
  it("says so, keeps what was typed, disables what writes, and is up to date after it", async () => {
    await open();
    await fireEvent.input(box(), { target: { value: "Half a sentence" } });
    net.up = false;
    await act(async () => Stream.last.fail());
    await wait();
    expect(text()).toContain("No connection to BeforeCode");
    expect(button("Send").disabled).toBe(true);
    await fireEvent.keyDown(box(), { key: "Enter" });
    await settle();
    expect(screen.queryByRole("alert")).toBeNull(); // it was not even tried
    expect(box().value).toBe("Half a sentence");
    await fireEvent.click(button("shop"));
    expect(button("Sync now").disabled).toBe(true);

    net.up = true;
    bfc.repositories = [shop]; // changed meanwhile
    bfc.plans = [{ short_id: "bfc-dddd", title: "New one", state: "draft" }];
    bfc.work = { plans: [{ short_id: "bfc-dddd", title: "New one", state: "draft" }] };
    calls.OpenRepository.mockClear();
    await act(async () => Stream.last.open());
    await settle();
    expect(text()).not.toContain("No connection");
    expect(button("Send").disabled).toBe(false);
    expect(box().value).toBe("Half a sentence");
    expect(button("New one")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^First mate of web/ })).toBeNull();
    expect(calls.OpenRepository.mock.calls).toEqual([[shop]]);
    expect(calls.SendToFirstmate).not.toHaveBeenCalled();
  });

  it("says nothing of a gap that ends at once", async () => {
    times.grace = 1000;
    await open();
    await act(async () => Stream.last.fail());
    await wait();
    expect(text()).not.toContain("No connection");
    await act(async () => Stream.last.open());
  });

  it("tries again after Tailscale did not reach the app", async () => {
    await open();
    net.up = false;
    await act(async () => Stream.last.fail(true));
    await wait(30);
    expect(text()).toContain("No connection");
    net.up = true;
    await wait(50);
    expect(text()).not.toContain("No connection");
  });

  it("starts when the app is there", async () => {
    net.up = false;
    await open();
    expect(text()).toContain("No connection");
    net.up = true;
    await wait(50);
    expect(screen.getByRole("navigation", { name: "Plans" })).toBeTruthy();
  });

  it("does not send a message twice whose answer got lost", async () => {
    await open();
    net.lose = "SendToFirstmate";
    await send("Plan it");
    await wait(50);
    expect(calls.SendToFirstmate).toHaveBeenCalledOnce();
    expect(screen.getByRole("alert").textContent).toContain("look whether it arrived");
    expect(box().value).toBe("Plan it");
  });

  it("connects anew when it comes back to the front, or hears nothing for long", async () => {
    await open();
    const state = vi.spyOn(document, "visibilityState", "get");
    const turn = (to: "hidden" | "visible") => act(async () => (state.mockReturnValue(to), void document.dispatchEvent(new Event("visibilitychange"))));
    await turn("hidden");
    await turn("visible");
    expect(Stream.all).toHaveLength(1); // only a moment
    times.away = 0;
    calls.Plans.mockClear();
    await turn("hidden");
    await turn("visible");
    await wait();
    expect(Stream.all).toHaveLength(2);
    expect(Stream.all[0].readyState).toBe(2);
    expect(calls.Plans).toHaveBeenCalled();
    state.mockRestore();
    cleanup();

    times.silent = 30;
    await open();
    const before = Stream.all.length;
    await wait(80);
    expect(Stream.all.length).toBeGreaterThan(before);
  });
});
