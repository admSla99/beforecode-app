import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, request, type IncomingHttpHeaders } from "node:http";
import type { AddressInfo } from "node:net";
import { join, resolve } from "node:path";
import { _electron, expect, test, type ElectronApplication } from "@playwright/test";
import { Devices } from "../src/main/devices/devices";
import { DeviceServer } from "../src/main/devices/server";
import { Service } from "../src/main/service";
import type { Emit } from "../src/main/emit";
import { buildFakeClaude, newProject, plainEnvironment } from "../test/repository";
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
