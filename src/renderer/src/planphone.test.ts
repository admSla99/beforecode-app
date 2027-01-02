import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { browser, screenIs, Stream } from "../../../test/browser";
import { act, cleanup, fireEvent, render, screen, within } from "../../../test/render";
import * as decode from "../../../test/decode";
import { ada, ben, bfc, calls, resetWindow, settle } from "../../../test/window";
import { followKeyboard, narrow, touch } from "./lib/screen";
import { Web } from "./lib/web";
import { WebApp } from "./views/WebApp";

// Issue #71: the page of a plan and the session of a crewmate on a phone.
const shop = "C:/work/shop";
const plan = "## Context\n\nCards fail.\n\n## Acceptance criteria\n\n- AC-1: It pays.\n";
const refs = [{ label: "## Context", ref: "plan.md#context" }, { label: "AC-1", ref: "plan.md#AC-1" }];

beforeEach(() => {
  resetWindow();
  browser();
  screenIs(narrow, touch);
  history.replaceState(null, "", "/");
  bfc.detail = { plan, intent: "## Problem\n", refs, acceptance_criteria: ["AC-1"], actions: [{ name: "approve", allowed: true, reason: "" }], messages: [{ id: "01", body: "Why cards?", author: ben, ref: "plan.md#context", at: "2027-01-01T10:00:00Z" }] };
});
afterEach(() => {
  cleanup(); // before the browser is gone
  vi.unstubAllGlobals();
});

const wait = (ms = 20) => act(() => new Promise<void>((resolve) => setTimeout(resolve, ms)));
const click = async (element: Element) => {
  await fireEvent.click(element);
  await wait();
};
const back = async () => {
  history.back();
  await wait();
};
const button = (name: string | RegExp) => screen.getByRole<HTMLButtonElement>("button", { name });
const field = (name: string) => screen.queryByRole<HTMLTextAreaElement>("textbox", { name });
const part = (name: RegExp) => within(screen.getByRole("tablist", { name: "Parts of the page" })).getByRole("tab", { name });
const discussion = () => screen.queryByRole("region", { name: "Discussion" });
const outline = () => screen.queryByRole("navigation", { name: "Outline" });
const article = () => document.querySelector("article")!;
/** read says whether the document is the part on the screen. */
const read = () => !article().closest("[inert]");

async function open() {
  const page = new Web();
  window.bfc = page.bridge;
  render(WebApp, { web: page });
  await wait();
  await settle();
}
async function openPlan() {
  await open();
  await click(button(/^Repositories and plans/));
  await click(within(screen.getByRole("navigation", { name: "Plans" })).getByRole("button", { name: /^Imports/ }));
}

describe("the page of a plan on a phone", () => {
  it("has the document, the outline and the Discussion one tap away, and keeps the place", async () => {
    await openPlan();
    expect([read(), outline(), discussion()]).toEqual([true, null, null]);
    const scroller = article().parentElement!;
    scroller.scrollTop = 300;
    await click(part(/^Discussion/));
    expect(discussion()!.textContent).toContain("Why cards?");
    expect([read(), outline()]).toEqual([false, null]);
    scroller.scrollTop = 120; // the page got higher and its end is nearer
    await click(part(/^Outline/));
    expect([read(), !!outline(), discussion()]).toEqual([false, true, null]);
    await click(part(/^Document/));
    expect([read(), outline(), scroller.scrollTop]).toEqual([true, null, 300]);
  });

  it("goes to the document from the outline, a Message and the other document", async () => {
    await openPlan();
    const shown = vi.fn();
    Element.prototype.scrollIntoView = shown;
    await click(part(/^Outline/));
    await click(within(outline()!).getByText("Context"));
    expect(read()).toBe(true);
    expect(shown.mock.contexts.at(-1)).toBe(article().querySelector("#context"));
    await click(part(/^Discussion/));
    await click(within(discussion()!).getByTitle("Show in the document"));
    expect(read()).toBe(true);
    await click(part(/^Outline/));
    await click(screen.getByRole("tab", { name: "Intent" }));
    expect(read()).toBe(true);
    expect(article().textContent).toContain("Problem");
  });

  it("has the Gate in a part of its own, which goes when it is taken", async () => {
    await openPlan();
    expect(screen.queryByRole("form", { name: "Approve this plan" })).toBeNull();
    await click(part(/^Approve/));
    expect(read()).toBe(false);
    calls.Approve.mockImplementation((() => void (bfc.detail = { ...bfc.detail, actions: [] })) as never);
    await click(within(screen.getByRole("form", { name: "Approve this plan" })).getByRole("button", { name: "Approve" }));
    expect(calls.Approve).toHaveBeenCalledOnce();
    expect(read()).toBe(true);
    expect(within(screen.getByRole("tablist", { name: "Parts of the page" })).queryByRole("tab", { name: "Approve" })).toBeNull();
  });

  it("comments on a section and asks Claude about it, without the keyboard by itself", async () => {
    await openPlan();
    const more = () => within(article().querySelector<HTMLElement>("#AC-1")!).getByRole("button", { name: "Comment or ask Claude" });
    expect(more().getAttribute("aria-expanded")).toBe("false");
    await click(more());
    expect(more().getAttribute("aria-expanded")).toBe("true");
    await click(article().querySelector("[data-ask-ref='plan.md#AC-1']")!);
    expect(read()).toBe(false);
    expect(screen.getByRole("group", { name: "Ask Claude" }).textContent).toContain("AC-1");
    expect(document.activeElement).not.toBe(field("Your question to Claude"));
    await click(part(/^Document/));
    await click(article().querySelector("[data-comment-ref='plan.md#AC-1']")!);
    expect(field("Your question to Claude")).toBeNull(); // it would be in the place of the comment
    await fireEvent.input(field("Comment")!, { target: { value: "How?" } });
    await click(within(discussion()!).getByRole("button", { name: "Comment" }));
    expect(calls.Comment.mock.calls[0]).toEqual([shop, "bfc-bbbb", "plan.md#AC-1", "How?"]);
  });

  it("edits a draft, keeps what was typed in another part, and says at the Gate what is not saved", async () => {
    bfc.plans[1] = { short_id: "bfc-bbbb", title: "Imports", state: "draft" };
    bfc.detail = { ...bfc.detail, author: ada, actions: [{ name: "edit", allowed: true, reason: "" }, { name: "submit", allowed: true, reason: "" }] };
    await openPlan();
    await click(button("Edit the Plan document"));
    expect(document.activeElement).not.toBe(field("Plan document"));
    await fireEvent.input(field("Plan document")!, { target: { value: "## New\n" } });
    await click(part(/^Submit/));
    expect(screen.getByRole("note").textContent).toContain("Not saved yet: Plan document");
    expect(screen.queryByRole("form", { name: "Submit this plan for review" })).toBeNull();
    await click(part(/^Document/));
    expect(field("Plan document")!.value).toBe("## New\n");
    await click(button("Cancel"));
    await click(part(/^Submit/));
    await click(button("Submit"));
    expect(calls.Submit).toHaveBeenCalledOnce();
  });

  it("is in one piece in a wide browser", async () => {
    const turn = screenIs(narrow);
    await openPlan();
    await act(async () => turn());
    expect(screen.queryByRole("tablist", { name: "Parts of the page" })).toBeNull();
    expect([read(), !!outline(), !!discussion()]).toEqual([true, true, true]);
    expect(screen.queryByRole("button", { name: "Comment or ask Claude" })).toBeNull();
    expect(screen.getByRole("form", { name: "Approve this plan" })).toBeTruthy();
  });
});

describe("the session of a crewmate on a phone", () => {
  const crewmate = { id: "C-1", short_id: "bfc-aaaa", task: "T-1", text: "Do it.", state: "working", stopped_by: "" };
  const sheet = () => screen.queryByRole("dialog");
  async function openSheet() {
    calls.CrewLog.mockImplementation((() => ({ id: "", entries: [], unread: [], next: 0 })) as never);
    await act(async () => Stream.last.say("crew", decode.crew({ repository: shop, crewmates: [crewmate] })));
    await settle();
    const crew = screen.getByRole("region", { name: "Crewmates" });
    if (!within(crew).queryByTitle("Do it.")) await click(within(crew).getAllByRole("button")[0]);
    await click(within(crew).getByTitle("Do it."));
  }

  it("closes with back, and then the plan below it", async () => {
    await openPlan();
    await openSheet();
    expect(sheet()!.getAttribute("aria-modal")).toBe("true");
    await back();
    expect(sheet()).toBeNull();
    expect(read()).toBe(true);
    expect(document.activeElement!.matches("textarea")).toBe(false);
    await back();
    expect(document.querySelector("article[aria-label=Document]")).toBeNull();
    expect((history.state as { depth?: number } | null)?.depth ?? 0).toBe(0);
  });

  it("leaves no step behind when it is closed in the page, and brings no keyboard", async () => {
    await open();
    const box = field("Message to the First mate")!;
    await openSheet();
    await back();
    box.focus(); // Safari leaves the focus there when a button is touched
    await fireEvent.click(screen.getByTitle("Do it."));
    await wait();
    await click(button("Close"));
    expect(sheet()).toBeNull();
    expect(document.activeElement).not.toBe(box);
    expect((history.state as { depth?: number } | null)?.depth ?? 0).toBe(0);
  });

  it("breaks the line with Enter, sends with the button, and stops without the keyboard", async () => {
    await open();
    await openSheet();
    const words = field("Message to this crewmate")!;
    await fireEvent.input(words, { target: { value: "Use tabs" } });
    await fireEvent.keyDown(words, { key: "Enter" });
    expect(calls.SteerCrewmate).not.toHaveBeenCalled();
    calls.SteerCrewmate.mockImplementation((() => ({ words: "w", state: "waiting" })) as never);
    await click(button("Send to this crewmate"));
    expect(calls.SteerCrewmate.mock.calls[0]).toEqual([shop, "C-1", "Use tabs"]);
    words.blur();
    await click(within(sheet()!).getByRole("button", { name: "Stop" }));
    expect(calls.StopCrewmate).toHaveBeenCalledOnce();
    expect(document.activeElement).not.toBe(words);
  });
});

describe("the keyboard and a form", () => {
  const style = document.documentElement.style;
  let form: HTMLFormElement, text: HTMLTextAreaElement, send: HTMLButtonElement, stop: () => void;
  beforeEach(() => {
    vi.stubGlobal("visualViewport", Object.assign(new EventTarget(), { height: 400, offsetTop: 0, scale: 1 }));
    vi.stubGlobal("scrollTo", vi.fn());
    vi.spyOn(document.documentElement, "clientHeight", "get").mockReturnValue(740);
    form = document.createElement("form");
    form.innerHTML = "<textarea></textarea><button>Send</button>";
    form.onsubmit = (e) => e.preventDefault();
    [text, send] = [form.querySelector("textarea")!, form.querySelector("button")!];
    document.body.append(form);
    stop = followKeyboard();
    text.focus();
  });
  afterEach(() => {
    stop();
    form.remove();
    vi.restoreAllMocks();
  });
  const press = (on: Element) => on.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));

  it("keeps the focus while a button of the form is pressed, and leaves the field when it is sent", () => {
    expect(style.getPropertyValue("--view-height")).toBe("400px");
    expect(press(send)).toBe(false);
    expect(press(text)).toBe(true);
    form.requestSubmit();
    expect(document.activeElement).not.toBe(text);
    expect(style.getPropertyValue("--view-height")).toBe("");
    expect(press(send)).toBe(true);
  });

  it("brings the form above the keyboard when that comes", () => {
    const shown = vi.fn();
    Element.prototype.scrollIntoView = shown;
    const came = () => window.visualViewport!.dispatchEvent(new Event("resize"));
    came();
    expect(shown.mock.contexts).toEqual([form, text]);
    form.requestSubmit();
    came(); // it goes
    expect(shown).toHaveBeenCalledTimes(2);
  });

  it("leaves a mouse alone", () => {
    screenIs();
    expect(press(send)).toBe(true);
    form.requestSubmit();
    expect(document.activeElement).toBe(text);
  });

  // Safari says nothing of a field that goes while it has the focus.
  it("gives the page all of the screen when the field goes with its form", async () => {
    document.addEventListener("focusout", (e) => e.stopImmediatePropagation(), { capture: true, once: true });
    form.remove();
    await wait();
    expect(style.getPropertyValue("--view-height")).toBe("");
  });
});
