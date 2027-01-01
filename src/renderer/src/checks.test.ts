import { beforeEach, describe, expect, it } from "vitest";
import { ben, bfc, calls, emit, resetWindow, settle, showApp } from "../../../test/window";
import { fireEvent, screen, within } from "../../../test/render";

// The plan checks on the page of a plan (#60).
beforeEach(resetWindow);

const check = (over: object = {}) => ({ id: "01C", at: new Date(Date.now() - 3 * 3_600_000).toISOString(), head: "abcdef1234567", stale: "", findings: [], unverified: [], summary: "", acknowledged: null, ...over });
const pull = (pr: number, over: object = {}) => ({ pr, state: "open", check: null, start: false, running: null, error: "", ...over });
async function open(...pulls: object[]) {
  bfc.checks = { pulls };
  await showApp();
  await fireEvent.click(within(screen.getByRole("navigation", { name: "Plans" })).getByRole("button", { name: /^Exports/ }));
  await screen.findByRole("heading", { name: "Exports" });
  await settle();
}
const row = (pr: number) => within(screen.getByRole("region", { name: "Plan checks" })).getByRole("listitem", { name: `Pull request #${pr}` });
const told = async () => {
  await emit("checks", { repository: "C:/work/shop" });
  await settle();
};

describe("the plan checks of a plan", () => {
  it("shows the newest check of each pull request", async () => {
    const findings = [{ criterion: "AC-2", out_of_scope: "" }, { criterion: "", out_of_scope: "It renames <b>a file</b>." }];
    await open(
      pull(7, { state: "merged", check: check({ findings, unverified: ["AC-3", "AC-4"], acknowledged: { author: ben, at: new Date().toISOString(), reason: "On purpose." } }) }),
      pull(9, { start: true, check: check({ stale: "plan.md changed since" }) }),
    );
    expect(row(7).textContent).toContain("Pull request #7mergedChecked 3 h ago at abcdef1");
    expect(within(row(7)).getAllByRole("listitem").map((li) => li.textContent)).toEqual(["Does not meet AC-2", "Out of scope: It renames <b>a file</b>."]);
    expect(row(7).textContent).toContain("Could not verify AC-3, AC-4");
    expect(row(7).textContent).toContain("Accepted by Ben just now: On purpose.");
    expect(row(7).textContent).not.toContain("Stale");
    expect(within(row(7)).queryByRole("button")).toBeNull();
    expect(row(9).textContent).toContain("Stale: plan.md changed since.");
    expect(row(9).textContent).toContain("Every criterion is met");
    expect(within(row(9)).getByRole("button", { name: "Check again" })).toBeTruthy();
  });

  it("starts a check, says that it runs without a second button, and why it failed", async () => {
    await open(pull(7, { start: true }));
    expect(row(7).textContent).toContain("No plan check yet");
    calls.StartCheck.mockRejectedValueOnce(new Error("pull request #7 is closed"));
    const button = () => within(row(7)).queryByRole("button", { name: "Check against the plan" });
    await fireEvent.click(button()!);
    await settle();
    expect(calls.StartCheck).toHaveBeenLastCalledWith("C:/work/shop", "bfc-aaaa", 7);
    expect(within(row(7)).getByRole("alert").textContent).toBe("pull request #7 is closed");

    bfc.checks = { pulls: [pull(7, { running: { waits: "it waits for room on this computer" } })] };
    await fireEvent.click(button()!);
    await settle();
    expect(within(row(7)).getByRole("status").textContent).toBe("The plan check has not begun: it waits for room on this computer.");
    expect(button()).toBeNull();
    bfc.checks = { pulls: [pull(7, { running: { waits: "" } })] };
    await told();
    expect(within(row(7)).getByRole("status").textContent).toBe("The plan check is under way…");
    bfc.checks = { pulls: [pull(7, { start: true, error: "API down" })] };
    await told();
    expect(within(row(7)).getByRole("alert").textContent).toBe("The plan check has no result: API down");
    expect([within(row(7)).queryByRole("status"), !!button()]).toEqual([null, true]);
  });

  it("does not trust the summary, and opens its links outside", async () => {
    await open(pull(7, { check: check({ summary: '[docs](https://example.com/docs) <img src=x onerror="window.ran = 1"> [run](javascript:window.ran=1)' }) }));
    expect(row(7).querySelector("img, a[href^=javascript]")).toBeNull();
    await fireEvent.click(within(row(7)).getByText("docs"));
    expect(calls.OpenURL).toHaveBeenLastCalledWith("https://example.com/docs");
  });

  it("keeps what it shows when GitHub cannot be asked, and shows nothing without pull requests", async () => {
    await open();
    expect(screen.queryByRole("region", { name: "Plan checks" })).toBeNull();
    bfc.checks = { pulls: [pull(7, { state: "", check: check() })], unread: "gh is not logged in" };
    await told();
    expect(screen.getByRole("region", { name: "Plan checks" }).textContent).toContain("The pull requests could not be read: gh is not logged in");
    calls.PlanChecks.mockRejectedValueOnce(new Error("git failed"));
    await told();
    expect(screen.getByRole("region", { name: "Plan checks" }).textContent).toContain("git failed");
    expect(row(7).textContent).toContain("Checked 3 h ago");
  });

  it("never shows an older answer over a newer one, nor the checks of another plan", async () => {
    await open(pull(7));
    let late = (_: unknown) => {};
    calls.PlanChecks.mockImplementationOnce(() => new Promise((resolve) => (late = resolve)));
    await told();
    bfc.checks = { pulls: [pull(7, { error: "newer" })] };
    await told();
    late({ short_id: "bfc-aaaa", pulls: [pull(7)], unread: "" });
    await settle();
    expect(row(7).textContent).toContain("newer");
    calls.PlanChecks.mockImplementation(() => new Promise(() => {}));
    await fireEvent.click(within(screen.getByRole("navigation", { name: "Plans" })).getByRole("button", { name: /^Imports/ }));
    await settle();
    expect(screen.queryByRole("region", { name: "Plan checks" })).toBeNull();
  });
});
