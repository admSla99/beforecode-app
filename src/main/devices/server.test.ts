import { request as httpRequest, type IncomingMessage, type OutgoingHttpHeaders } from "node:http";
import { connect } from "node:net";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import type { Events } from "@shared/api";
import { tempDir, waitFor } from "../../../test/fake";
import { policy } from "../assets";
import { Devices } from "./devices";
import { backgrounds } from "./page";
import { DeviceServer, type ServerOptions } from "./server";

const origin = "https://computer.example.ts.net:8444";
const ann = "ann@example.com";

interface Said {
  status: number;
  headers: IncomingMessage["headers"];
  body: { ok: boolean; value?: unknown; error?: string };
}

/** open is a server with a service of spies, a paired device, and what a browser behind Tailscale sends. */
async function open(options: Partial<ServerOptions> = {}, html = "<p>The page</p>") {
  const client = { OpenRepository: vi.fn(async () => {}), SetFocused: vi.fn(async () => {}), ShowPlan: vi.fn(async () => {}), leave: vi.fn() };
  const run = {
    Plans: vi.fn(async (dir: string) => [{ title: dir }]),
    Approve: vi.fn(async () => ({})),
    SavePlan: vi.fn(async () => {}),
    SendToFirstmate: vi.fn(async () => 1),
    Repositories: vi.fn(async () => ["/a", "/b"]),
    SetFocused: vi.fn(async () => {}),
    Quit: vi.fn(async () => {}),
    OpenURL: vi.fn(async () => {}),
    CloseRepository: vi.fn(async () => {}),
  };
  const service = { ...run, client: vi.fn(() => client) };
  const devices = await Devices.read(join(tempDir(), "devices.json"));
  const list = ["/a", "/b"];
  const page = join(tempDir(), "page");
  mkdirSync(join(page, "assets"), { recursive: true });
  writeFileSync(join(page, "index.html"), html);
  writeFileSync(join(page, "sw.js"), "work();");
  mkdirSync(join(page, "icons"));
  writeFileSync(join(page, "icons", "192.png"), "icon");
  writeFileSync(join(page, "assets", "index-1.js"), "1");
  writeFileSync(join(page, "..", "secret.js"), "secret");
  const server = new DeviceServer({ page, service: service as unknown as ServerOptions["service"], devices, port: 0, origin, repositories: () => list, ...options });
  const port = await server.start();
  onTestFinished(() => server.stop());

  const browser: OutgoingHttpHeaders = { host: "computer.example.ts.net:8444", origin, "tailscale-user-login": ann };
  const start = (method: string, path: string, headers: OutgoingHttpHeaders, body?: string) =>
    new Promise<IncomingMessage>((resolve, reject) => {
      const sent = Object.fromEntries(Object.entries({ ...browser, ...headers }).filter(([, value]) => value !== undefined));
      const asked = httpRequest({ host: "127.0.0.1", port, method, path, headers: sent, agent: false }, resolve);
      asked.on("error", reject);
      asked.end(body);
    });
  const ask = async (method: string, path: string, headers: OutgoingHttpHeaders = {}, body?: unknown): Promise<Said> => {
    const response = await start(method, path, headers, body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body));
    let text = "";
    for await (const chunk of response.setEncoding("utf8")) text += chunk;
    return { status: response.statusCode!, headers: response.headers, body: JSON.parse(text) as Said["body"] };
  };
  const pair = async (name = "Phone") => {
    const { headers } = await ask("POST", "/pair", {}, { code: devices.newCode().code, name });
    return { cookie: headers["set-cookie"]![0].split(";")[0] };
  };
  /** events is an open stream: its text, and whether it ended. */
  const events = async (headers: OutgoingHttpHeaders) => {
    const response = await start("GET", "/events", { origin: undefined, ...headers });
    const stream = { response, text: "", ended: false };
    response.setEncoding("utf8").on("data", (chunk: string) => (stream.text += chunk));
    response.on("error", () => {}).on("close", () => (stream.ended = true));
    await waitFor(() => stream.text.includes("retry"));
    return stream;
  };
  const call = (name: string, args: unknown, headers: OutgoingHttpHeaders) => ask("POST", `/call/${name}`, headers, args);
  const text = async (path: string, headers: OutgoingHttpHeaders = {}) => {
    const response = await start("GET", path, { origin: undefined, ...headers });
    let body = "";
    for await (const chunk of response.setEncoding("utf8")) body += chunk;
    return { status: response.statusCode, headers: response.headers, body };
  };
  return { server, port, text, devices, service, client, list, ask, pair, events, call };
}

const ranNothing = (service: object) => {
  for (const [name, spy] of Object.entries(service)) expect(spy, name).not.toHaveBeenCalled();
};

describe("who gets in", () => {
  it("answers a paired device, as the window is answered", async () => {
    const { call, pair, service } = await open();
    const phone = await pair();
    expect(await call("Plans", ["/a"], phone)).toMatchObject({ status: 200, body: { ok: true, value: [{ title: "/a" }] }, headers: { "cache-control": "no-store" } });
    service.Approve.mockRejectedValueOnce(new Error("you may not approve"));
    expect((await call("Approve", ["/a", "x", ""], phone)).body).toEqual({ ok: false, error: "you may not approve" });
  });

  it("gives the secret in a cookie that no script and no other page has", async () => {
    const { ask, devices } = await open();
    const { headers, body } = await ask("POST", "/pair", {}, { code: devices.newCode().code, name: "Phone" });
    const [cookie, ...rest] = headers["set-cookie"]![0].split("; ");
    expect(rest).toEqual(expect.arrayContaining(["HttpOnly", "Secure", "SameSite=Strict", "Path=/"]));
    expect(rest.join()).not.toContain("Domain");
    expect(JSON.stringify(body)).not.toContain(cookie.split("=")[1]);
  });

  it.each<[string, OutgoingHttpHeaders]>([
    ["no login of Tailscale", { "tailscale-user-login": undefined }],
    ["an empty login", { "tailscale-user-login": "" }],
    ["a request from the public internet", { "tailscale-funnel-request": "?1" }],
    ["another host", { host: "127.0.0.1" }],
    ["the host on another port", { host: "computer.example.ts.net" }],
    ["another origin", { origin: "https://evil.example" }],
    ["the same host on another port", { origin: "https://computer.example.ts.net" }],
    ["no origin", { origin: undefined }],
    ["the origin null", { origin: "null" }],
    ["a page of the same site", { "sec-fetch-site": "same-site" }],
  ])("refuses %s, with a good secret and with a good code", async (_, headers) => {
    const { ask, call, pair, service, devices } = await open();
    const phone = await pair();
    expect(await call("Plans", ["/a"], { ...phone, ...headers })).toMatchObject({ status: 403, body: { ok: false } });
    const { code } = devices.newCode();
    expect((await ask("POST", "/pair", headers, { code, name: "Phone" })).status).toBe(403);
    expect(devices.list()).toHaveLength(1);
    ranNothing(service);
  });

  it("looks at the login before anything else", async () => {
    const { ask } = await open();
    const { body } = await ask("DELETE", "/nowhere", { "tailscale-user-login": undefined, host: "evil.example", origin: "https://evil.example" });
    expect(body.error).toBe("this is only for your tailnet");
  });

  it("refuses a stream that another page opens", async () => {
    const { ask, pair } = await open();
    const phone = await pair();
    expect((await ask("GET", "/events", { ...phone, origin: undefined, "sec-fetch-site": "same-site" })).status).toBe(403);
    expect((await ask("GET", "/events", { ...phone, origin: "https://evil.example" })).status).toBe(403);
  });

  it("refuses a device without its secret, or with the login of another person", async () => {
    const { ask, call, pair, service } = await open();
    const phone = await pair();
    for (const headers of [{}, { cookie: "__Host-beforecode=" }, { cookie: `${phone.cookie}x` }, { ...phone, "tailscale-user-login": "ben@example.com" }]) {
      expect((await call("Plans", ["/a"], headers)).status).toBe(401);
      expect((await ask("GET", "/events", headers)).status).toBe(401);
    }
    ranNothing(service);
  });

  it("ends the code after 5 wrong ones", async () => {
    const { ask, devices } = await open();
    const { code } = devices.newCode();
    for (let i = 0; i < 5; i++) expect((await ask("POST", "/pair", {}, { code: "WRONG", name: "Phone" })).status).toBe(403);
    expect((await ask("POST", "/pair", {}, { code, name: "Phone" })).status).toBe(403);
    expect((await ask("POST", "/pair", {}, { code: 1 })).status).toBe(400);
    expect((await ask("POST", "/pair", {}, "null")).status).toBe(400);
  });

  it("refuses a revoked device at once and ends its stream, not that of another", async () => {
    const { call, pair, events, server, devices, client } = await open();
    const [phone, tablet] = [await pair("Phone"), await pair("Tablet")];
    const [one, two] = [await events(phone), await events(tablet)];
    await server.revoke(devices.list().find((d) => d.name === "Phone")!.id);
    expect((await call("Plans", ["/a"], phone)).status).toBe(401);
    await waitFor(() => one.ended);
    expect(two.ended).toBe(false);
    expect(client.leave).toHaveBeenCalledOnce();
    expect((await call("Plans", ["/a"], tablet)).status).toBe(200);
  });

  it("runs nothing when the device is revoked while it sends a call", async () => {
    const { port, pair, server, devices, service } = await open();
    const { cookie } = await pair();
    const body = '["/a"]';
    const socket = connect(port, "127.0.0.1");
    let said = "";
    socket.on("data", (data) => (said += data.toString())).on("error", () => {});
    const seen = vi.spyOn(devices, "known");
    socket.write(`POST /call/Plans HTTP/1.1\r\nHost: computer.example.ts.net:8444\r\nOrigin: ${origin}\r\nTailscale-User-Login: ${ann}\r\nCookie: ${cookie}\r\nContent-Length: ${body.length}\r\n\r\n[`);
    await waitFor(() => seen.mock.calls.length > 0);
    await server.revoke(devices.list()[0].id);
    socket.write(body.slice(1));
    await waitFor(() => said !== "");
    expect(said).toContain("401");
    ranNothing(service);
    socket.destroy();
  });
});

describe("the page", () => {
  it("is there for a device that is not paired yet, and has no data", async () => {
    const { text, service } = await open();
    for (const site of ["none", "cross-site", "same-origin"]) {
      const page = await text("/?x=1", { "sec-fetch-site": site }); // from a code, a link, and a reload
      expect(page).toMatchObject({ status: 200, body: "<p>The page</p>", headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } });
      const rules = page.headers["content-security-policy"] as string;
      expect(rules).toBe(`${policy}; connect-src 'self'; manifest-src 'self'`);
      expect(rules).not.toMatch(/unsafe|\*|https?:/);
    }
    expect(await text("/assets/index-1.js")).toMatchObject({ status: 200, body: "1", headers: { "cache-control": expect.stringContaining("immutable") as string } });
    ranNothing(service);
  });

  it("is only for the tailnet, and has no other file", async () => {
    const { text } = await open();
    expect((await text("/", { "tailscale-user-login": undefined })).status).toBe(403);
    expect((await text("/", { host: "127.0.0.1" })).status).toBe(403);
    for (const path of ["/assets/../../secret.js", "/assets/..%2f..%2fsecret.js", "/assets/gone.js", "/assets/"]) {
      const { status, body } = await text(path);
      expect([path, status]).toEqual([path, 404]);
      expect(body).not.toContain("secret");
    }
    for (const path of ["/secret.js", "/index.html", "/devices.json"]) expect((await text(path)).status).toBe(401);
  });
});

describe("the page on a phone", () => {
  it("can be installed before it is paired, under the name of the computer, and tells nothing else", async () => {
    const { text, service } = await open({}, "<title>BeforeCode</title><p>The page</p>");
    // A browser asks for the manifest without the cookie.
    const { status, headers, body } = await text("/manifest.webmanifest", { "sec-fetch-site": "same-origin" });
    expect([status, headers["content-type"]]).toEqual([200, "application/manifest+json; charset=utf-8"]);
    const manifest = JSON.parse(body) as { icons: { src: string }[] };
    expect(manifest).toEqual({
      id: "/",
      name: "computer · BeforeCode",
      short_name: "computer",
      start_url: "/",
      scope: "/",
      display: "standalone",
      background_color: backgrounds.light,
      theme_color: backgrounds.light,
      icons: [192, 512].map((n) => ({ src: `/icons/${n}.png`, sizes: `${n}x${n}`, type: "image/png", purpose: "any maskable" })),
    });
    expect(await text("/icons/192.png", { "sec-fetch-site": "cross-site" })).toMatchObject({ status: 200, body: "icon", headers: { "content-type": "image/png", "cross-origin-resource-policy": "cross-origin" } });
    const page = await text("/");
    expect(page.body).toContain("<title>computer · BeforeCode</title>");
    expect(page.body).toContain('<meta name="apple-mobile-web-app-title" content="computer">');
    for (const rel of ["manifest", "apple-touch-icon"]) expect(page.body).toContain(`<link rel="${rel}" href="/`);
    expect(page.headers["content-security-policy"]).toContain("manifest-src 'self'");
    for (const path of ["/manifest.webmanifest", "/sw.js", "/icons/192.png"]) expect((await text(path, { "tailscale-user-login": undefined })).status, path).toBe(403);
    ranNothing(service);
  });

  it("has the colors of the app", () => {
    const css = readFileSync(join(import.meta.dirname, "../../renderer/src/style.css"), "utf8");
    expect([...css.matchAll(/--background: (#\w+);/g)].map((m) => m[1])).toEqual([backgrounds.light, backgrounds.dark]);
  });

  it("gives the service worker the page and its files", async () => {
    const { text } = await open();
    const { headers, body } = await text("/sw.js");
    expect(headers).toMatchObject({ "content-type": "text/javascript; charset=utf-8", "cache-control": "no-store" });
    const id = (await text("/")).headers["beforecode-page"];
    expect(id).toMatch(/^[0-9a-f]{16}$/);
    expect(body).toBe(`self.page=${JSON.stringify({ id, files: ["/assets/index-1.js"] })};\nwork();`);
  });

  it("is refused when it is older than the app, before anything runs", async () => {
    const { ask, call, pair, text, service, devices } = await open();
    const phone = await pair();
    const now = { "beforecode-page": (await text("/")).headers["beforecode-page"] as string };
    const old = { "beforecode-page": "0".repeat(16) };
    expect((await call("Plans", ["/a"], { ...phone, ...old })).status).toBe(412);
    expect((await ask("GET", "/events?page=0", { ...phone, origin: undefined })).status).toBe(412);
    expect((await ask("POST", "/pair", old, { code: devices.newCode().code, name: "Phone" })).status).toBe(412);
    expect(devices.list()).toHaveLength(1);
    ranNothing(service);
    expect((await call("Plans", ["/a"], { ...phone, ...now })).status).toBe(200);
  });
});

describe("what a device may do", () => {
  it("has no call that belongs to the computer, and none that is not one", async () => {
    const { call, pair, service } = await open();
    const phone = await pair();
    for (const [name, args] of [["Quit", []], ["OpenURL", ["https://example.com"]], ["CloseRepository", ["/a"]], ["RememberRepository", ["/a"]], ["ChooseRepository", []], ["client", []], ["constructor", []], ["InstallUpdate", []], ["Plans?x", ["/a"]], ["../pair", []]] as const) {
      expect((await call(name, args, phone)).status, name).toBe(404);
    }
    ranNothing(service);
  });

  it("checks the arguments as those of the window", async () => {
    const { call, pair, service } = await open();
    const phone = await pair();
    expect((await call("Plans", ["/a", "more"], phone)).body).toEqual({ ok: false, error: "Plans takes (string)" });
    expect((await call("Approve", ["/a", 1, ""], phone)).body).toMatchObject({ ok: false });
    for (const args of [{}, "[", "null", ""]) expect((await call("Plans", args, phone)).status).toBe(400);
    ranNothing(service);
  });

  it("sees no folder that is not in the list", async () => {
    const { call, pair, service, list } = await open();
    const phone = await pair();
    for (const dir of ["/c", "/a/", "/a/../c", "", ["/a"], null]) expect((await call("Plans", [dir], phone)).status).toBe(403);
    expect((await call("Plans", [], phone)).status).toBe(403);
    ranNothing(service);
    list.push("/c");
    expect((await call("Plans", ["/c"], phone)).status).toBe(200);
  });

  it("takes a long plan, and no endless body", async () => {
    const { ask, call, pair, service, devices } = await open();
    const phone = await pair();
    expect((await call("SavePlan", ["/a", "x", "é".repeat(200_000), "b".repeat(400_000)], phone)).body).toEqual({ ok: true });
    expect(service.SavePlan).toHaveBeenCalledWith("/a", "x", "é".repeat(200_000), "b".repeat(400_000));
    service.SavePlan.mockClear();
    // With the size said before, and without it.
    for (const more of [{ "content-length": String(2 * 1024 * 1024 + 1) }, { "transfer-encoding": "chunked" }]) {
      const said = await ask("POST", "/call/SavePlan", { ...phone, ...more }, "x".repeat(2 * 1024 * 1024 + 1)).catch(() => null);
      if (said) expect(said.status).toBe(413); // or the connection ended while it was sent
    }
    const { code } = devices.newCode();
    expect((await ask("POST", "/pair", {}, { code, name: "x".repeat(2000) })).status).toBe(413);
    ranNothing({ SavePlan: service.SavePlan });
  });

  it("logs nothing", async () => {
    const logs = (["log", "info", "warn", "error", "debug"] as const).map((name) => vi.spyOn(console, name));
    onTestFinished(() => logs.forEach((log) => log.mockRestore()));
    const { ask, call, pair, service } = await open();
    const phone = await pair();
    service.SendToFirstmate.mockRejectedValueOnce(new Error("no"));
    await call("SendToFirstmate", ["/a", "a secret plan"], phone);
    await ask("POST", "/pair", {}, { code: "WRONG", name: "Phone" });
    await call("Plans", "[", phone);
    for (const log of logs) expect(log).not.toHaveBeenCalled();
  });
});

describe("the events", () => {
  const work = (repository: string) => ({ repository, plans: [] }) as unknown as Events["work"];

  it("go to each device, for the repositories of the list", async () => {
    const { events, pair, server } = await open();
    const [one, two] = [await events(await pair()), await events(await pair())];
    server.emit("work", work("/elsewhere"));
    server.emit("work", work("/a"));
    server.emit("checks", { repository: "/b" });
    for (const stream of [one, two]) {
      await waitFor(() => stream.text.includes("checks"));
      expect(stream.text).toContain('event: work\ndata: {"repository":"/a","plans":[]}\n\nevent: checks\ndata: {"repository":"/b"}\n\n');
      expect(stream.text).not.toContain("elsewhere");
    }
    // One that went out of the list is told too.
    server.emit("repositories", { repository: "/elsewhere", repositories: ["/a", "/b"] });
    await waitFor(() => one.text.includes('event: repositories\ndata: {"repository":"/elsewhere"'));
    expect(one.response.headers["content-type"]).toBe("text/event-stream");
  });

  it("have the device say what it shows, until its last stream ends", async () => {
    const { events, pair, call, service, client } = await open();
    const phone = await pair();
    expect((await call("SetFocused", [true], phone)).status).toBe(409);
    const [one, two] = [await events(phone), await events(phone)];
    expect(service.client).toHaveBeenCalledOnce();
    await call("SetFocused", [true], phone);
    await call("ShowPlan", ["/a", "x"], phone);
    expect(client.SetFocused).toHaveBeenCalledWith(true);
    expect(client.ShowPlan).toHaveBeenCalledWith("/a", "x");
    expect(service.SetFocused).not.toHaveBeenCalled(); // that is the window's
    const other = await events(await pair("Tablet"));
    one.response.destroy();
    other.response.destroy();
    await waitFor(() => client.leave.mock.calls.length === 1);
    two.response.destroy();
    await waitFor(() => client.leave.mock.calls.length === 2);
  });

  it("say from time to time that the app is there", async () => {
    const { events, pair } = await open({ beat: 10 });
    const stream = await events(await pair());
    await waitFor(() => stream.text.split("event: beat\ndata: 1\n\n").length > 2);
  });

  it("end for a device that reads nothing", async () => {
    const { events, pair, server, client } = await open();
    const stream = await events(await pair());
    stream.response.pause();
    const big = { repository: "/a", text: "x".repeat(1024 * 1024) } as unknown as Events["turn"];
    await waitFor(() => (server.emit("turn", big), client.leave.mock.calls.length > 0));
  });
});

it("listens on this computer only, and stops without waiting for a device", async () => {
  const { server, events, pair, port, call } = await open();
  const phone = await pair();
  const stream = await events(phone);
  const idle = connect(port, "127.0.0.1").on("error", () => {});
  await new Promise((resolve) => idle.once("connect", resolve));
  expect(idle.remoteAddress).toBe("127.0.0.1");
  const inside = server as unknown as { server: { address(): { address: string } } };
  expect(inside.server.address().address).toBe("127.0.0.1");
  const began = Date.now();
  await server.stop();
  expect(Date.now() - began).toBeLessThan(2000);
  await waitFor(() => stream.ended);
  await expect(call("Plans", ["/a"], phone)).rejects.toThrow("ECONNREFUSED");
});

it("rejects when the port is taken", async () => {
  const { port } = await open();
  await expect(open({ port })).rejects.toThrow("EADDRINUSE");
});

describe("notifications", () => {
  const notifier = () => ({
    state: vi.fn(async () => ({ key: "k", on: true })),
    turnOn: vi.fn(async () => {}),
    turnOff: vi.fn(async () => {}),
    sent: vi.fn(),
  });

  it("are turned on and off by the device for itself alone", async () => {
    const spies = notifier();
    const { ask, pair, devices } = await open({ notifier: spies });
    const to = { endpoint: "https://fcm.googleapis.com/a", p256dh: "p", auth: "a" };
    expect((await ask("POST", "/push/on", {}, to)).status).toBe(401);
    const phone = await pair();
    const [{ id }] = devices.list();
    expect((await ask("POST", "/push/on", { ...phone, origin: "https://evil.example" }, to)).status).toBe(403);
    ranNothing(spies);
    expect(await ask("POST", "/push/state", phone, { endpoint: to.endpoint })).toMatchObject({ status: 200, body: { ok: true, value: { key: "k", on: true } } });
    expect(spies.turnOn).not.toHaveBeenCalled();
    await ask("POST", "/push/on", phone, to);
    await ask("POST", "/push/off", phone, null);
    expect([spies.turnOn.mock.calls, spies.turnOff.mock.calls]).toEqual([[[id, to]], [[id]]]);
    expect(spies.state.mock.calls).toEqual([[id, to.endpoint], [id, to.endpoint], [id, ""]]);
    spies.turnOn.mockRejectedValueOnce(new Error("no such service"));
    expect((await ask("POST", "/push/on", phone, to)).body).toEqual({ ok: false, error: "no such service" });
    expect((await ask("POST", "/push/else", phone, null)).status).toBe(404);
    expect((await ask("POST", "/push/on", phone, "x".repeat(5000))).status).toBe(413);
  });

  it("know which device a message to the First mate came from", async () => {
    const spies = notifier();
    const { call, pair, devices, service } = await open({ notifier: spies });
    const phone = await pair();
    service.SendToFirstmate.mockRejectedValueOnce(new Error("no"));
    await call("SendToFirstmate", ["/a", "Hello"], phone);
    expect(spies.sent).not.toHaveBeenCalled();
    await call("SendToFirstmate", ["/a", "Hello"], phone);
    expect(spies.sent.mock.calls).toEqual([[devices.list()[0].id, 1]]);
  });

  it("take a page for one in front only while it says so again and again", async () => {
    const { call, pair, devices, events, server, client } = await open({ lease: 300 });
    const phone = await pair();
    const [{ id }] = devices.list();
    const stream = await events(phone);
    expect(server.front(id)).toBe(false);
    for (let i = 0; i < 4; i++) {
      await call("SetFocused", [true], phone);
      await new Promise((resolve) => setTimeout(resolve, 120));
      expect(server.front(id)).toBe(true);
    }
    expect(client.SetFocused).not.toHaveBeenCalledWith(false);
    await waitFor(() => !server.front(id)); // the phone stopped it, and its stream looks open
    expect(client.SetFocused).toHaveBeenLastCalledWith(false);
    await call("SetFocused", [true], phone);
    await call("SetFocused", [false], phone);
    expect(server.front(id)).toBe(false);
    await call("SetFocused", [true], phone);
    stream.response.destroy();
    await waitFor(() => !server.front(id));
  });
});
