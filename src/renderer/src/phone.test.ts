import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { PhoneState } from "@shared/phone";
import { act, fireEvent, screen, within } from "../../../test/render";
import { calls, resetWindow, settle, showApp } from "../../../test/window";
import { askEvery, left } from "./views/PhoneSheet";

// Issue #69: Phone access in the window.
const normal = askEvery.ms;
let phone: PhoneState;
const origin = "https://computer.example.ts.net:8444";

beforeEach(() => {
  resetWindow();
  askEvery.ms = 10;
  phone = { on: false, missing: "", reason: "", link: "", command: "", origin: "", port: 8444, devices: [], code: null };
  calls.PhoneAccess.mockImplementation(() => phone);
  calls.TurnOnPhone.mockImplementation(() => void (phone = { ...phone, on: true, origin }));
  calls.TurnOffPhone.mockImplementation(() => void (phone = { ...phone, on: false, origin: "", code: null }));
  calls.NewDeviceCode.mockImplementation(() => {
    const code = { code: "ABCD2345", until: Date.now() + 300_000, link: `${origin}/#code=ABCD2345` };
    phone = { ...phone, code };
    return code;
  });
});
afterEach(() => void (askEvery.ms = normal));

const sheet = () => within(screen.getByRole("dialog", { name: "Phone access" }));
const button = (name: string) => sheet().getByRole<HTMLButtonElement>("button", { name });
const later = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 40)));
async function open() {
  await showApp();
  await fireEvent.click(screen.getByRole("button", { name: "shop" }));
  await fireEvent.click(screen.getByRole("button", { name: "Phone access…" }));
  await settle();
}
const pixel = { id: "1", name: "Pixel", login: "ann@example.com", pairedAt: 1, seenAt: Date.now() - 600_000 };

describe("Phone access", () => {
  it("is turned on, shows the code until a phone is paired, and is turned off", async () => {
    await open();
    expect(sheet().getByRole("status").textContent).toBe("Off");
    await fireEvent.click(button("Turn on"));
    await settle();
    expect(calls.TurnOnPhone.mock.calls).toEqual([[0]]);
    expect(sheet().getByRole("img", { name: "QR code that pairs a phone" }).querySelector("path")!.getAttribute("d")!.length).toBeGreaterThan(1000);
    expect(sheet().getByText("ABCD-2345")).toBeTruthy();
    expect(sheet().getByText(/works for (5:00|4:59) more/)).toBeTruthy();

    phone = { ...phone, code: null, devices: [pixel] };
    await later();
    expect(sheet().queryByRole("img")).toBeNull();
    expect(sheet().getByText("ann@example.com, seen 10 min ago")).toBeTruthy();
    await fireEvent.click(button("Revoke Pixel"));
    expect(calls.RevokeDevice.mock.calls).toEqual([["1"]]);
    await fireEvent.click(button("Pair a phone"));
    await settle();
    expect(sheet().getByText("ABCD-2345")).toBeTruthy();

    await fireEvent.click(button("Turn off"));
    await settle();
    expect(sheet().getByRole("status").textContent).toBe("Off");
    expect(sheet().queryByRole("img")).toBeNull();
  });

  it("takes the port that is typed, and says why one is refused", async () => {
    await open();
    const port = sheet().getByRole<HTMLInputElement>("spinbutton", { name: "Port in the tailnet" });
    expect(port.placeholder).toBe("8444");
    await fireEvent.input(port, { target: { value: "8443" } });
    calls.TurnOnPhone.mockRejectedValue(new Error("port 8443 is in use for something else"));
    await fireEvent.click(button("Turn on"));
    await later();
    expect(calls.TurnOnPhone.mock.calls).toEqual([[8443]]);
    expect(sheet().getByRole("alert").textContent).toContain("in use for something else");
    expect(calls.NewDeviceCode).not.toHaveBeenCalled();
  });

  it("makes a code by itself only for the first phone, and when one gets in", async () => {
    calls.TurnOnPhone.mockImplementation(() => void (phone = { ...phone, missing: "permission" }));
    await open();
    await fireEvent.click(button("Turn on"));
    await later();
    expect(calls.TurnOnPhone).toHaveBeenCalledOnce();
    calls.TurnOnPhone.mockImplementation(() => void (phone = { ...phone, on: true, origin, missing: "", devices: [pixel] }));
    await fireEvent.click(button("Turn on"));
    await later();
    expect(button("Pair a phone")).toBeTruthy();
    expect(calls.NewDeviceCode).not.toHaveBeenCalled();
  });

  it("says what is missing, and goes on by itself when it is there", async () => {
    phone = { ...phone, missing: "install", link: "https://tailscale.com/download" };
    await open();
    expect(sheet().getByRole("group", { name: "What is missing" }).textContent).toContain("not installed");
    expect(button("Turn on").disabled).toBe(true);
    await fireEvent.click(button("Get Tailscale"));
    expect(calls.OpenURL).toHaveBeenCalledWith("https://tailscale.com/download");
    phone = { ...phone, missing: "permission", link: "", command: "sudo tailscale set --operator=ann" };
    await later();
    expect(button("Turn on").disabled).toBe(false);
    await fireEvent.click(button("Copy"));
    expect(calls.CopyText).toHaveBeenCalledWith("sudo tailscale set --operator=ann");
    phone = { ...phone, missing: "", command: "" };
    await later();
    expect(sheet().queryByRole("group", { name: "What is missing" })).toBeNull();
  });

  it("shows no code when Funnel is on", async () => {
    phone = { ...phone, on: true, origin, missing: "funnel", devices: [pixel] };
    await open();
    expect(sheet().getByRole("group", { name: "What is missing" }).textContent).toContain("public internet");
    expect(sheet().queryByRole("button", { name: "Pair a phone" })).toBeNull();
    expect(sheet().queryByRole("button", { name: "Try again" })).toBeNull();
    phone = { ...phone, missing: "serve" };
    await later();
    await fireEvent.click(button("Try again"));
    expect(calls.TurnOnPhone.mock.calls).toEqual([[0]]);
  });

  it("says when Tailscale does not answer, and closes with Escape", async () => {
    calls.PhoneAccess.mockRejectedValue(new Error("Tailscale does not say what it serves"));
    await open();
    expect(sheet().getByRole("alert").textContent).toContain("does not say");
    await fireEvent.keyDown(document.body, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    const asked = calls.PhoneAccess.mock.calls.length;
    await later();
    expect(calls.PhoneAccess.mock.calls.length).toBe(asked);
  });

  it("ends the code when its time is over", async () => {
    phone = { ...phone, on: true, origin, code: { code: "ABCD2345", until: Date.now() - 1, link: `${origin}/#code=ABCD2345` } };
    await open();
    expect(sheet().queryByRole("img")).toBeNull();
    expect(button("Pair a phone")).toBeTruthy();
  });

  it("counts down", () => {
    expect([left(245_000, 0), left(9_100, 0), left(0, 5)]).toEqual(["4:05", "0:10", "0:00"]);
  });
});
