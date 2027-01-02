// The calls and events of the window for paired devices, over HTTP (ADR 0130).
// `tailscale serve` puts the port on the tailnet; the server itself is for this
// computer only. It writes no log: a request has secrets and the words of people.
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import type { Answer, Calls, EventName, Events, ServiceCalls } from "@shared/api";
import type { Device } from "@shared/phone";
import { scheme, serve, webPolicy } from "../assets";
import { answer } from "../ipc";
import type { ClientCalls } from "../service";
import { mayCall } from "./allowed";
import type { Devices } from "./devices";
import type { Notifier } from "./notify";
import { DevicePage } from "./page";

export interface ServerOptions {
  /** The calls of the app. client is for what each device says for itself. */
  service: ServiceCalls & { client(): ClientCalls };
  devices: Devices;
  /** The port on 127.0.0.1; 0 takes a free one. */
  port: number;
  /** The address that the devices open, such as https://computer.tailnet.ts.net:8444. */
  origin: string;
  /** The repositories of the list. A device sees no other folder. */
  repositories: () => string[];
  /** The folder of the built page. */
  page: string;
  /** Tells the devices what is new. Without it they can not turn that on. */
  notifier?: Pick<Notifier, "state" | "turnOn" | "turnOff" | "sent">;
  /** How long a page counts as in front after it said so, in ms. */
  lease?: number;
  /** How often a quiet stream says that it is there, in ms. */
  beat?: number;
}

/** A device whose stream of events is open. */
interface Joined {
  client: ClientCalls;
  streams: Set<ServerResponse>;
  /** Ends that its page is in front; null while it is not. */
  front: NodeJS.Timeout | null;
}

/** The sizes of a body in bytes: two whole plans for SavePlan, and a code with a name. */
const callSize = 2 * 1024 * 1024;
const pairSize = 1024;
const pushSize = 4096;
/** A stream with so many bytes unread is that of a device that went away. */
const unread = 4 * 1024 * 1024;
/** How long the cookie is kept, in s: 400 days, the most that a browser allows. */
const cookieTime = 400 * 24 * 60 * 60;
// A browser takes a cookie with this prefix only for this host, over HTTPS.
const cookie = "__Host-beforecode";

/** Refused is the answer to a request that runs nothing. */
class Refused extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

export class DeviceServer {
  private server: Server | null = null;
  private readonly joined = new Map<string, Joined>();
  private beating: NodeJS.Timeout | undefined;
  private readonly host: string;
  private page: DevicePage | null = null;

  constructor(private readonly options: ServerOptions) {
    this.host = new URL(options.origin).host;
  }

  /** port is where it listens, 0 before. */
  get port(): number {
    return (this.server?.address() as AddressInfo | null)?.port ?? 0;
  }

  /** start listens, and returns the port. It rejects when that is taken. */
  async start(): Promise<number> {
    // Once: what is answered belongs to this page, also when an update puts another one there.
    this.page ??= await DevicePage.read(this.options.page, this.host);
    const server = createServer((request, response) => void this.answer(request, response));
    this.server = server; // stop may come before it listens
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(this.options.port, "127.0.0.1", resolve);
    });
    this.beating = setInterval(() => this.send("event: beat\ndata: 1\n\n"), this.options.beat ?? 25_000);
    return this.port;
  }

  /** stop ends all streams and connections, and waits for no device. */
  async stop(): Promise<void> {
    const { server } = this;
    this.server = null;
    clearInterval(this.beating);
    if (server) {
      const closed = new Promise((resolve) => server.close(resolve));
      server.closeAllConnections();
      await closed;
    }
    await this.options.devices.idle();
  }

  /** emit tells an event to every device with an open stream, unless it is of a repository that is not in the list. That one went out of it is told too. */
  readonly emit = <K extends EventName>(name: K, data: Events[K]): void => {
    if (!this.joined.size || (name !== "repositories" && !this.options.repositories().includes(data.repository))) return;
    this.send(`event: ${name}\ndata: ${JSON.stringify(data)}\n\n`);
  };

  /** revoke takes a device away and ends its streams. */
  async revoke(id: string): Promise<void> {
    const revoked = this.options.devices.revoke(id);
    for (const stream of this.joined.get(id)?.streams ?? []) stream.destroy();
    await revoked;
  }

  /** front says whether the page of a device is in front. */
  front(id: string): boolean {
    return !!this.joined.get(id)?.front;
  }

  /**
   * focus keeps whether the page is in front. A page says so again and again:
   * a phone that is locked may stop it before it can say that it is not, and
   * its stream looks open for long.
   */
  private focus(joined: Joined, focused: boolean): void {
    clearTimeout(joined.front ?? undefined);
    joined.front = focused
      ? setTimeout(() => {
          joined.front = null;
          void joined.client.SetFocused(false);
        }, this.options.lease ?? 50_000)
      : null;
  }

  private send(text: string): void {
    for (const { streams } of this.joined.values()) {
      for (const stream of streams) {
        // It joins again when it is back, in place of reading all that it missed.
        if (stream.writableLength > unread) stream.destroy();
        else stream.write(text);
      }
    }
  }

  private async answer(request: IncomingMessage, response: ServerResponse): Promise<void> {
    response.setHeader("Cache-Control", "no-store");
    response.setHeader("X-Content-Type-Options", "nosniff");
    try {
      await this.route(request, response);
    } catch (e) {
      if (response.headersSent || response.destroyed) return void response.destroy();
      // What is left of the body is not read.
      response.setHeader("Connection", "close");
      if (e instanceof Refused) reply(response, e.status, { ok: false, error: e.message });
      else reply(response, 500, { ok: false, error: "the app could not answer" });
    }
  }

  private async route(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const login = this.admit(request);
    const { method, url = "" } = request;
    // The page itself has no data, and a browser opens it from a link or a code.
    const [path, query] = url.split("?", 2);
    if (method === "GET" && (this.page?.file(path) || path === "/" || /^\/(assets|icons)\//.test(path))) return this.file(path, response);
    this.ownPage(request);
    // EventSource sends no header. Who is no page says nothing.
    const page = request.headers["beforecode-page"] ?? new URLSearchParams(query).get("page");
    if (page !== null && page !== this.page?.id) throw new Refused(412, "this page is older than BeforeCode; load it again");
    if (method === "POST" && url === "/pair") return this.pair(request, response, login);
    const device = this.options.devices.known(secretOf(request), login);
    if (!device) throw new Refused(401, "this device is not paired");
    if (method === "GET" && path === "/events") return this.join(device, request, response);
    if (method === "POST" && url.startsWith("/push/")) return this.push(device, url.slice("/push/".length), request, response);
    if (method === "POST" && url.startsWith("/call/")) return this.call(device, url.slice("/call/".length), request, response);
    throw new Refused(404, "there is nothing here");
  }

  private async file(path: string, response: ServerResponse): Promise<void> {
    const made = this.page?.file(path);
    const file = made ? new Response(made.body, { headers: { "Content-Type": made.type, "Content-Security-Policy": webPolicy } }) : await serve(this.options.page, `${scheme}://app${path}`, webPolicy);
    file.headers.forEach((value, name) => response.setHeader(name, value));
    // The system of a phone may ask for the icon, and not the page.
    response.setHeader("Cross-Origin-Resource-Policy", path.startsWith("/icons/") ? "cross-origin" : "same-origin");
    if (path === "/") response.setHeader("BeforeCode-Page", this.page?.id ?? "");
    response.setHeader("Referrer-Policy", "no-referrer");
    // The name of an asset changes with what is in it.
    if (file.ok && path.startsWith("/assets/")) response.setHeader("Cache-Control", "private, max-age=31536000, immutable");
    response.writeHead(file.status);
    response.end(Buffer.from(await file.arrayBuffer()));
  }

  /** admit is the login of a request that came through the tailnet. */
  private admit({ headers }: IncomingMessage): string {
    // Tailscale sets the login itself and takes away one that was sent. A
    // request from the public internet (Funnel) has none.
    const login = headers["tailscale-user-login"];
    if (typeof login !== "string" || !login || headers["tailscale-funnel-request"] !== undefined) throw new Refused(403, "this is only for your tailnet");
    if (headers.host?.toLowerCase() !== this.host) throw new Refused(403, "this is not the address of the app");
    return login;
  }

  /** ownPage refuses what a page of another address asks for. */
  private ownPage({ headers, method }: IncomingMessage): void {
    // A browser sends Origin with each POST. With a GET of the page itself it
    // sends none, and says in Sec-Fetch-Site where that came from.
    const { origin } = headers;
    const site = headers["sec-fetch-site"];
    if (origin === undefined ? method !== "GET" : origin !== this.options.origin) throw new Refused(403, "another page may not call the app");
    if (site !== undefined && site !== "same-origin") throw new Refused(403, "another page may not call the app");
  }

  private async pair(request: IncomingMessage, response: ServerResponse, login: string): Promise<void> {
    const body = (await readBody(request, pairSize)) as { code?: unknown; name?: unknown } | null;
    if (typeof body?.code !== "string" || typeof body.name !== "string") throw new Refused(400, "give the code and a name");
    const secret = await this.options.devices.pair(body.code, body.name, login);
    if (!secret) throw new Refused(403, "this code is wrong or has ended; take a new one in the app");
    response.setHeader("Set-Cookie", `${cookie}=${secret}; Path=/; Max-Age=${cookieTime}; HttpOnly; Secure; SameSite=Strict`);
    reply(response, 200, { ok: true, value: null });
  }

  private join(device: Device, request: IncomingMessage, response: ServerResponse): void {
    const joined = this.joined.get(device.id) ?? { client: this.options.service.client(), streams: new Set(), front: null };
    this.joined.set(device.id, joined);
    joined.streams.add(response);
    response.on("close", () => {
      joined.streams.delete(response);
      if (joined.streams.size) return;
      this.focus(joined, false);
      joined.client.leave();
      this.joined.delete(device.id);
    });
    request.socket.setNoDelay(true);
    response.writeHead(200, { "Content-Type": "text/event-stream" });
    response.write("retry: 2000\n\n");
  }

  /** push is about the notifications of this device alone, so it is no call of the window. */
  private async push(device: Device, asked: string, request: IncomingMessage, response: ServerResponse): Promise<void> {
    const { notifier } = this.options;
    if (!notifier || !["state", "on", "off"].includes(asked)) throw new Refused(404, "there is nothing here");
    const body = (await readBody(request, pushSize)) as { endpoint?: unknown } | null;
    if (!this.options.devices.has(device.id)) throw new Refused(401, "this device is not paired");
    try {
      if (asked === "on") await notifier.turnOn(device.id, body);
      if (asked === "off") await notifier.turnOff(device.id);
      reply(response, 200, { ok: true, value: await notifier.state(device.id, typeof body?.endpoint === "string" ? body.endpoint : "") });
    } catch (e) {
      reply(response, 200, { ok: false, error: (e as Error).message });
    }
  }

  private async call(device: Device, called: string, request: IncomingMessage, response: ServerResponse): Promise<void> {
    const may = mayCall(called);
    if (!may) throw new Refused(404, "a device has no such call");
    const args = await readBody(request, callSize);
    if (!Array.isArray(args)) throw new Refused(400, "give the arguments as a list");
    // It may have been revoked while the body came.
    if (!this.options.devices.has(device.id)) throw new Refused(401, "this device is not paired");
    if (may.repository && !this.options.repositories().includes(args[0] as string)) throw new Refused(403, "this repository is not in the list of the app");
    const joined = this.joined.get(device.id);
    const client = joined?.client;
    const own = may.name === "OpenRepository" || may.name === "SetFocused" || may.name === "ShowPlan";
    // Without a stream nobody would say that the device went away.
    if (own && !client) throw new Refused(409, "open the events first");
    const answered = await answer((own ? client : this.options.service) as Partial<Calls>, may.name, args);
    if (answered.ok && may.name === "SetFocused" && joined?.streams.size) this.focus(joined, args[0] === true);
    if (answered.ok && may.name === "SendToFirstmate") this.options.notifier?.sent(device.id, answered.value as number);
    reply(response, 200, answered);
  }
}

function reply(response: ServerResponse, status: number, answer: Answer<unknown>): void {
  response.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  response.end(JSON.stringify(answer));
}

/** secretOf is the secret in the cookie, "" without one. */
function secretOf({ headers }: IncomingMessage): string {
  for (const pair of headers.cookie?.split(";") ?? []) {
    const [name, value = ""] = pair.trim().split("=");
    if (name === cookie) return value;
  }
  return "";
}

async function readBody(request: IncomingMessage, limit: number): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  // Not for await: leaving that destroys the socket before the answer.
  await new Promise<void>((resolve, reject) => {
    request.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size <= limit) return void chunks.push(chunk);
      request.pause();
      reject(new Refused(413, "this is too long"));
    });
    request.on("end", resolve);
    request.on("error", reject);
  });
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new Refused(400, "this is not JSON");
  }
}
