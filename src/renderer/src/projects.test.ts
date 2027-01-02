import { beforeEach, describe, expect, it } from "vitest";
import { ada, ben, bfc, calls, emit, firstmate, resetWindow, settle, showApp, synced } from "../../../test/window";
import { cleanup, fireEvent, screen, within } from "../../../test/render";
import * as decode from "../../../test/decode";

// Issue #76: several projects side by side in one window. Both have a plan with the same Short ID.
const [shop, web, api] = ["C:/work/shop", "C:/work/web", "C:/work/api"];
const webPlans = [{ short_id: "bfc-aaaa", title: "Login", state: "draft" }, { short_id: "bfc-cccc", title: "Colors", state: "in-review" }];
const question = { short_id: "bfc-aaaa", title: "Login", body: "Which?", author: ben, options: [], recommended: null };
let inboxes: Record<string, object>;

beforeEach(() => {
  resetWindow();
  inboxes = {};
  bfc.repositories = [shop, web];
  const plansOf = (dir: string) => (dir === shop ? bfc.plans : webPlans);
  calls.Plans.mockImplementation(((dir: string) => decode.plans(plansOf(dir))) as never);
  calls.Inbox.mockImplementation(((dir: string) => decode.inbox({ identity: ada, ...inboxes[dir] })) as never);
  let seq = 0;
  calls.Work.mockImplementation(((dir: string) => decode.work({ repository: dir, seq: ++seq, viewer: ada, ...(dir === shop ? bfc.work : { plans: webPlans }) })) as never);
  calls.Plan.mockImplementation(((dir: string, id: string) => decode.planDetail({ author: ben, viewer: ada, intent: "## Problem\n", plan: "## Context\n\nText\n", ...plansOf(dir).find((p) => (p as { short_id: string }).short_id === id) })) as never);
});

const list = () => screen.getByRole("navigation", { name: "Plans" });
const project = (name: string) => within(within(list()).getByRole("region", { name }));
const head = (name: string) => within(list()).getByRole("button", { name: new RegExp(`^First mate of ${name}`) });
const fold = (name: string) => within(list()).getByRole("button", { name: `Plans of ${name}` });
const box = () => screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message to the First mate" });
const click = (element: Element) => fireEvent.click(element);
const type = (element: Element, value: string) => fireEvent.input(element, { target: { value } });
const words = (element: Element) => element.textContent!.replace(/\s+/g, " ").trim();
const menu = (name: string) => screen.getByRole("button", { name });

describe("the list of repositories", () => {
  it("has each one with its plans, and marks what is open", async () => {
    await showApp();
    expect(head("shop").getAttribute("aria-current")).toBe("page");
    expect(project("shop").getAllByRole("region").map((g) => g.getAttribute("aria-label"))).toEqual(["Working", "Waits for others"]);
    expect(project("web").getAllByRole("region").map((g) => g.getAttribute("aria-label"))).toEqual(["Waits for others", "Drafts"]);
    expect(calls.OpenRepository.mock.calls).toEqual([[shop]]);
    expect(calls.FollowRepository.mock.calls).toEqual([[web]]);

    await click(project("web").getByRole("button", { name: "Login" }));
    await screen.findByRole("heading", { name: "Login" });
    expect(calls.OpenRepository).toHaveBeenLastCalledWith(web);
    expect(calls.RememberRepository).toHaveBeenLastCalledWith(web);
    expect(within(list()).getAllByRole("button").filter((b) => b.hasAttribute("aria-current")).map(words)).toEqual(["Login"]);
    await click(head("shop"));
    expect(screen.queryByRole("heading", { name: "Login" })).toBeNull();
    expect(head("shop").getAttribute("aria-current")).toBe("page");
  });

  it("says how many things wait and that something works, also when it is folded, which is kept", async () => {
    inboxes[web] = { questions: [{ ...question, id: "01A" }], submits: [{ short_id: "bfc-aaaa", title: "Login" }], reviews: [{ short_id: "bfc-cccc", title: "Colors" }] };
    await showApp();
    expect(words(head("web"))).toBe("First mate of web 2 things wait for you"); // the Question, and the review
    await click(fold("web"));
    expect(fold("web").getAttribute("aria-expanded")).toBe("false");
    expect(project("web").queryByRole("button", { name: /Login/ })).toBeNull();
    await emit("firstmate", firstmate("started", 7, { repository: web, message: "Go" }));
    expect(words(head("web"))).toBe("First mate of web works 2 things wait for you");
    expect(words(head("shop"))).toBe("First mate of shop");

    cleanup();
    await showApp();
    expect([fold("web"), fold("shop")].map((b) => b.getAttribute("aria-expanded"))).toEqual(["false", "true"]);
    await click(fold("web"));
    expect(project("web").getByRole("button", { name: /Login/ })).toBeTruthy();
  });

  it("marks a folded repository for its open plan", async () => {
    await showApp();
    await click(project("web").getByRole("button", { name: "Login" }));
    await settle();
    expect(head("web").hasAttribute("aria-current")).toBe(false);
    await click(fold("web"));
    expect(head("web").getAttribute("aria-current")).toBe("true");
  });

  it("names the folder above for two of the same name, and has no limit of 5", async () => {
    bfc.repositories = [shop, "D:\\old\\shop", ...["a", "b", "c", "d", "e"].map((n) => `/home/${n}`)];
    await showApp();
    expect(within(list()).getAllByRole("button", { name: /^First mate of/ }).map(words)).toEqual(["work/shop", "old/shop", "a", "b", "c", "d", "e"].map((n) => `First mate of ${n}`));
  });

  it("says in its place why one did not open, and tries again with a click", async () => {
    bfc.repositories = [shop, web, api];
    const plans = calls.Plans.getMockImplementation()!;
    let gone = true;
    calls.Plans.mockImplementation(((dir: string) => (dir === api && gone ? Promise.reject(new Error("api is not there any more")) : (plans as (dir: string) => unknown)(dir))) as never);
    const work = calls.Work.getMockImplementation() as (dir: string) => unknown;
    calls.Work.mockImplementation(((dir: string) => (dir === api && gone ? Promise.reject(new Error("api is not there any more")) : work(dir))) as never);
    await showApp();
    expect(words(head("api"))).toBe("First mate of api Did not open");
    expect(project("api").getByRole("alert").textContent).toBe("api is not there any more");
    expect(project("web").getByRole("button", { name: "Login" })).toBeTruthy();
    expect(box()).toBeTruthy();
    gone = false;
    await click(head("api"));
    await settle();
    expect(words(head("api"))).toBe("First mate of api");
    expect(project("api").getByRole("button", { name: "Login" })).toBeTruthy();
  });
});

describe("another repository", () => {
  it("shows at once, and the first one is as it was left", async () => {
    await showApp();
    await click(project("shop").getByRole("button", { name: "Imports" }));
    await settle();
    await type(box(), "for the shop");
    await type(screen.getByRole("textbox", { name: "Comment" }), "a comment");
    calls.Plans.mockImplementation(() => new Promise(() => {})); // it is slow now
    await click(head("web"));
    expect(screen.queryByText("Loading repository…")).toBeNull();
    expect(box().value).toBe("");
    await type(box(), "for the web");
    await click(project("shop").getByRole("button", { name: "Imports" }));
    await settle();
    expect(screen.getByRole("heading", { name: "Imports" })).toBeTruthy();
    expect([box().value, screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Comment" }).value]).toEqual(["for the shop", "a comment"]);
    await click(head("web"));
    expect(box().value).toBe("for the web");
    // The app knows which plan is open in the repository that is back.
    expect(calls.ShowPlan).toHaveBeenCalledWith(shop, "bfc-bbbb");
  });

  it("goes on while it is not shown, with its turns and its answers of Claude", async () => {
    await showApp();
    await click(project("web").getByRole("button", { name: "Login" }));
    await settle();
    await click(head("shop"));
    await emit("turn", { repository: web, plan: "bfc-aaaa", question: "01Q", kind: "started", text: "", error: "" });
    await emit("firstmate", firstmate("answered", 3, { repository: web, message: "Go", reply: "Done for the web." }));
    await emit("work", { repository: web, seq: 1e6, viewer: ada, plans: [{ short_id: "bfc-aaaa", title: "Login", state: "in-progress", phase: null, tasks: [], steps: [] }] });
    expect(screen.queryByText("Done for the web.")).toBeNull();
    expect(words(head("web"))).toContain("works");
    expect(project("web").getAllByRole("region")[0].getAttribute("aria-label")).toBe("Working");
    expect(calls.ShowPlan).not.toHaveBeenCalledWith(web, "");
    await click(project("web").getByRole("button", { name: "Login" }));
    expect(screen.getAllByTitle(/Claude is answering/).length).toBeGreaterThan(0);
    await click(head("web"));
    expect(await screen.findByText("Done for the web.")).toBeTruthy();
  });

  it("does not get a message or an answer that was given before it was shown", async () => {
    inboxes[shop] = { questions: [{ ...question, id: "01A", short_id: "bfc-bbbb" }] };
    await showApp();
    let sent = () => {};
    calls.SendToFirstmate.mockImplementation(() => new Promise<void>((r) => (sent = r)));
    await type(box(), "for the shop");
    await fireEvent.keyDown(box(), { key: "Enter" });
    let answered = () => {};
    calls.AnswerQuestion.mockImplementation(() => new Promise<void>((r) => (answered = r)));
    await type(screen.getByRole("textbox", { name: /answer/i }), "This one");
    await click(screen.getByRole("button", { name: /^(Answer|Send answer|Reply)$/ }));
    await click(project("web").getByRole("button", { name: "Login" }));
    await settle();
    calls.Inbox.mockClear();
    sent();
    answered();
    await settle();
    expect(calls.SendToFirstmate.mock.calls).toEqual([[shop, "for the shop"]]);
    expect(calls.AnswerQuestion.mock.calls).toEqual([[shop, "01A", "This one"]]);
    expect(calls.Inbox.mock.calls).toEqual([[shop]]); // it reads the one that changed
    expect(screen.getByRole("heading", { name: "Login" })).toBeTruthy();
    expect(calls.ShowPlan).toHaveBeenLastCalledWith(web, "bfc-aaaa");
  });

  it("keeps its plan open when a message that was sent from a plan arrives late", async () => {
    await showApp();
    await click(project("shop").getByRole("button", { name: "Imports" }));
    await settle();
    let sent = () => {};
    calls.SendToFirstmate.mockImplementation(() => new Promise<void>((r) => (sent = r)));
    await type(box(), "for the shop");
    await fireEvent.keyDown(box(), { key: "Enter" });
    await click(project("web").getByRole("button", { name: "Login" }));
    await settle();
    sent();
    await settle();
    expect(screen.getByRole("heading", { name: "Login" })).toBeTruthy();
    // The app would take it for leaving the plan on the screen.
    expect(calls.ShowPlan).toHaveBeenLastCalledWith(web, "bfc-aaaa");
  });
});

describe("the search", () => {
  it("finds the plans of all repositories and says which one each is of", async () => {
    await showApp();
    const field = screen.getByRole("searchbox", { name: "Find a plan" });
    await type(field, "aaaa");
    expect(within(list()).getAllByRole("button").map(words)).toEqual(["Exports shop In progress", "Login web Draft"]);
    await type(field, "login");
    await fireEvent.keyDown(field, { key: "Enter" });
    expect(await screen.findByRole("heading", { name: "Login" })).toBeTruthy();
    expect(calls.Plan).toHaveBeenLastCalledWith(web, "bfc-aaaa");
  });
});

describe("removing from the list", () => {
  const remove = async (name: string) => {
    await click(menu(name));
    await click(screen.getByRole("button", { name: "Remove from the list" }));
  };

  it("shows the next one, and the last one leaves the start", async () => {
    await showApp();
    await remove("shop");
    await settle();
    expect(calls.CloseRepository.mock.calls).toEqual([[shop]]);
    expect(menu("web")).toBeTruthy();
    // The only one has no name in the list, as before.
    expect(within(list()).getByRole("button", { name: "First mate" })).toBeTruthy();
    await emit("sync", synced({ repository: shop, changed: true }));
    await remove("web");
    await settle();
    expect(screen.getByRole("heading", { name: "Open a repository to begin" })).toBeTruthy();
  });

  it("says first that something works there", async () => {
    await showApp();
    await emit("firstmate", firstmate("started", 1));
    await remove("shop");
    expect(screen.getByRole("alertdialog").textContent).toContain("Something works in this repository. It goes on");
    expect(calls.CloseRepository).not.toHaveBeenCalled();
    await click(screen.getByRole("button", { name: "Cancel" }));
    expect(menu("shop")).toBeTruthy();
    await remove("shop");
    await click(screen.getByRole("button", { name: "Remove" }));
    expect(calls.CloseRepository).toHaveBeenCalledWith(shop);
  });
});
