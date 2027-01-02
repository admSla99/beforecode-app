import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, screen, within } from "../../../test/render";
import { bfc, calls, emit, firstmate, resetWindow, settle, showApp } from "../../../test/window";
import { AppStore } from "./lib/app";

// Issue #66: a client that joins in the middle, or comes back after a gap in the events.
const [shop, web] = ["C:/work/shop", "C:/work/web"];
const at = (seconds: number) => new Date(Date.now() + seconds * 1000).toISOString();
const turn = (kind: string, seq: number, over: object = {}) => ({ seq, repository: shop, plan: "bfc-bbbb", question: "01Q", kind, text: "", error: "", missingClaude: false, installURL: "", reply: null, ...over });
/** What the app says of the First mate and of the answer of Claude, for each repository. */
let soFar: Record<string, { seq: number; events: object[] }>;
let answer: { seq: number; events: object[] };

beforeEach(() => {
  resetWindow();
  soFar = {};
  answer = { seq: 0, events: [] };
  calls.FirstmateSoFar.mockImplementation(((dir: string) => soFar[dir] ?? { seq: 0, events: [] }) as never);
  calls.AnswerSoFar.mockImplementation((() => answer) as never);
  bfc.detail = { messages: [{ id: "01Q", author: { name: "Ada", email: "ada@example.com" }, at: at(-60), to: ["ai"], body: "Why?", ref: "" }] };
});

/** open is the app with a way to say that the connection is there again. */
async function open() {
  const start = vi.spyOn(AppStore.prototype, "start");
  await showApp();
  const store = start.mock.contexts[0] as AppStore;
  start.mockRestore();
  return { store, rejoin: async () => (await act(() => store.rejoin()), await settle()) };
}

const log = () => screen.getByRole("log");
const box = () => screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message to the First mate" });
const text = () => document.body.textContent!;
const count = (words: string) => text().split(words).length - 1;
const openPlan = async () => {
  await fireEvent.click(screen.getByRole("button", { name: /^Imports/ }));
  await screen.findByRole("heading", { name: "Imports" });
  await settle();
};

describe("a client that joins", () => {
  it("sees what runs and waits, in each repository, without an event", async () => {
    bfc.repositories = [shop, web];
    soFar[shop] = { seq: 9, events: [firstmate("started", 1, { seq: 5, message: "Plan it" }), firstmate("queued", 3, { seq: 9, message: "Then that" })] };
    soFar[web] = { seq: 9, events: [firstmate("started", 2, { seq: 7, repository: web, message: "Elsewhere" })] };
    calls.FirstmateDecisions.mockImplementation(((dir: string) => (dir === web ? [{ id: 1, gate: "close", plan: "01P", short_id: "bfc-aaaa", title: "Exports", words: "Close it" }] : [])) as never);
    await open();
    expect(text()).toContain("First mate is working…");
    expect(within(log()).getByText("Plan it")).toBeTruthy();
    expect(text()).toContain("Then that");
    const list = screen.getByRole("navigation", { name: "Plans" });
    expect(within(list).getByRole("button", { name: /^First mate of web/ }).textContent).toMatch(/works.*1 thing waits for you/);
  });

  it("shows a message that ended, and is in the log too, once", async () => {
    bfc.log = [{ at: at(-5), message: "Plan it", reply: "Planned." }];
    soFar[shop] = { seq: 4, events: [firstmate("answered", 1, { seq: 4, at: at(-6), message: "Plan it", reply: "Planned." })] };
    await open();
    expect([count("Plan it"), count("Planned.")]).toEqual([1, 1]);
  });

  it("sees a running answer of Claude with its text so far, and what follows", async () => {
    answer = { seq: 3, events: [turn("started", 1), turn("text", 2, { text: "Reading." }), turn("text", 3, { text: "Writing." })] };
    await open();
    await openPlan();
    await emit("turn", turn("text", 3, { text: "Writing." })); // it was in the answer
    await emit("turn", turn("text", 4, { text: "Done soon." }));
    expect([count("Reading."), count("Writing."), count("Done soon.")]).toEqual([1, 1, 1]);
  });

  it("does not show an answer that failed before the plan was opened", async () => {
    answer = { seq: 2, events: [turn("started", 1), turn("failed", 2, { error: "rate limited" })] };
    await open();
    await openPlan();
    expect(text()).not.toContain("rate limited");
  });
});

describe("a client that comes back", () => {
  it("has nothing at work that ended meanwhile, and nothing twice", async () => {
    await open().then(async ({ rejoin }) => {
      await emit("firstmate", firstmate("queued", 1, { seq: 1, message: "Plan it" }));
      await emit("firstmate", firstmate("started", 1, { seq: 2, at: at(-6), message: "Plan it" }));
      await emit("firstmate", firstmate("started", 2, { seq: 3, wake: true }));
      expect(text()).toContain("First mate is working…");
      // The wake said nothing, and another client wrote.
      bfc.log = [{ at: at(-5), message: "Plan it", reply: "Planned." }];
      soFar[shop] = { seq: 9, events: [firstmate("answered", 1, { seq: 6, at: at(-6), message: "Plan it", reply: "Planned." }), firstmate("queued", 3, { seq: 9, message: "From the desk" })] };
      await rejoin();
      expect(text()).not.toContain("First mate is working…");
      expect([count("Plan it"), count("Planned."), count("From the desk")]).toEqual([1, 1, 1]);
      await emit("firstmate", firstmate("started", 1, { seq: 5, message: "Plan it" })); // late
      expect(text()).not.toContain("First mate is working…");
      await emit("firstmate", firstmate("started", 3, { seq: 10, message: "From the desk" }));
      expect(count("From the desk")).toBe(1);
      expect(text()).toContain("First mate is working…");
    });
  });

  it("says once more what it shows, and keeps the plan and what was typed", async () => {
    const { store, rejoin } = await open();
    await fireEvent.input(box(), { target: { value: "Half a sentence" } });
    store.setFocused(false);
    for (const name of ["OpenRepository", "ShowPlan", "SetFocused"] as const) calls[name].mockClear();
    await rejoin();
    expect(box().value).toBe("Half a sentence");
    expect(calls.SetFocused.mock.calls).toEqual([[false]]);
    expect(calls.OpenRepository.mock.calls).toEqual([[shop]]);
    expect(calls.ShowPlan).not.toHaveBeenCalled();

    await openPlan();
    const edit = { text: "# New", before: "# Old" };
    await act(async () => store.project(shop)!.edit("plan", edit as never));
    calls.ShowPlan.mockClear();
    await rejoin();
    expect(calls.ShowPlan.mock.calls).toEqual([[shop, "bfc-bbbb"]]);
    expect(store.project(shop)!.state.current?.short_id).toBe("bfc-bbbb");
    expect(Object.values(store.project(shop)!.state.edits)).toEqual([edit]);
  });

  it("sees how an answer of Claude ended, or why it failed", async () => {
    const { rejoin } = await open();
    await openPlan();
    await emit("turn", turn("started", 1));
    await emit("turn", turn("text", 2, { text: "Reading." }));
    answer = { seq: 3, events: [turn("started", 1), turn("text", 2, { text: "Reading." }), turn("failed", 3, { error: "rate limited" })] };
    await rejoin();
    expect(count("rate limited")).toBe(1);
    answer = { seq: 8, events: [] }; // it was asked again and answered
    await rejoin();
    expect(text()).not.toContain("rate limited");
    expect(text()).not.toContain("Reading.");
  });

  it("keeps a card that came while the cards were read", async () => {
    const { rejoin, store } = await open();
    const card = { id: 5, gate: "close", plan: "01P", short_id: "bfc-aaaa", title: "Exports", words: "Close it" };
    let say!: (cards: object[]) => void;
    calls.FirstmateDecisions.mockImplementationOnce((() => new Promise((resolve) => (say = resolve))) as never);
    const back = rejoin();
    await settle();
    await emit("decisions", { repository: shop, decisions: [card] });
    say([]);
    await back;
    expect(store.project(shop)!.state.decisions).toEqual([card]);
  });

  it("opens a repository that could not be read before", async () => {
    calls.Prepare.mockRejectedValueOnce(new Error("no connection") as never);
    calls.Plans.mockRejectedValueOnce(new Error("no connection") as never);
    const { rejoin } = await open();
    expect(text()).toContain("no connection");
    await rejoin();
    expect(calls.Prepare).toHaveBeenCalledTimes(2); // its plans may be on the remote
    expect(text()).not.toContain("no connection");
    expect(screen.getByRole("button", { name: /^Imports/ })).toBeTruthy();
  });
});
