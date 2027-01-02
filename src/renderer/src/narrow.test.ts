import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { browser, screenIs, Stream } from "../../../test/browser";
import { act, cleanup, fireEvent, render, screen, within } from "../../../test/render";
import * as decode from "../../../test/decode";
import { ada, ben, bfc, calls, firstmate, resetWindow, settle, showApp } from "../../../test/window";
import { useBack } from "./lib/back";
import { followKeyboard, narrow, touch } from "./lib/screen";
import { Web } from "./lib/web";
import { WebApp } from "./views/WebApp";

// Issue #70: the page on the narrow screen of a phone.
const [shop, web] = ["C:/work/shop", "C:/work/web"];
const question = { short_id: "bfc-aaaa", title: "Exports", body: "Which?", author: ben, options: ["CSV", "JSON"], recommended: "CSV", grill: true };
let inboxes: Record<string, object>;

beforeEach(() => {
  resetWindow();
  browser();
  history.replaceState(null, "", "/");
  bfc.repositories = [shop, web];
  inboxes = { [shop]: { questions: [{ ...question, id: "01" }] }, [web]: { reviews: [{ short_id: "bfc-bbbb", title: "Imports" }] } };
  calls.Inbox.mockImplementation(((dir: string) => decode.inbox({ identity: ada, ...inboxes[dir] })) as never);
});
afterEach(() => {
  cleanup(); // before the browser is gone
  vi.unstubAllGlobals();
});

const wait = (ms = 20) => act(() => new Promise<void>((resolve) => setTimeout(resolve, ms)));
async function open() {
  const page = new Web();
  window.bfc = page.bridge;
  render(WebApp, { web: page });
  await wait();
  await settle();
}
const lister = () => screen.getByRole("button", { name: /^Repositories and plans/ });
const list = () => screen.queryByRole("navigation", { name: "Plans" });
const plan = (name: string) => screen.queryByRole("heading", { name, level: 2 });
const box = () => screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message to the First mate" });
const click = async (element: Element) => {
  await fireEvent.click(element);
  await wait();
};
const row = (name: RegExp) => within(list()!).getAllByRole("button", { name })[0];
/** back is the back of the system. */
const back = async () => {
  history.back();
  await wait();
};
/** depth is how many entries of the history the page has over its first one. */
const depth = () => (history.state as { depth?: number } | null)?.depth ?? 0;

describe("a narrow screen", () => {
  beforeEach(() => void screenIs(narrow));

  it("opens on the conversation, with the list one tap away and what waits everywhere on its button", async () => {
    await open();
    expect(screen.getByRole("region", { name: "For you to decide" }).textContent).toContain("Which?");
    expect(list()).toBeNull();
    expect(screen.getByRole("button", { name: "shop" })).toBeTruthy();
    expect(lister().textContent).toContain("2 things wait for you"); // one in each
    expect(lister().getAttribute("aria-expanded")).toBe("false");

    await click(lister());
    expect(list()).toBeTruthy();
    expect(box().closest("[inert]")).toBeTruthy();
    expect(lister().getAttribute("aria-expanded")).toBe("true");
    await click(lister());
    expect(list()).toBeNull();
    expect(box().closest("[inert]")).toBeNull();
  });

  it("shows what is chosen in the list, and always the name of the repository", async () => {
    await open();
    await click(lister());
    await click(row(/^Imports/));
    expect(list()).toBeNull();
    expect(plan("Imports")).toBeTruthy();
    expect(screen.getByRole("button", { name: "shop" })).toBeTruthy();
    expect(document.activeElement).toBe(lister());
    await click(lister());
    await click(row(/^First mate of web/));
    expect(list()).toBeNull();
    expect(plan("Imports")).toBeNull();
    expect(screen.getByRole("button", { name: "web" })).toBeTruthy();
  });

  it("closes the list with Escape", async () => {
    await open();
    await click(lister());
    await fireEvent.keyDown(lister(), { key: "Escape" });
    expect(list()).toBeNull();
  });

  it("has the line of the crewmates folded at first", async () => {
    const crewmate = decode.crew({ repository: shop, crewmates: [{ id: "C-1", short_id: "bfc-aaaa", task: "T-1", text: "Do it.", state: "working" }] });
    await open();
    await act(async () => Stream.last.say("crew", crewmate));
    await settle();
    const crew = screen.getByRole("region", { name: "Crewmates" });
    expect(within(crew).getAllByRole("button")[0].getAttribute("aria-expanded")).toBe("false");
    await click(within(crew).getAllByRole("button")[0]);
    expect(within(crew).getAllByRole("button")[0].getAttribute("aria-expanded")).toBe("true");
  });

  it("is as before in a wide one, also when it is turned", async () => {
    const turn = screenIs();
    await open();
    expect(list()).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Repositories and plans/ })).toBeNull();
    await fireEvent.input(box(), { target: { value: "Half a" } });
    await act(async () => turn(narrow));
    expect(list()).toBeNull();
    expect(box().value).toBe("Half a");
    await click(lister());
    await act(async () => turn());
    expect(list()).toBeTruthy();
    expect(box().closest("[inert]")).toBeNull();
    expect(box().value).toBe("Half a");
  });
});

describe("the back of the system", () => {
  beforeEach(() => void screenIs(narrow));

  it("closes the list, then goes from a plan to the conversation", async () => {
    await open();
    expect(depth()).toBe(0);
    await click(lister());
    expect(depth()).toBe(1);
    await back();
    expect([list(), depth()]).toEqual([null, 0]);

    await click(lister());
    await click(row(/^Imports/));
    expect(depth()).toBe(1);
    await click(lister());
    expect(depth()).toBe(2);
    await back();
    expect(list()).toBeNull();
    expect(plan("Imports")).toBeTruthy();
    await back();
    expect(plan("Imports")).toBeNull();
    expect(box()).toBeTruthy();
    expect(depth()).toBe(0);
  });

  it("has nothing left to close when that was done in the page", async () => {
    await open();
    await click(lister());
    await click(lister());
    expect(depth()).toBe(0);
    await click(lister());
    await click(row(/^Imports/));
    await click(screen.getByRole("button", { name: "Back to the First mate" }));
    expect(depth()).toBe(0);
    // Fast: closed and opened before the browser went back.
    await click(lister());
    await fireEvent.click(lister());
    await fireEvent.click(lister());
    await wait();
    expect(list()).toBeTruthy();
    expect(depth()).toBe(1);
  });

  it("closes both at once when it goes two steps", async () => {
    await open();
    await click(lister());
    await click(row(/^Imports/));
    await click(lister());
    const made = vi.spyOn(history, "pushState");
    history.go(-2);
    await wait();
    expect(made).not.toHaveBeenCalled(); // the plan closes after the list
    made.mockRestore();
    expect([list(), plan("Imports"), depth()]).toEqual([null, null, 0]);
  });

  it("stops a plan that is still on its way", async () => {
    await open();
    let answer = (_: unknown) => {};
    const was = calls.Plan.getMockImplementation()!;
    calls.Plan.mockImplementation(((...args: never[]) => new Promise((resolve) => (answer = () => resolve(was(...args))))) as never);
    await click(lister());
    await click(row(/^Imports/));
    expect(depth()).toBe(1);
    await back();
    await act(async () => answer(null));
    await wait();
    expect(plan("Imports")).toBeNull();
    expect(depth()).toBe(0);
  });

  it("begins at the conversation after a reload of a plan", async () => {
    history.pushState({ depth: 1 }, "");
    await open();
    expect(depth()).toBe(0);
  });

  it("goes no step too far when two things close one after the other", async () => {
    const Page = ({ depth }: { depth: number }) => (useBack(true, depth, () => {}), null);
    const { rerender } = render(Page, { depth: 2 });
    const went = vi.spyOn(history, "go");
    rerender({ depth: 1 });
    rerender({ depth: 0 });
    await wait();
    expect(went.mock.calls).toEqual([[-1], [-1]]);
    expect(depth()).toBe(0);
    went.mockRestore();
  });

  it("is not touched in the window", async () => {
    resetWindow();
    await showApp();
    await click(lister());
    expect(depth()).toBe(0);
  });
});

describe("a touch keyboard", () => {
  beforeEach(() => void screenIs(narrow, touch));
  const type = (value: string) => fireEvent.input(box(), { target: { value } });
  const button = (name: string) => screen.queryByRole("button", { name });

  it("breaks the line with Enter, and a button sends", async () => {
    await open();
    await type("Plan it");
    expect(await pressEnter()).toBe(true); // left to the text box
    expect(calls.SendToFirstmate).not.toHaveBeenCalled();
    await click(button("Send")!);
    expect(calls.SendToFirstmate.mock.calls).toEqual([[shop, "Plan it"]]);
  });

  it("can send while the First mate works", async () => {
    await open();
    await act(async () => Stream.last.say("firstmate", firstmate("started", 1, { seq: 1, message: "Go" })));
    expect(button("Stop the First mate")).toBeTruthy();
    expect(button("Send")).toBeNull();
    await type("And this");
    await click(button("Send")!);
    expect(calls.SendToFirstmate.mock.calls).toEqual([[shop, "And this"]]);
    await click(button("Stop the First mate")!);
    expect(calls.StopFirstmate).toHaveBeenCalled();
  });

  it("does not come up when the last card is decided", async () => {
    await open();
    calls.AnswerQuestion.mockImplementation((() => void (inboxes[shop] = {})) as never);
    await click(screen.getByRole("button", { name: /^CSV/ }));
    await wait();
    expect(screen.queryByText("Which?")).toBeNull();
    expect(document.activeElement).not.toBe(box());
  });

  /** pressEnter says whether the browser may do with it what it does by itself. */
  async function pressEnter() {
    const event = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true });
    await act(async () => void box().dispatchEvent(event));
    return !event.defaultPrevented;
  }
});

describe("followKeyboard", () => {
  const style = document.documentElement.style;
  const values = () => ["--view-height", "--view-top", "--view-bottom"].map((name) => style.getPropertyValue(name));
  let view: EventTarget & { height: number; offsetTop: number; scale: number };
  const say = (change: object) => void (Object.assign(view, change), view.dispatchEvent(new Event("resize")));
  beforeEach(() => {
    view = Object.assign(new EventTarget(), { height: 740, offsetTop: 0, scale: 1 });
    vi.stubGlobal("visualViewport", view);
    vi.spyOn(document.documentElement, "clientHeight", "get").mockReturnValue(740);
  });
  afterEach(() => vi.restoreAllMocks());

  it("gives the page the part that the keyboard leaves, and all of it again", () => {
    const stop = followKeyboard();
    expect(values()).toEqual(["", "", ""]);
    say({ height: 400, offsetTop: 120 });
    expect(values()).toEqual(["400px", "120px", "0px"]);
    say({ height: 740, offsetTop: 0 });
    expect(values()).toEqual(["", "", ""]);
    say({ height: 400 });
    stop();
    expect(values()).toEqual(["", "", ""]);
    say({ height: 300 });
    expect(values()).toEqual(["", "", ""]);
  });

  describe("with a field", () => {
    const scrollTo = vi.fn();
    let stop: () => void;
    let [first, second] = [document.createElement("input"), document.createElement("textarea")];
    beforeEach(() => {
      scrollTo.mockClear();
      vi.stubGlobal("scrollTo", scrollTo);
      [first, second] = [document.createElement("input"), document.createElement("textarea")];
      document.body.append(first, second);
      stop = followKeyboard();
      first.focus();
      say({ height: 400, offsetTop: 120 });
    });
    afterEach(() => {
      stop();
      first.remove();
      second.remove();
    });

    // Safari says more than a second later that the keyboard is gone.
    it("gives the page all of the screen as soon as the field is left", () => {
      first.blur();
      expect(values()).toEqual(["", "", ""]);
      expect(scrollTo.mock.calls).toEqual([[0, 0]]);
      view.dispatchEvent(new Event("scroll")); // on the way, with the old height
      expect(values()).toEqual(["", "", ""]);
      say({ height: 740, offsetTop: 0 });
      second.focus();
      expect(values()).toEqual(["", "", ""]);
      say({ height: 380, offsetTop: 0 });
      expect(values()).toEqual(["380px", "0px", "0px"]);
    });

    it("keeps its place when another field is touched, or the same one again", () => {
      second.focus();
      expect(values()).toEqual(["400px", "120px", "0px"]);
      expect(scrollTo).not.toHaveBeenCalled();
      second.blur();
      second.focus(); // before the keyboard is gone
      expect(values()).toEqual(["400px", "120px", "0px"]);
    });

    it("leaves the page alone where no keyboard covers it", () => {
      say({ height: 740, offsetTop: 0 });
      first.blur();
      expect(scrollTo).not.toHaveBeenCalled();
    });

    it("hears nothing after its end", () => {
      stop();
      style.setProperty("--view-height", "1px"); // of another one
      first.blur();
      first.focus();
      expect(values()).toEqual(["1px", "", ""]);
      expect(scrollTo).not.toHaveBeenCalled();
      style.removeProperty("--view-height");
    });
  });

  it("takes zooming by hand for no keyboard", () => {
    const stop = followKeyboard();
    say({ height: 370, offsetTop: 200, scale: 2 });
    expect(values()).toEqual(["", "", ""]);
    stop();
  });
});

it("has one width for the code and the styles", () => {
  const css = readFileSync(join(import.meta.dirname, "style.css"), "utf8");
  expect(/@custom-variant phone \(@media (.*)\);/.exec(css)?.[1]).toBe(narrow);
});
