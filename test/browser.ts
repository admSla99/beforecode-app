import { vi } from "vitest";
import { calls } from "./window";
import type { CallName } from "../src/shared/api";

// A browser whose app answers with the mocks of test/window.ts, over fetch and EventSource.

/** Stream is the EventSource of the page; the test says what comes. */
export class Stream {
  static readonly CLOSED = 2;
  static all: Stream[] = [];
  static get last(): Stream {
    return Stream.all.at(-1)!;
  }
  readyState = 0;
  onopen = () => {};
  onerror = () => {};
  private readonly heard = new Map<string, (event: { data: string }) => void>();
  constructor(readonly url: string) {
    Stream.all.push(this);
    if (net.up) setTimeout(() => this.open());
  }
  addEventListener(name: string, listener: (event: { data: string }) => void) {
    this.heard.set(name, listener);
  }
  close() {
    this.readyState = 2;
  }
  open() {
    if (this.readyState === 2) return;
    this.readyState = 1;
    this.onopen();
  }
  /** fail is a connection that was lost, or with closed a refusal. */
  fail(closed = false) {
    this.readyState = closed ? 2 : 0;
    this.onerror();
  }
  say(name: string, data: unknown) {
    this.heard.get(name)?.({ data: JSON.stringify(data) });
  }
}

/** The key of the app for notifications. */
export const pushKey = "BAAB";

/** What the net and the app do. push is what the page asked about notifications, and subscribed the address that the app tells. silent is a net that refuses nothing and answers nothing. page is the one of the app, and pages are those that called. lose drops the answer of a call after it ran. */
export const net = { up: true, silent: false, paired: true, code: "ABCD2345", lose: null as CallName | null, pairs: [] as unknown[], push: [] as { path: string; body: unknown }[], subscribed: "", page: null as string | null, pages: [] as (string | undefined)[] };

const json = (status: number, body: object) => new Response(JSON.stringify(body), { status });

/** browser puts both in place; for beforeEach, after resetWindow. */
export function browser(): void {
  Object.assign(net, { up: true, silent: false, paired: true, lose: null, pairs: [], push: [], subscribed: "", page: null, pages: [] });
  Stream.all = [];
  delete (window as Partial<Window>).bfc;
  vi.stubGlobal("EventSource", Stream);
  vi.stubGlobal("fetch", async (path: string, { body, headers, signal }: { body: string; headers: Record<string, string>; signal: AbortSignal }) => {
    if (net.silent) return new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason as Error)));
    if (!net.up) throw new TypeError("Failed to fetch");
    const page = headers["BeforeCode-Page"];
    net.pages.push(page);
    if (net.page && page !== net.page) return json(412, { ok: false, error: "this page is older than BeforeCode" });
    const args = JSON.parse(body) as unknown;
    if (path === "/pair") {
      net.pairs.push(args);
      if ((args as { code: string }).code !== net.code) return json(403, { ok: false, error: "this code is wrong or has ended" });
      net.paired = true;
      return json(200, { ok: true, value: null });
    }
    if (!net.paired) return json(401, { ok: false, error: "this device is not paired" });
    if (path.startsWith("/push/")) {
      net.push.push({ path, body: args });
      const endpoint = (args as { endpoint?: string } | null)?.endpoint ?? "";
      if (path === "/push/on") net.subscribed = endpoint;
      if (path === "/push/off") net.subscribed = "";
      return json(200, { ok: true, value: { key: pushKey, on: !!endpoint && net.subscribed === endpoint } });
    }
    const name = path.replace("/call/", "") as CallName;
    try {
      const value = await calls[name](...(args as never[]));
      if (net.lose === name) throw new TypeError("Load failed");
      return json(200, { ok: true, value });
    } catch (e) {
      if (e instanceof TypeError) throw e;
      return json(200, { ok: false, error: (e as Error).message });
    }
  });
}

/** screenIs puts the page on a screen for which these queries are true. The result changes that while the page is open. */
export function screenIs(...queries: string[]): (...queries: string[]) => void {
  const changed = new Set<() => void>();
  vi.stubGlobal("matchMedia", (query: string) => ({
    get matches() {
      return queries.includes(query);
    },
    addEventListener: (_: string, listener: () => void) => changed.add(listener),
    removeEventListener: (_: string, listener: () => void) => changed.delete(listener),
  }));
  return (...next) => {
    queries = next;
    changed.forEach((listener) => listener());
  };
}
