import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, request, type IncomingHttpHeaders } from "node:http";
import type { AddressInfo } from "node:net";
import { join, resolve } from "node:path";
import { _electron, expect, test, type ElectronApplication, type Page } from "@playwright/test";
import { Devices } from "../src/main/devices/devices";
import { DeviceServer } from "../src/main/devices/server";
import { Service } from "../src/main/service";
import type { Emit } from "../src/main/emit";
import { buildFakeClaude, clone, newProject, plainEnvironment } from "../test/repository";
import { joined, submit, sync } from "../test/terminal";
import { removeDirs, tempDir } from "./start";

// Issue #68: a browser opens the built page from the server of the app, which
// runs here with the service and no window.
test.beforeAll(() => plainEnvironment(tempDir()));
test.afterAll(removeDirs);

const origin = "https://computer.example.ts.net:8444";
const login = "ann@example.com";

/** tailscale is what `tailscale serve` does: it adds the login, and the page has another address than the port. */
async function tailscale(to: () => number) {
  const proxy = createServer((asked, answer) => {
    const own = `http://${asked.headers.host}`;
    const headers: IncomingHttpHeaders = { ...asked.headers, host: new URL(origin).host, "tailscale-user-login": login };
    if (headers.origin === own) headers.origin = origin;
    const passed = request({ host: "127.0.0.1", port: to(), method: asked.method, path: asked.url, headers }, (got) => {
      answer.writeHead(got.statusCode!, got.headers);
      got.pipe(answer);
      got.on("error", () => answer.destroy());
    });
    passed.on("error", () => (answer.headersSent ? answer.destroy() : answer.writeHead(502).end("no app")));
    answer.on("close", () => passed.destroy());
    asked.pipe(passed);
  });
  await new Promise<void>((done) => proxy.listen(0, "127.0.0.1", done));
  return { url: `http://localhost:${(proxy.address() as AddressInfo).port}`, stop: () => (proxy.closeAllConnections(), proxy.close()) };
}

/** wide are the elements whose content does not fit their width; what scrolls or is cut with "…" on purpose is left out. */
const wide = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>("body, body *")]
      .filter((el) => {
        const { display, textOverflow } = getComputedStyle(el);
        return el.scrollWidth > el.clientWidth + 1 && display !== "inline" && textOverflow !== "ellipsis" && !el.classList.contains("sr-only") && !el.closest("pre, svg");
      })
      .map((el) => `${el.tagName} ${el.className}: ${el.scrollWidth} in ${el.clientWidth}`),
  );

/** small are the buttons and fields that are seen in part of the page and are too small for a thumb. */
const small = (page: Page, part: string) =>
  page.locator(part).locator("button:visible, input:visible, textarea:visible").evaluateAll((all) =>
    all.flatMap((el) => {
      // Around a text box its frame is touched.
      const { width, height } = (el.matches("textarea") ? el.parentElement! : el).getBoundingClientRect();
      return width < 44 || height < 44 ? [`${el.getAttribute("aria-label") ?? el.textContent}: ${width} x ${height}`] : [];
    }),
  );

// Issue #70: what jsdom can not show of the page on a phone, because it lays nothing out.
test("fits a phone of 360 pixels", async () => {
  test.setTimeout(180_000);
  const [parent, other, data] = [tempDir(), tempDir(), tempDir()];
  const { remote, ana, short } = await newProject(parent);
  await submit(ana, short);
  await sync(ana);
  const ben = await clone(remote, parent, "Ben");
  await joined(ben);
  const { ana: second } = await newProject(other);
  const dirs = [ben, second];
  const settings = join(data, "settings.json");
  writeFileSync(settings, JSON.stringify({ repository: ben, repositories: dirs }));
  let server: DeviceServer | undefined;
  const service = new Service({ settings, choose: async () => "", emit: (name, event) => server?.emit(name, event), autoWake: false });
  const devices = await Devices.read(join(data, "devices.json"));
  server = new DeviceServer({ service, devices, port: 0, origin, page: resolve(import.meta.dirname, "../out/renderer"), repositories: () => dirs });
  const port = await server.start();
  const proxy = await tailscale(() => port);
  let browser: ElectronApplication | undefined;
  try {
    service.OpenAgain();
    browser = await _electron.launch({ args: [join(import.meta.dirname, "browser.cjs")], env: { ...(process.env as Record<string, string>), BROWSER_DATA: join(data, "browser"), BROWSER_URL: `${proxy.url}/#code=${devices.newCode().code}` } });
    const page = await browser.firstWindow();
    const phone = await page.context().newCDPSession(page);
    const size = (height: number) => phone.send("Emulation.setDeviceMetricsOverride", { width: 360, height, deviceScaleFactor: 2, mobile: true });
    await size(740);
    await phone.send("Emulation.setTouchEmulationEnabled", { enabled: true });
    await expect(page.getByRole("heading", { name: "Pair this device" })).toBeVisible();
    expect(await page.evaluate(() => [innerWidth, matchMedia("(pointer: coarse)").matches])).toEqual([360, true]);
    expect([await wide(page), await small(page, "main")]).toEqual([[], []]);

    // The cards, which only agents and a pull request make otherwise.
    const question = { plan: "", short_id: short, title: "Payments", author: { name: "Ana", email: "ann@example.com" }, at: "2027-01-01T10:00:00Z", to: [], ref: "" };
    await page.route("**/call/Inbox", async (route) => {
      const answer = await route.fetch();
      const body = (await answer.json()) as { value: object };
      if ((route.request().postDataJSON() as string[])[0] !== ben) return route.fulfill({ response: answer });
      const questions = [
        { ...question, id: "01", body: "Which provider takes the card payments of the shop?", options: ["Stripe, because the team knows it and it has a test mode", "Another one"], recommended: "Another one", grill: false },
        { ...question, id: "02", body: "What happens when a payment fails?", options: ["Try again", "Say so"], recommended: "Say so", grill: true },
      ];
      await route.fulfill({ json: { ...body, value: { ...body.value, questions, merges: [{ plan: "", short_id: short, title: "Payments", pr: 7 }], findings: [{ plan: "", short_id: short, title: "Payments", pr: 7, check: "01K", criterion: "AC-1", out_of_scope: "" }] } } });
    });
    await page.route("**/call/FirstmateDecisions", (route) => route.fulfill({ json: { ok: true, value: [{ id: 1, gate: "done", plan: "", short_id: short, title: "Payments", words: "Payments is finished" }] } }));
    await page.getByRole("button", { name: "Pair", exact: true }).click();

    const cards = page.getByRole("region", { name: "For you to decide" });
    await expect(cards.getByRole("button", { name: "Mark as done" })).toBeVisible();
    await cards.getByRole("button", { name: "1 more Question follows" }).click();
    await expect(cards.getByRole("button", { name: "Skip" })).toBeVisible();
    server.emit("crew", { repository: ben, questions: [], crewmates: [crewmate(short)] } as never);
    const crew = page.getByRole("region", { name: "Crewmates" }).getByRole("button");
    await expect(crew).toHaveAttribute("aria-expanded", "false");
    expect([await wide(page), await small(page, "body")]).toEqual([[], []]);

    // A field has text of 16 px, or Safari zooms in.
    expect(await page.locator("input:visible, textarea:visible").evaluateAll((all) => all.filter((el) => parseFloat(getComputedStyle(el).fontSize) < 16).length)).toBe(0);

    // The keyboard of Chrome makes the page lower; the text box and the name stay.
    const box = page.getByRole("textbox", { name: "Message to the First mate" });
    await box.click();
    await size(400);
    await box.pressSequentially("One line");
    await box.press("Enter");
    await box.pressSequentially("and another");
    await expect(box).toHaveValue("One line\nand another");
    const name = page.getByRole("button", { name: "Ben", exact: true });
    for (const part of [box, name, page.getByRole("button", { name: "Send" })]) await expect(part).toBeInViewport({ ratio: 1 });
    await size(740);

    // Notch and home bar.
    await phone.send("Emulation.setSafeAreaInsetsOverride", { insets: { top: 40, bottom: 30 } });
    await expect.poll(async () => (await name.boundingBox())!.y).toBeGreaterThanOrEqual(40);
    const send = (await page.getByRole("button", { name: "Send" }).boundingBox())!;
    expect(send.y + send.height).toBeLessThanOrEqual(710);
    await phone.send("Emulation.setSafeAreaInsetsOverride", { insets: {} });

    const lister = page.getByRole("button", { name: /^Repositories and plans/ });
    await lister.click();
    const list = page.getByRole("navigation", { name: "Plans" });
    await expect(list.getByRole("button", { name: /^First mate of Ana/ })).toBeVisible();
    await expect(name).toBeInViewport({ ratio: 1 });
    expect([await wide(page), await small(page, "body")]).toEqual([[], []]);
    await list.getByRole("button", { name: "Payments" }).first().click();
    await expect(list).toBeHidden();

    // The review.
    const approve = page.getByRole("form", { name: "Approve this plan" });
    await expect(page.getByRole("heading", { name: "Payments" })).toBeVisible();
    await expect(name).toBeInViewport({ ratio: 1 });
    await approve.getByRole("button", { name: "Approve" }).scrollIntoViewIfNeeded();
    expect([await wide(page), await small(page, "form[aria-label='Approve this plan']")]).toEqual([[], []]);

    // The back of the system, to the list, the plan and the conversation.
    await lister.click();
    await expect(list).toBeVisible();
    await page.goBack();
    await expect(list).toBeHidden();
    await expect(approve).toBeAttached();
    await page.goBack();
    await expect(cards).toBeVisible();
    await expect(box).toHaveValue("One line\nand another");
  } finally {
    await browser?.close();
    proxy.stop();
    await server.stop();
    await service.StopAll();
  }
});

const crewmate = (short: string) => ({ id: "C-1", short_id: short, title: "Payments", task: "T-1", text: "Add the client of the payments", state: "working", model: null, start: "2027-01-01T10:00:00Z", end: null, last_activity: "2027-01-01T10:00:00Z", quiet: false, last_report: null });

test("pairs a browser, talks to the First mate there, and connects again", async () => {
  test.setTimeout(180_000);
  const [parent, data] = [tempDir(), tempDir()];
  const { ana } = await newProject(parent);
  const claude = await buildFakeClaude(parent, `fakeclaude-${process.pid}-web`);
  const config = join(ana, ".beforecode", "config.yaml");
  writeFileSync(config, readFileSync(config, "utf8").replace("  command: claude\n", `  command: '${claude.replaceAll("\\", "/")}'\n`));
  const line = (more: object) => JSON.stringify({ session_id: "s-9", uuid: "00000000-0000-4000-8000-000000000001", ...more }) + "\n";
  const fixture = join(parent, "fixture.jsonl");
  writeFileSync(fixture, line({ type: "system", subtype: "init", tools: [], model: "opus" }) + line({ type: "result", subtype: "success", is_error: false, result: "I look at Payments first.", usage: {}, modelUsage: {} }));
  process.env.FAKECLAUDE_FIXTURE = fixture;

  const settings = join(data, "BeforeCode", "settings.json");
  mkdirSync(join(data, "BeforeCode"));
  writeFileSync(settings, JSON.stringify({ repository: ana, repositories: [ana] }));
  let server: DeviceServer | undefined;
  const emit: Emit = (name, event) => server?.emit(name, event);
  const service = new Service({ settings, choose: async () => "", emit, autoWake: false });
  const devices = await Devices.read(join(data, "devices.json"));
  let port = 0;
  const listen = async () => {
    server = new DeviceServer({ service, devices, port, origin, page: resolve(import.meta.dirname, "../out/renderer"), repositories: () => [ana] });
    port = await server.start();
  };
  await listen();
  const proxy = await tailscale(() => port);
  let browser: ElectronApplication | undefined;
  try {
    service.OpenAgain();
    const { code } = devices.newCode();
    browser = await _electron.launch({ args: [join(import.meta.dirname, "browser.cjs")], env: { ...(process.env as Record<string, string>), BROWSER_DATA: join(data, "browser"), BROWSER_URL: `${proxy.url}/#code=${code}` } });
    const page = await browser.firstWindow();
    const problems: string[] = [];
    page.on("console", (said) => /Content Security Policy/.test(said.text()) && problems.push(said.text()));
    page.on("pageerror", (e) => problems.push(e.message));

    await expect(page.getByRole("heading", { name: "Pair this device" })).toBeVisible();
    expect(await page.evaluate(() => location.hash)).toBe("");
    await page.getByRole("textbox", { name: "Name of this device" }).fill("Test browser");
    await page.getByRole("button", { name: "Pair", exact: true }).click();
    await expect(page.getByRole("button", { name: "Payments" })).toBeVisible();
    expect(devices.list()).toMatchObject([{ name: "Test browser", login }]);
    expect(await page.evaluate(() => document.cookie)).toBe(""); // no script has the secret

    const box = page.getByRole("textbox", { name: "Message to the First mate" });
    const log = page.getByRole("log");
    await box.fill("What is next?");
    await box.press("Enter");
    await expect(log.getByText("I look at Payments first.")).toBeVisible({ timeout: 60_000 });
    await expect(log.getByText("What is next?")).toHaveCount(1);

    // The app goes away and comes back, with a message from elsewhere meanwhile.
    await box.fill("Half a sentence");
    await server!.stop();
    await expect(page.getByText("No connection to BeforeCode")).toBeVisible();
    await expect(page.getByRole("button", { name: "Send" })).toBeDisabled();
    await service.SendToFirstmate(ana, "From the desk");
    await expect.poll(async () => (await service.FirstmateSoFar(ana)).events.at(-1)?.kind, { timeout: 60_000 }).toBe("answered");
    await listen();
    await expect(page.getByText("No connection to BeforeCode")).toBeHidden();
    await expect(log.getByText("From the desk")).toHaveCount(1);
    await expect(log.getByText("I look at Payments first.")).toHaveCount(2);
    await expect(box).toHaveValue("Half a sentence");

    await page.reload(); // it is still paired
    await expect(page.getByRole("button", { name: "Payments" })).toBeVisible();
    await server!.revoke(devices.list()[0].id);
    await expect(page.getByRole("heading", { name: "Pair this device" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Payments" })).toHaveCount(0);
    expect(problems).toEqual([]);
  } finally {
    await browser?.close();
    proxy.stop();
    await server?.stop();
    await service.StopAll();
    delete process.env.FAKECLAUDE_FIXTURE;
  }
});
