import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { delimiter, join } from "node:path";
import { expect, test } from "@playwright/test";
import { newProject, plainEnvironment } from "../test/repository";
import { appDir, removeDirs, start, tempDir } from "./start";

// Issue #69: Phone access with a stand-in for tailscale, which keeps what it
// serves in a file. Never the Tailscale of this computer.
test.beforeAll(() => plainEnvironment(tempDir()));
test.afterAll(removeDirs);

const tailscale = (file: string) => `#!${process.execPath}
const fs = require("node:fs");
const [host, file, args] = ["computer.example.ts.net", ${JSON.stringify(file)}, process.argv.slice(2).join(" ")];
const kept = JSON.parse(fs.readFileSync(file, "utf8"));
if (args.startsWith("status")) console.log(JSON.stringify({ BackendState: "Running", Self: { DNSName: host + ".", TailscaleIPs: [] }, CertDomains: [host] }));
else if (args === "serve status --json") console.log(JSON.stringify(kept));
else {
  const [, port, to] = /--https=(\\d+) (.+)/.exec(args);
  kept.TCP = { ...kept.TCP, [port]: to === "off" ? undefined : { HTTPS: true } };
  kept.Web = { ...kept.Web, [host + ":" + port]: to === "off" ? undefined : { Handlers: { "/": { Proxy: to } } } };
  fs.writeFileSync(file, JSON.stringify(kept));
}
`;

test("turns Phone access on with one press, pairs a device and turns it off", async () => {
  test.skip(process.platform === "win32", "the stand-in is a script, which Windows does not start as a program");
  test.setTimeout(120_000);
  const [home, bin] = [tempDir(), tempDir()];
  const { ana } = await newProject(tempDir());
  const served = join(bin, "served.json");
  writeFileSync(served, "{}");
  writeFileSync(join(bin, "tailscale"), tailscale(served));
  chmodSync(join(bin, "tailscale"), 0o755);
  mkdirSync(appDir(home), { recursive: true });
  writeFileSync(join(appDir(home), "settings.json"), JSON.stringify({ repository: ana, repositories: [ana] }));

  const { app, page } = await start(home, { PATH: `${bin}${delimiter}${process.env.PATH}` });
  try {
    await page.getByRole("button", { name: "Ana", exact: true }).click();
    await page.getByRole("button", { name: "Phone access…" }).click();
    const sheet = page.getByRole("dialog", { name: "Phone access" });
    await sheet.getByRole("button", { name: "Turn on" }).click();
    await expect(sheet.getByRole("img", { name: "QR code that pairs a phone" })).toBeVisible();
    const code = await sheet.locator("strong").innerText();

    const { Web } = JSON.parse(readFileSync(served, "utf8")) as { Web: Record<string, { Handlers: { "/": { Proxy: string } } }> };
    const [[host, to]] = Object.entries(Web);
    const url = new URL(to.Handlers["/"].Proxy);
    const ask = (method: string, path: string, body?: string) =>
      new Promise<number>((resolve) => {
        const asked = request({ host: url.hostname, port: url.port, method, path, agent: false, headers: { host, origin: `https://${host}`, "tailscale-user-login": "ann@example.com" } }, (r) => (r.resume(), resolve(r.statusCode!)));
        asked.on("error", () => resolve(0)).end(body);
      });
    expect(await ask("GET", "/")).toBe(200);
    expect(await ask("POST", "/pair", JSON.stringify({ code, name: "Test phone" }))).toBe(200);
    await expect(sheet.getByText("Test phone")).toBeVisible();
    await expect(sheet.getByRole("img")).toHaveCount(0);

    await sheet.getByRole("button", { name: "Turn off" }).click();
    await expect(sheet.getByRole("button", { name: "Turn on" })).toBeVisible();
    expect(await ask("GET", "/")).toBe(0);
    expect(JSON.parse(readFileSync(served, "utf8"))).toEqual({ TCP: {}, Web: {} });
  } finally {
    await app.close();
  }
});
