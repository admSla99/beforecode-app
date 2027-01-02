import { createServer, get, request, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { expect, it, onTestFinished, vi } from "vitest";
import { tempDir } from "../../../test/fake";
import { pushed, PushService } from "../../../test/push";
import { FakeTailscale } from "../../../test/tailscale";
import { changeSettings, readSettings } from "../settings";
import type { Events } from "@shared/api";
import type { Thing } from "../things";
import { Phone, type PhoneOptions } from "./phone";

// Issue #69, ADR 0133.
const ann = "ann@example.com";
let next = 21_000 + (process.pid % 300) * 30;

function open(tailscale = new FakeTailscale(), settings = join(tempDir(), "settings.json"), local = (next += 30)) {
  const service = { client: () => ({ leave() {} }) } as unknown as PhoneOptions["service"];
  const phone = new Phone({ settings, service, page: tempDir(), run: tailscale.run, local });
  onTestFinished(() => phone.stop());
  /** status is what a browser in the tailnet gets, 0 when nothing answers. */
  const status = (origin = "https://computer.example.ts.net:8444") =>
    new Promise<number>((resolve) => {
      const asked = get({ host: "127.0.0.1", port: local, path: "/events", agent: false, headers: { host: new URL(origin).host, "tailscale-user-login": ann } }, (r: IncomingMessage) => (r.resume(), resolve(r.statusCode!)));
      asked.on("error", () => resolve(0));
    });
  return { tailscale, settings, local, phone, status, kept: () => readSettings(settings).devices };
}

/** other is a program of this computer on a port. */
async function other(port: number) {
  const server = createServer((_asked, answer) => answer.end("other"));
  await new Promise<void>((resolve, reject) => server.once("error", reject).listen(port, "127.0.0.1", resolve));
  onTestFinished(() => void server.close());
  return (server.address() as AddressInfo).port;
}

it("is off until it is turned on, and changes nothing before", async () => {
  const { phone, tailscale, status } = open();
  await phone.start();
  expect(await phone.PhoneAccess()).toEqual({ on: false, missing: "", reason: "", link: "", command: "", origin: "", port: 8444, devices: [], code: null });
  await expect(phone.NewDeviceCode()).rejects.toThrow("no device can get in");
  expect([tailscale.changes, await status()]).toEqual([[], 0]);
});

it("serves itself, pairs a device with the code, and stops at once", async () => {
  const { phone, tailscale, local, status, kept } = open();
  await phone.TurnOnPhone(0);
  expect(tailscale.changes).toEqual([`serve --bg --https=8444 http://127.0.0.1:${local}`]);
  expect(kept()).toEqual({ port: local, origin: "https://computer.example.ts.net:8444" });
  expect(await status()).toBe(401);
  const code = await phone.NewDeviceCode();
  expect(code.link).toBe(`https://computer.example.ts.net:8444/#code=${code.code}`);
  expect(await phone.PhoneAccess()).toMatchObject({ on: true, missing: "", origin: "https://computer.example.ts.net:8444", port: 8444, code, devices: [] });

  const pair = async (typed: string): Promise<number> =>
    new Promise((resolve, reject) => {
      const asked = request({ host: "127.0.0.1", port: local, method: "POST", path: "/pair", agent: false, headers: { host: "computer.example.ts.net:8444", origin: "https://computer.example.ts.net:8444", "tailscale-user-login": ann } }, (r) => (r.resume(), resolve(r.statusCode!)));
      asked.on("error", reject).end(JSON.stringify({ code: typed, name: "My phone" }));
    });
  expect(await pair(code.code)).toBe(200);
  const state = await phone.PhoneAccess();
  expect(state.code).toBeNull();
  expect(state.devices).toMatchObject([{ name: "My phone", login: ann }]);
  expect(JSON.stringify(state)).not.toContain("hash");

  await phone.RevokeDevice(state.devices[0].id);
  const later = await phone.NewDeviceCode();
  await phone.TurnOffPhone();
  expect([await status(), kept(), tailscale.proxy(8444)]).toEqual([0, null, undefined]);
  expect(await phone.PhoneAccess()).toMatchObject({ on: false, devices: [], code: null });
  await phone.TurnOnPhone(0);
  expect((await phone.PhoneAccess()).code).toBeNull();
  expect(await pair(later.code)).toBe(403); // the code ended too
});

it("says in order what is missing", async () => {
  const { phone, tailscale, kept } = open();
  const missing = async () => {
    await phone.TurnOnPhone(0);
    const { on, missing, link } = await phone.PhoneAccess();
    return [on, missing, link];
  };
  Object.assign(tailscale, { installed: false, backend: "NeedsLogin", https: false });
  expect(await missing()).toEqual([false, "install", "https://tailscale.com/download"]);
  tailscale.installed = true;
  expect(await missing()).toEqual([false, "signin", ""]);
  tailscale.backend = "Running";
  expect(await missing()).toEqual([false, "https", "https://login.tailscale.com/admin/dns"]);
  tailscale.https = true;
  expect([tailscale.changes, kept()]).toEqual([[], null]);
  tailscale.refusal = "Serve is not enabled on your tailnet.\nTo enable, visit:\n\n         https://login.tailscale.com/f/serve?node=n1\n";
  expect(await missing()).toEqual([false, "https", "https://login.tailscale.com/f/serve?node=n1"]);
  tailscale.refusal = "";
  expect(await missing()).toEqual([true, "", ""]);
});

it("stays off when Tailscale does not let this user serve", async () => {
  const { phone, tailscale, status, kept } = open();
  tailscale.refusal = "Access denied: serve config denied";
  await phone.TurnOnPhone(0);
  const { on, missing, command } = await phone.PhoneAccess();
  expect([on, missing, kept(), await status()]).toEqual([false, "permission", null, 0]);
  if (process.platform === "linux") expect(command).toMatch(/^sudo tailscale set --operator=\S+$/);
});

it("never takes a port that has something else", async () => {
  const { phone, tailscale, kept } = open();
  tailscale.put(443, "http://127.0.0.1:8000", true);
  tailscale.put(8444, "http://127.0.0.1:8001");
  const before = structuredClone(tailscale.config);
  const program = await other(0);
  expect((await phone.PhoneAccess()).port).toBe(8445);
  await expect(phone.TurnOnPhone(443)).rejects.toThrow("public internet");
  await expect(phone.TurnOnPhone(8444)).rejects.toThrow("in use for something else");
  await expect(phone.TurnOnPhone(program)).rejects.toThrow("in use for something else");
  await expect(phone.TurnOnPhone(70_000)).rejects.toThrow("from 1 to 65535");
  expect([tailscale.changes, tailscale.config, kept()]).toEqual([[], before, null]);
  await phone.TurnOnPhone(0);
  expect((await phone.PhoneAccess()).origin).toBe("https://computer.example.ts.net:8445");
  await phone.TurnOffPhone();
  expect(tailscale.config).toEqual(before);
});

it("gives no code for a port with Funnel, or one that something else took", async () => {
  const { phone, tailscale } = open();
  await phone.TurnOnPhone(0);
  await phone.NewDeviceCode();
  const own = tailscale.proxy(8444)!;
  tailscale.put(8444, own, true);
  expect(await phone.PhoneAccess()).toMatchObject({ on: true, missing: "funnel", code: null });
  await expect(phone.NewDeviceCode()).rejects.toThrow("no device can get in");
  await expect(phone.TurnOnPhone(0)).rejects.toThrow("public internet");

  tailscale.config = {};
  tailscale.put(8444, "http://127.0.0.1:8001");
  expect(await phone.PhoneAccess()).toMatchObject({ on: true, missing: "taken", code: null });
  await phone.TurnOffPhone();
  expect(tailscale.proxy(8444)).toBe("http://127.0.0.1:8001");
});

it("answers again after a restart, and serves what Tailscale lost", async () => {
  const { phone, tailscale, settings, local, status } = open();
  await phone.TurnOnPhone(0);
  await phone.stop();
  expect(await status()).toBe(0);
  expect(tailscale.proxy(8444)).toBeDefined(); // it stays on
  tailscale.changes.length = 0;
  const again = open(tailscale, settings, local);
  await again.phone.start();
  expect([await again.status(), tailscale.changes]).toEqual([401, []]);
  await again.phone.stop();

  tailscale.config = {};
  await again.phone.start();
  expect(tailscale.proxy(8444)).toBe(`http://127.0.0.1:${local}`);
  expect(await again.phone.PhoneAccess()).toMatchObject({ on: true, missing: "" });
  await again.phone.stop();

  // Another program has the port on this computer now.
  await other(local);
  await again.phone.start();
  expect(tailscale.proxy(8444)).toBe(`http://127.0.0.1:${local + 1}`);
  expect(await again.phone.PhoneAccess()).toMatchObject({ on: true, missing: "", port: 8444 });
});

it("says so when the computer has another name, and changes nothing by itself", async () => {
  const { phone, tailscale, settings, local } = open();
  await phone.TurnOnPhone(0);
  await phone.stop();
  tailscale.changes.length = 0;
  tailscale.host = "other.example.ts.net";
  const again = open(tailscale, settings, local);
  await again.phone.start();
  expect(await again.phone.PhoneAccess()).toMatchObject({ on: true, missing: "serve", reason: expect.stringContaining("other.example.ts.net") });
  expect(tailscale.changes).toEqual([]);
  await again.phone.TurnOnPhone(0);
  expect(await again.phone.PhoneAccess()).toMatchObject({ on: true, missing: "", origin: "https://other.example.ts.net:8445" });
});

it("does not come on again when it is turned off or ends meanwhile", async () => {
  const { phone, tailscale, status, kept } = open();
  await Promise.all([phone.TurnOnPhone(0), phone.TurnOffPhone()]);
  expect([await status(), kept(), tailscale.proxy(8444)]).toEqual([0, null, undefined]);
  const on = phone.TurnOnPhone(0).catch(() => {});
  await phone.stop();
  await on;
  expect(await status()).toBe(0);
});

it("does not listen when the app ends while it asks Tailscale", async () => {
  const tailscale = new FakeTailscale();
  const { run } = tailscale;
  Object.assign(tailscale, { run: async (args: string[]) => (args[0] === "serve" && void phone.stop(), run(args)) });
  const { phone, status } = open(tailscale);
  await expect(phone.TurnOnPhone(0)).rejects.toThrow("the app ends");
  expect([await status(), tailscale.changes]).toEqual([0, []]);
});

it("stops at once, also while Tailscale does not answer", async () => {
  const tailscale = new FakeTailscale();
  const { run } = tailscale;
  const slow = Promise.withResolvers<void>();
  const serving = Promise.withResolvers<void>();
  Object.assign(tailscale, { run: async (args: string[]) => (args[1] === "--bg" && (serving.resolve(), await slow.promise), run(args)) });
  const { phone, status, kept } = open(tailscale);
  const on = phone.TurnOnPhone(0);
  await serving.promise;
  expect(await status()).toBe(401);
  const off = phone.TurnOffPhone();
  await vi.waitFor(async () => expect(await status()).toBe(0));
  slow.resolve();
  await Promise.all([on, off]);
  expect([await status(), kept(), tailscale.proxy(8444)]).toEqual([0, null, undefined]);
});

it("leaves the port when somebody put more on it", async () => {
  const { phone, tailscale } = open();
  await phone.TurnOnPhone(0);
  tailscale.config.Web!["computer.example.ts.net:8444"].Handlers["/more"] = { Proxy: "http://127.0.0.1:8001" };
  const before = structuredClone(tailscale.config);
  expect((await phone.PhoneAccess()).missing).toBe("taken");
  await phone.TurnOffPhone();
  expect(tailscale.config).toEqual(before);
});

it("says when Tailscale keeps the port after it was turned off", async () => {
  const { phone, tailscale, status, kept } = open();
  await phone.TurnOnPhone(0);
  tailscale.refusal = "Access denied: serve config denied";
  await expect(phone.TurnOffPhone()).rejects.toThrow("still has port 8444");
  expect([await status(), kept()]).toEqual([0, null]);
});

it("leaves the settings of the rest as they are", async () => {
  const { phone, settings } = open();
  changeSettings(settings, { repository: "/a", repositories: ["/a", "/b"] });
  await phone.TurnOnPhone(0);
  await phone.TurnOffPhone();
  expect(readSettings(settings)).toMatchObject({ repository: "/a", repositories: ["/a", "/b"], devices: null });
});

it("tells a paired phone what is new while it is on, and not a revoked one", async () => {
  const service = new PushService();
  const settings = join(tempDir(), "settings.json");
  const local = (next += 30);
  const things: Thing[] = [];
  const app = { client: () => ({ leave() {}, SetFocused: async () => {} }), Waiting: async () => [...things], Watched: () => false } as unknown as PhoneOptions["service"];
  const phone = new Phone({ settings, service: app, page: tempDir(), run: new FakeTailscale().run, local, request: service.request });
  onTestFinished(() => phone.stop());
  changeSettings(settings, { repositories: ["/home/ann/shop"] });
  await phone.TurnOnPhone(0);
  const post = (path: string, body: unknown, cookie = "") =>
    new Promise<{ cookie: string; body: string }>((resolve, reject) => {
      const headers = { host: "computer.example.ts.net:8444", origin: "https://computer.example.ts.net:8444", "tailscale-user-login": ann, cookie };
      const asked = request({ host: "127.0.0.1", port: local, method: "POST", path, agent: false, headers }, async (r) => {
        let text = "";
        for await (const chunk of r.setEncoding("utf8")) text += chunk;
        resolve({ cookie: r.headers["set-cookie"]?.[0].split(";")[0] ?? "", body: text });
      });
      asked.on("error", reject).end(JSON.stringify(body));
    });
  const { cookie } = await post("/pair", { code: (await phone.NewDeviceCode()).code, name: "Phone" });
  const browser = pushed("https://web.push.apple.com/secret-address");
  expect(JSON.parse((await post("/push/on", browser.to, cookie)).body)).toMatchObject({ ok: true, value: { on: true } });
  expect(JSON.stringify([await phone.PhoneAccess(), readSettings(settings)])).not.toContain("secret-address");

  const comes = async (n: number) => {
    await rest();
    things.push({ key: `question ${n}`, kind: "Question", plan: "bfc-1aaa", card: true, brief: false });
    phone.emit("work", { repository: "/home/ann/shop" } as Events["work"]);
    await rest();
  };
  const rest = () => new Promise((resolve) => setTimeout(resolve, 150));
  await comes(1);
  expect(service.told(browser)).toMatchObject([{ title: "Question", body: "shop · bfc-1aaa" }]);
  await phone.TurnOffPhone();
  await comes(2);
  expect(service.asked).toHaveLength(1);
  await phone.TurnOnPhone(0);
  await phone.RevokeDevice((await phone.PhoneAccess()).devices[0].id);
  await comes(3);
  expect(service.asked).toHaveLength(1);
});
