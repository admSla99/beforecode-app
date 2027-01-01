import { beforeEach, expect, it } from "vitest";
import { ada, bfc, calls, emit, resetWindow, settle, showApp, synced } from "../../../test/window";
import { fireEvent, screen, within } from "../../../test/render";

// Issue #61: the plan author edits plan.md and the Intent of a draft.
const plan = "## Context\n\nCrads fail.\n";
const intent = "---\ntitle: Imports\nlabels: [pay]\nrigor: careful\n---\n\n## Problem\n";
const may = (allowed: boolean) => [{ name: "edit", allowed, reason: "" }, { name: "submit", allowed: true, reason: "" }];

beforeEach(() => {
  resetWindow();
  bfc.plans[1] = { short_id: "bfc-bbbb", title: "Imports", state: "draft" };
  bfc.detail = { author: ada, plan, intent, actions: may(true), refs: [{ label: "## Context", ref: "plan.md#context" }] };
});

const row = (name: string | RegExp) => within(screen.getByRole("navigation", { name: "Plans" })).getByRole("button", { name });
const button = (name: string) => screen.getByRole<HTMLButtonElement>("button", { name });
const press = (name: string) => fireEvent.click(button(name));
const field = (name = "Plan document") => screen.queryByRole<HTMLTextAreaElement>("textbox", { name });
const type = (value: string, name?: string) => fireEvent.input(field(name)!, { target: { value } });
async function reload() {
  await emit("sync", synced({ changed: true }));
  await settle();
}
async function open() {
  await showApp();
  await fireEvent.click(row("Imports"));
  await screen.findByRole("heading", { name: "Imports", level: 2 });
}

it("saves the Plan document as it was typed, and shows it", async () => {
  await open();
  await press("Edit the Plan document");
  expect(document.activeElement).toBe(field());
  expect(field()!.value).toBe(plan);
  expect(button("Save").disabled).toBe(true);
  await type(plan.replace("Crads", "Cards"));
  calls.SavePlan.mockImplementation((() => void (bfc.detail = { ...bfc.detail, plan: plan.replace("Crads", "Cards") })) as never);
  await press("Save");
  await settle();
  expect(calls.SavePlan.mock.calls).toEqual([["C:/work/shop", "bfc-bbbb", plan.replace("Crads", "Cards"), plan]]);
  expect(field()).toBeNull();
  expect(document.querySelector("article")!.textContent).toContain("Cards fail.");
  expect(document.activeElement).toBe(button("Edit the Plan document"));
});

it("edits the Intent with its front matter", async () => {
  await open();
  await fireEvent.click(screen.getByRole("tab", { name: "Intent" }));
  await press("Edit the Intent");
  expect(field("Intent")!.value).toBe(intent);
  await type(`${intent}\nCards fail.\n`, "Intent");
  await press("Save");
  await settle();
  expect(calls.SaveIntent.mock.calls).toEqual([["C:/work/shop", "bfc-bbbb", `${intent}\nCards fail.\n`, intent]]);
  expect(calls.SavePlan).not.toHaveBeenCalled();
});

it("offers no edit where the plan does not allow it, nor of a plan.md that is not there", async () => {
  bfc.detail = { ...bfc.detail, actions: may(false) };
  await open();
  expect(screen.queryByRole("button", { name: /^Edit/ })).toBeNull();
  bfc.detail = { ...bfc.detail, actions: may(true), plan: null };
  await reload();
  expect(screen.getAllByRole("button", { name: /^Edit/ }).map((b) => b.textContent)).toEqual(["Edit the Intent"]);
});

it("cancels, and the document is as before with its actions", async () => {
  await open();
  await press("Edit the Plan document");
  await type("Something else.");
  await press("Cancel");
  expect(field()).toBeNull();
  expect(calls.SavePlan).not.toHaveBeenCalled();
  expect(document.querySelector("#context [data-comment-ref]")).toBeTruthy();
  expect(document.activeElement).toBe(button("Edit the Plan document"));
  await press("Edit the Plan document");
  expect(field()!.value).toBe(plan);
});

it("says why it did not save, and keeps what was typed", async () => {
  await open();
  await press("Edit the Plan document");
  await type("## Context\n");
  const reason = 'plan.md was not saved. Fix this and save it again:\nmissing section "## Tasks"';
  calls.SavePlan.mockRejectedValueOnce(new Error(reason));
  await press("Save");
  await settle();
  expect(screen.getByRole("alert").textContent).toBe(reason);
  expect(field()!.value).toBe("## Context\n");
  await press("Save");
  await settle();
  expect(field()).toBeNull();
});

it("keeps the text through a sync, and saves against what the edit began with", async () => {
  await open();
  await press("Edit the Plan document");
  await type("Mine.");
  // Somebody else's version comes, and the plan is no draft any more.
  bfc.detail = { ...bfc.detail, plan: "## Context\n\nTheirs.\n", actions: may(false) };
  await reload();
  expect(calls.Plan).toHaveBeenCalledTimes(2);
  expect(field()!.value).toBe("Mine.");
  expect(document.activeElement).toBe(field());
  calls.SavePlan.mockRejectedValue(new Error("somebody changed plan.md of bfc-bbbb meanwhile"));
  await press("Save");
  await settle();
  expect(calls.SavePlan.mock.lastCall).toEqual(["C:/work/shop", "bfc-bbbb", "Mine.", plan]);
  expect(field()!.value).toBe("Mine.");
  await press("Cancel");
  expect(document.querySelector("article")!.textContent).toContain("Theirs.");
  expect(document.activeElement).toBe(document.querySelector("article"));
});

it("keeps the text while another document or page is open, for its own plan only", async () => {
  await open();
  await press("Edit the Plan document");
  await type("Mine.");
  await fireEvent.click(screen.getByRole("tab", { name: "Intent" }));
  expect(field("Intent")).toBeNull();
  await fireEvent.click(row(/^Exports/));
  await screen.findByRole("heading", { name: "Exports", level: 2 });
  expect(field()).toBeNull();
  await fireEvent.click(row("Imports"));
  await screen.findByRole("heading", { name: "Imports", level: 2 });
  expect(field()!.value).toBe("Mine.");
});

it("offers no Gate over a text that is not saved", async () => {
  await open();
  expect(screen.getByRole("button", { name: "Submit" })).toBeTruthy();
  await press("Edit the Plan document");
  expect(screen.queryByRole("button", { name: "Submit" })).toBeNull();
  await fireEvent.click(screen.getByRole("tab", { name: "Intent" }));
  expect(screen.queryByRole("button", { name: "Submit" })).toBeNull();
  expect(screen.getByRole("note").textContent).toContain("Not saved yet: Plan document.");
});

it("does not take CRLF for a change, and saves against the text of the file", async () => {
  const file = plan.replaceAll("\n", "\r\n");
  bfc.detail = { ...bfc.detail, plan: file };
  await open();
  await press("Edit the Plan document");
  expect(button("Save").disabled).toBe(true);
  await type(`${plan}More.\n`);
  await press("Save");
  expect(calls.SavePlan.mock.lastCall).toEqual(["C:/work/shop", "bfc-bbbb", `${plan}More.\n`, file]);
});
