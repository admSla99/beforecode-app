import { cpSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, request, type IncomingHttpHeaders, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { join, resolve } from "node:path";
import { _electron, expect, test, type CDPSession, type ElectronApplication, type Locator, type Page } from "@playwright/test";
import { Devices } from "../src/main/devices/devices";
import { Notifier } from "../src/main/devices/notify";
import { DeviceServer } from "../src/main/devices/server";
import { Service } from "../src/main/service";
import type { Emit } from "../src/main/emit";
import { buildFakeClaude, clone, newProject, plainEnvironment, planMD } from "../test/repository";
import { pushed, PushService } from "../test/push";
import { by, joined, submit, sync } from "../test/terminal";
import { removeDirs, tempDir } from "./start";

// Issue #68: a browser opens the built page from the server of the app, which
// runs here with the service and no window.
test.beforeAll(() => plainEnvironment(tempDir()));
test.afterAll(removeDirs);

const origin = "https://computer.example.ts.net:8444";
const login = "ann@example.com";
const built = resolve(import.meta.dirname, "../out/renderer");

/** tailscale is what `tailscale serve` does: it adds the login, and the page has another address than the port. */
async function tailscale(to: () => number) {
  /** The requests without an answer, while it gives none. */
  let waiting: ServerResponse[] | null = null;
  const proxy = createServer((asked, answer) => {
    if (waiting) return void waiting.push(answer);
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
  /** silent is Tailscale turned off on the phone, and on again, which ends what waited. */
  const silent = (on: boolean) => {
    waiting?.forEach((answer) => answer.destroy());
    waiting = on ? [] : null;
  };
  return { url: `http://localhost:${(proxy.address() as AddressInfo).port}`, stop: () => (proxy.closeAllConnections(), proxy.close()), silent };
}

/** wide are the elements of part whose content does not fit their width; what scrolls or is cut with "…" on purpose is left out. */
const wide = (page: Page, part = "body") =>
  page.evaluate((part) =>
    [...document.querySelectorAll<HTMLElement>(`${part}, ${part} *`)]
      .filter((el) => {
        const { display, textOverflow } = getComputedStyle(el);
        return el.scrollWidth > el.clientWidth + 1 && display !== "inline" && textOverflow !== "ellipsis" && !el.classList.contains("sr-only") && !el.closest("pre, table, svg");
      })
      .map((el) => `${el.tagName} ${el.className}: ${el.scrollWidth} in ${el.clientWidth}`),
    part,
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

interface OnPhone {
  page: Page;
  phone: CDPSession;
  /** Makes the screen of 360 px so high. */
  size: (height: number) => Promise<unknown>;
  /** Ben's clone, where Payments of Ana is in review, and Ana's own one with her draft of it. */
  ben: string;
  ana: string;
  short: string;
  draft: string;
  server: DeviceServer;
  /** What came to the push service. */
  push: PushService;
  /** Says that a sync brought something, in place of waiting a minute. */
  changed: (dir: string) => void;
  /** Has the app answer no more, and again with the built page in folder. */
  net: { end: () => Promise<void>; begin: (folder: string) => Promise<void>; silent: (on: boolean) => void };
}

/** onPhone opens the page on a phone of 360 pixels that is not paired yet, in a browser of its own. */
async function onPhone(plan: string, run: (on: OnPhone) => Promise<void>): Promise<void> {
  test.setTimeout(180_000);
  const [parent, other, data] = [tempDir(), tempDir(), tempDir()];
  const { remote, ana, short } = await newProject(parent, plan);
  await submit(ana, short);
  await sync(ana);
  const ben = await clone(remote, parent, "Ben");
  await joined(ben);
  const { ana: second, short: draft } = await newProject(other, plan);
  const dirs = [ben, second];
  const settings = join(data, "settings.json");
  writeFileSync(settings, JSON.stringify({ repository: ben, repositories: dirs }));
  let server: DeviceServer | undefined;
  const service = new Service({ settings, choose: async () => "", emit: (name, event) => (server?.emit(name, event), notifier.hear(name, event)), autoWake: false });
  const devices = await Devices.read(join(data, "devices.json"));
  const push = new PushService();
  const notifier = new Notifier({ file: join(data, "notifications.json"), devices: async () => devices, waiting: (dir) => service.Waiting(dir), watched: (dir) => service.Watched(dir), front: (id) => !!server?.front(id), repositories: () => dirs, request: push.request });
  const changed = (dir: string) => notifier.hear("sync", { repository: dir, ok: true, changed: true, error: "", conflict: false, conflicts: [], local: false, at: "" });
  let port = 0;
  const begin = async (folder: string) => {
    server = new DeviceServer({ service, devices, notifier, port, origin, page: folder, repositories: () => dirs });
    port = await server.start();
  };
  await begin(built);
  const proxy = await tailscale(() => port);
  const net = { begin, end: () => server!.stop(), silent: proxy.silent };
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
    await run({ page, phone, size, ben, ana: second, short, draft, server: server!, push, changed, net });
  } finally {
    await browser?.close();
    proxy.stop();
    await server?.stop();
    await service.StopAll();
  }
}

// Issue #70: what jsdom can not show of the page on a phone, because it lays nothing out.
test("fits a phone of 360 pixels", () =>
  onPhone(planMD, async ({ page, phone, size, ben, short, server }) => {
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
    await page.getByRole("tab", { name: "Approve" }).click();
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
  }));

// Issue #71.
const long = planMD.replace(
  "Stripe.\n",
  `Stripe.\n\n| Provider | What it costs for each payment | Who knows it | Test mode |\n| --- | --- | --- | --- |\n| Stripe | 1.5 % and 25 cents | The whole team | Yes, with cards for each failure |\n\n\`\`\`ts\nconst answer = await client.payments.create({ amount, currency: "eur", customer: customer.id, confirm: true });\n\`\`\`\n\n${"The client is called once for each payment, and its answer is kept with the order.\n\n".repeat(30)}`,
);

test("shows a plan and a crewmate on a phone of 360 pixels", () =>
  onPhone(long, async ({ page, phone, size, ben, short, server }) => {
    const shot = (name: string) => process.env.SHOTS && page.screenshot({ path: join(process.env.SHOTS, `${name}.png`) });
    const tab = (name: string | RegExp) => page.getByRole("tab", { name });
    /** tap is a finger on the middle of a thing, once it stands still. */
    const tap = async (on: Locator) => {
      await on.click({ trial: true, timeout: 10_000 });
      const { x, y, width, height } = (await on.boundingBox())!;
      await phone.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: x + width / 2, y: y + height / 2 }] });
      await phone.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    };
    const fits = async (part = "body") => expect([await wide(page, part), await small(page, part)]).toEqual([[], []]);
    const check = { at: "2027-01-01T10:00:00Z", head: "a".repeat(40), stale: "", findings: [{ criterion: "AC-1", out_of_scope: "" }], unverified: ["AC-2"], summary: "The **client** has no test.", acknowledged: null };
    let checked = 0;
    await page.route("**/call/PlanChecks", (route) => route.fulfill({ json: { ok: true, value: { short_id: short, unread: "", pulls: [{ pr: 7, state: "open", check, start: true, running: null, error: "" }] } } }));
    await page.route("**/call/StartCheck", (route) => (checked++, route.fulfill({ json: { ok: true, value: null } })));
    await tap(page.getByRole("button", { name: "Pair", exact: true }));
    await tap(page.getByRole("button", { name: /^Repositories and plans/ }));
    await tap(page.getByRole("navigation", { name: "Plans" }).getByRole("button", { name: "Payments" }).first());

    // The document; a table and code scroll in their own box.
    const article = page.getByRole("article", { name: "Document" });
    await expect(article).toBeVisible();
    await tap(page.getByRole("button", { name: "Check again" }));
    await expect.poll(() => checked).toBe(1);
    await shot("document");
    await fits();
    for (const box of ["table", "pre"]) expect(await article.locator(box).evaluate((el) => [el.scrollWidth > el.clientWidth, getComputedStyle(el).overflowX])).toEqual([true, "auto"]);

    // Each part is one tap away, and the place in the document stays, also at its end.
    const scroller = article.locator("xpath=..");
    const end = await scroller.evaluate((el) => (el.scrollTop = el.scrollHeight, el.scrollTop));
    expect(end).toBeGreaterThan(500);
    await shot("criteria");
    await tap(tab("Outline"));
    await expect(page.getByRole("link", { name: "Affected areas" })).toBeInViewport({ ratio: 1 });
    await shot("outline");
    await fits();
    await tap(tab(/^Discussion/));
    const discussion = page.getByRole("region", { name: "Discussion" });
    await expect(discussion).toBeInViewport();
    await shot("discussion");
    await fits();

    // The keyboard: what is written and its button are seen, and one tap sends.
    const seen = async (...parts: Locator[]) => {
      for (const part of parts) await expect(part).toBeInViewport({ ratio: 1 });
    };
    const comment = discussion.getByRole("textbox", { name: "Comment", exact: true });
    const send = (name: string) => discussion.locator("form:focus-within").getByRole("button", { name, exact: true });
    await tap(tab("Document"));
    expect(await scroller.evaluate((el) => el.scrollTop)).toBe(end);
    const criterion = article.locator("li.criterion");
    await tap(criterion.getByRole("button", { name: "Comment or ask Claude" }));
    await shot("actions");
    await fits();
    await tap(criterion.getByRole("button", { name: "Comment on this" }));
    await expect(discussion.getByText("AC-1")).toBeVisible();
    await tap(comment);
    await size(400);
    await comment.pressSequentially("Which card?");
    await shot("comment-keyboard");
    await seen(comment, send("Comment"));
    await tap(send("Comment"));
    await size(740);
    await expect(discussion.locator(".message").getByText("Which card?")).toBeVisible();
    await expect(page.getByRole("textbox", { name: "Message to the First mate" })).toBeVisible();

    await tap(discussion.getByRole("button", { name: "Reply" }));
    const reply = discussion.getByRole("textbox", { name: "Reply" });
    await tap(reply);
    await size(400);
    await reply.pressSequentially("Any card.");
    await shot("reply-keyboard");
    await seen(reply, send("Reply"));
    await tap(send("Reply"));
    await size(740);
    await expect(reply).toHaveCount(0);
    await expect(discussion.locator(".message .message").getByText("Any card.")).toBeVisible();
    await shot("thread");

    await page.route("**/call/AskClaude", (route) => route.fulfill({ json: { ok: false, error: "Claude is away" } }));
    await discussion.evaluate((el) => (el.parentElement!.scrollTop = 0));
    await tap(discussion.getByRole("button", { name: "Ask Claude about the plan" }));
    const question = discussion.getByRole("textbox", { name: "Your question to Claude" });
    await tap(question);
    await size(400);
    await question.pressSequentially("Why Stripe?");
    await shot("question-keyboard");
    await seen(question, send("Ask Claude"));
    await tap(send("Ask Claude"));
    await expect(discussion.getByText("Claude is away")).toBeVisible();
    await expect(question).toHaveValue("Why Stripe?");
    await size(740);

    // The session of a crewmate fills the screen and follows its end.
    const entries = Array.from({ length: 60 }, (_, i) => ({ at: null, kind: i % 3 ? "text" : "tool_use", text: `Step ${i} of the work on the client`, tool: i % 3 ? "" : "Bash", tool_id: "", input: i % 3 ? {} : { command: "npm run test -- --reporter=verbose src/payments/client/every-card-and-failure.test.ts" } }));
    let allowed = 0;
    await page.route("**/call/CrewLog", (route) => {
      const after = Math.max((route.request().postDataJSON() as [string, string, number])[2], 0);
      return route.fulfill({ json: { ok: true, value: { id: "s", entries: entries.slice(after), next: entries.length, unread: [] } } });
    });
    await page.route("**/call/SteerCrewmate", (route) => route.fulfill({ json: { ok: true, value: { words: "w", state: "waiting" } } }));
    await page.route("**/call/StopCrewmate", (route) => route.fulfill({ json: { ok: true, value: null } }));
    await page.route("**/call/AllowCrewmate", (route) => (allowed++, route.fulfill({ json: { ok: true, value: null } })));
    const says = (over: object) => server.emit("crew", { repository: ben, questions: [], crewmates: [{ ...crewmate(short), stopped_by: "", ...over }] } as never);
    says({});
    const crew = page.getByRole("region", { name: "Crewmates" });
    await tap(crew.getByRole("button").first());
    await tap(crew.getByTitle("Add the client."));
    const sheet = page.getByRole("dialog");
    await expect.poll(async () => await sheet.boundingBox()).toEqual({ x: 0, y: 0, width: 360, height: 740 });
    const last = sheet.getByText("Step 59 of");
    await seen(last, sheet.getByRole("button", { name: "Stop" }));
    await shot("sheet");
    await fits("[role=dialog]");
    const words = sheet.getByRole("textbox", { name: "Message to this crewmate" });
    await tap(words);
    await size(400);
    await words.pressSequentially("Use tabs");
    await words.press("Enter");
    await expect(words).toHaveValue("Use tabs\n");
    await shot("sheet-keyboard");
    await seen(last, words, sheet.getByRole("button", { name: "Stop" }));
    await tap(sheet.getByRole("button", { name: "Send to this crewmate" }));
    await expect(sheet.getByText("not read yet")).toBeInViewport();
    await size(740);
    await seen(sheet.getByText("not read yet"));
    await phone.send("Emulation.setSafeAreaInsetsOverride", { insets: { top: 40, bottom: 30 } });
    await expect.poll(async () => (await sheet.getByRole("button", { name: "Close", exact: true }).boundingBox())!.y).toBeGreaterThanOrEqual(40);
    const foot = (await words.boundingBox())!;
    expect(foot.y + foot.height).toBeLessThanOrEqual(710);
    await phone.send("Emulation.setSafeAreaInsetsOverride", { insets: {} });
    says({ state: "stopped", stopped_by: "limit", cost: { spent: 5, limit: 5, allow: 5 } });
    const allow = sheet.getByRole("button", { name: /^Allow/ });
    await seen(allow, sheet.getByText("not read yet"));
    await shot("sheet-allow");
    await fits("[role=dialog]");
    await tap(allow);
    await expect.poll(() => allowed).toBe(1);
    await page.goBack();
    await expect(sheet).toBeHidden();
    await expect(discussion).toBeVisible();

    // The Gate has its own part, so that no scroll through the document presses it.
    await tap(tab("Document"));
    await expect(page.getByRole("form", { name: "Approve this plan" })).toBeHidden();
    await tap(tab("Approve"));
    await shot("approve");
    await fits();
    await tap(page.getByRole("button", { name: "Approve", exact: true }));
    await expect(tab("Document")).toHaveAttribute("aria-selected", "true");
    await expect(page.getByText("1 of 1 approvals")).toBeAttached();

    // The edit of a draft.
    await tap(page.getByRole("button", { name: /^Repositories and plans/ }));
    await tap(page.getByRole("navigation", { name: "Plans" }).getByRole("button", { name: "Payments" }).last());
    await tap(page.getByRole("button", { name: "Edit the Plan document" }));
    const text = page.getByRole("textbox", { name: "Plan document" });
    await shot("edit");
    await tap(text);
    await size(400);
    await text.press("Control+End");
    await text.pressSequentially("More of it.");
    await shot("edit-keyboard");
    const save = page.getByRole("button", { name: "Save" });
    await seen(text, save);
    expect((await text.boundingBox())!.height).toBeGreaterThan(200);
    await tap(save);
    await expect(text).toBeHidden();
    await size(740);
    await expect(article.getByText("More of it.")).toBeVisible();
    await tap(tab("Submit"));
    await shot("submit");
    await fits();
    await tap(page.getByRole("button", { name: "Submit", exact: true }));
    await expect(tab("Submit")).toHaveCount(0);
  }));

// Issue #72: what only a real browser has: an app that can be installed, its service worker and the cache.
test("can be installed, opens without the app, and is new after an update", () =>
  onPhone(planMD, async ({ page, phone, net }) => {
    const problems: string[] = [];
    page.on("console", (said) => /Content Security Policy|manifest/i.test(said.text()) && problems.push(said.text()));
    const { data, errors } = (await phone.send("Page.getAppManifest")) as { data?: string; errors: unknown[] };
    expect([errors, JSON.parse(data!)]).toMatchObject([[], { short_name: "computer", display: "standalone" }]);
    for (const icon of await page.locator("link[rel=icon], link[rel=apple-touch-icon]").evaluateAll((all) => all.map((link) => (link as HTMLLinkElement).href))) expect((await page.request.get(icon)).headers()["content-type"]).toBe("image/png");
    await expect(page).toHaveTitle("computer · BeforeCode");

    await page.getByRole("button", { name: "Pair", exact: true }).click();
    const box = page.getByRole("textbox", { name: "Message to the First mate" });
    await expect(box).toBeVisible();
    await expect(page.getByRole("banner")).toContainText("computer");
    expect(await wide(page)).toEqual([]);
    await page.screenshot({ path: test.info().outputPath("installed.png") });
    await page.evaluate(() => navigator.serviceWorker.ready.then(() => {}));
    await page.reload(); // now through the service worker
    await expect(box).toBeVisible();
    const kept = () =>
      page.evaluate(async () => {
        const all: string[] = [];
        for (const name of await caches.keys()) for (const { url } of await (await caches.open(name)).keys()) all.push(new URL(url).pathname.replace(/-.*\./, "."));
        return all.sort();
      });
    const only = ["/", "/assets/index.css", "/assets/index.js"];
    expect(await kept()).toEqual(only);

    // The app ends, and the page is opened anew: first refused, then without any answer.
    await net.end();
    for (const silent of [false, true]) {
      net.silent(silent);
      await page.reload();
      await expect(page.getByText("No connection to BeforeCode")).toBeVisible({ timeout: 15_000 });
      await expect(page.getByRole("heading", { name: "computer" })).toBeVisible();
      await expect(page.getByRole("button", { name: "Payments" })).toHaveCount(0);
      expect(await wide(page)).toEqual([]);
    }
    await page.screenshot({ path: test.info().outputPath("no-connection.png") });
    net.silent(false);
    await net.begin(built);
    await expect(box).toBeVisible();

    // An update, while the page is open: it loads the new one by itself.
    const next = join(tempDir(), "renderer");
    cpSync(built, next, { recursive: true });
    writeFileSync(join(next, "index.html"), readFileSync(join(next, "index.html"), "utf8").replace("</head>", '<meta name="next" content="1"></head>'));
    await net.end();
    await net.begin(next);
    await expect(page.locator('meta[name="next"]')).toBeAttached({ timeout: 15_000 });
    await expect(box).toBeVisible();
    await expect(page.getByText("BeforeCode was updated")).toHaveCount(0);

    // And the new one is what is kept.
    await expect.poll(() => page.evaluate(async () => [(await caches.keys()).length, (await (await caches.match("/"))!.text()).includes('name="next"')])).toEqual([1, true]);
    expect(await kept()).toEqual(only);
    expect(problems).toEqual([]);
  }));

// Issue #75. Electron has no push service and shows no notification of a service worker, so the browser's part is played here.
test("turns notifications on, hears of a Question, and opens what it is about", () =>
  onPhone(planMD, async ({ page, size, ana, short, draft, push, changed }) => {
    const browser = pushed("https://fcm.googleapis.com/fcm/send/test");
    const { endpoint, ...keys } = browser.to;
    await page.addInitScript(
      ({ endpoint, keys }) => {
        PushManager.prototype.subscribe = async function (options) {
          const { applicationServerKey } = options as { applicationServerKey: string };
          if (atob(applicationServerKey.replace(/-/g, "+").replace(/_/g, "/")).length !== 65) throw new Error("this is no key");
          return { endpoint, toJSON: () => ({ endpoint, keys }), unsubscribe: async () => true } as unknown as PushSubscription;
        };
        Object.defineProperty(Notification, "permission", { value: "granted" });
      },
      { endpoint, keys },
    );
    await page.getByRole("button", { name: "Pair", exact: true }).click();
    await expect(page.getByRole("textbox", { name: "Message to the First mate" })).toBeVisible();
    await page.reload(); // with the script above
    const name = page.getByRole("banner").getByRole("button", { name: "Ben", exact: true });
    await name.click();
    const part = page.getByRole("region", { name: "Notifications" });
    await part.getByRole("button", { name: "Turn on notifications" }).click();
    await expect(part.getByRole("button", { name: "Turn off notifications" })).toBeVisible();
    await size(740);
    // The menu lies over the page.
    const menu = (await page.getByRole("group", { name: "Repository" }).boundingBox())!;
    expect([menu.x >= 0, menu.x + menu.width <= 360]).toEqual([true, true]);
    expect([await wide(page, "[role=group][aria-label=Repository]"), await small(page, "section[aria-label=Notifications]")]).toEqual([[], []]);
    await page.screenshot({ path: test.info().outputPath("notifications.png") });

    // Ben's clone is in front, so what comes is of the other one.
    await by().comment(ana, draft, "", "Is this a secret question?", ["ana@example.com"]);
    changed(ana);
    await expect.poll(() => push.told(browser), { timeout: 30_000 }).toMatchObject([{ title: "Question", body: `Ana · ${draft}`, open: "#repository=Ana" }]);

    // A tap, as the service worker says it to the open page, and to a new one.
    await page.keyboard.press("Escape");
    const open = (plan: string) => `#${new URLSearchParams({ repository: "Ben", plan })}`;
    await page.evaluate((open) => navigator.serviceWorker.dispatchEvent(new MessageEvent("message", { data: { open } })), "#repository=Ana");
    await expect(page.getByRole("banner").getByRole("button", { name: "Ana", exact: true })).toBeVisible();
    await expect(page.getByText("Is this a secret question?")).toBeVisible();
    await page.evaluate((open) => history.replaceState(null, "", open), open(short));
    await page.reload();
    await expect(page.getByRole("heading", { name: "Payments" })).toBeVisible();
    await expect(name).toBeVisible();
    expect(await page.evaluate(() => location.hash)).toBe("");
  }));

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
    server = new DeviceServer({ service, devices, port, origin, page: built, repositories: () => [ana] });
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
