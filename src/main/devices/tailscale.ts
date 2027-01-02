// Tailscale on this computer, through its own command. Only serve and unserve
// change something, and only what the app put there itself (ADR 0133).
import { execFile } from "node:child_process";
import { connect } from "node:net";
import { userInfo } from "node:os";
import type { Missing } from "@shared/phone";

/** What a run of tailscale said. installed is false when there is none. */
export interface Ran {
  ok: boolean;
  out: string;
  err: string;
  installed: boolean;
}
/** Run runs tailscale without a shell. */
export type Run = (args: string[]) => Promise<Ran>;

/** Where the installers put it. An app that is not started from a terminal may not have it in PATH. */
const places = ["tailscale", ...(process.platform === "win32" ? ["C:\\Program Files\\Tailscale\\tailscale.exe"] : process.platform === "darwin" ? ["/usr/local/bin/tailscale", "/opt/homebrew/bin/tailscale", "/Applications/Tailscale.app/Contents/MacOS/Tailscale"] : ["/usr/bin/tailscale", "/usr/sbin/tailscale"])];

export const runTailscale: Run = async (args) => {
  for (const place of places) {
    const ran = await new Promise<Ran>((resolve) => {
      // `serve` waits for the developer when the tailnet does not allow it yet, so it gets a time.
      const env = { ...process.env, TAILSCALE_BE_CLI: "1" }; // the app of macOS is its own command
      const child = execFile(place, args, { windowsHide: true, timeout: 15_000, maxBuffer: 16 * 1024 * 1024, env }, (error, out, err) =>
        resolve({ ok: !error, out, err: err.trim() || (error?.message ?? ""), installed: (error as NodeJS.ErrnoException | null)?.code !== "ENOENT" }),
      );
      child.stdin?.end();
    });
    if (ran.installed) return ran;
  }
  return { ok: false, out: "", err: "", installed: false };
};

interface ServeConfig {
  TCP?: Record<string, unknown>;
  Web?: Record<string, { Handlers?: Record<string, { Proxy?: string }> }>;
  AllowFunnel?: Record<string, boolean>;
  /** What a `tailscale serve` without --bg serves while it runs. */
  Foreground?: Record<string, ServeConfig>;
}

/** What is in the way, for PhoneState. */
export interface Lack {
  missing: Missing;
  reason: string;
  link: string;
  command: string;
}
export const lack = (missing: Missing, more: Partial<Lack> = {}): Lack => ({ missing, reason: "", link: "", command: "", ...more });

/** Tailnet is what Tailscale says of this computer, when it is ready. */
export class Tailnet {
  constructor(readonly host: string, private readonly addresses: string[], private readonly config: ServeConfig) {}

  private get all(): ServeConfig[] {
    return [this.config, ...Object.values(this.config.Foreground ?? {})];
  }

  /** funnel says whether the port is on the public internet. */
  funnel(port: number): boolean {
    return this.all.some((one) => one.AllowFunnel?.[`${this.host}:${port}`]);
  }

  /** served says whether Tailscale has anything on the port. */
  served(port: number): boolean {
    return this.all.some((one) => !!one.TCP?.[port] || Object.keys(one.Web ?? {}).some((at) => at.endsWith(`:${port}`)));
  }

  /** ours says whether the port has what the app puts there, and nothing else. */
  ours(port: number, local: number): boolean {
    const handlers = this.config.Web?.[`${this.host}:${port}`]?.Handlers ?? {};
    return Object.keys(handlers).length === 1 && handlers["/"]?.Proxy === target(local);
  }

  /** busy says whether a program of this computer answers on the port, which Tailscale would take from it. */
  async busy(port: number): Promise<boolean> {
    return (await Promise.all(["127.0.0.1", ...this.addresses].map((address) => answers(address, port)))).includes(true);
  }
}

const target = (local: number) => `http://127.0.0.1:${local}`;

const answers = (host: string, port: number) =>
  new Promise<boolean>((resolve) => {
    const socket = connect({ host, port, timeout: 500 });
    const end = (answered: boolean) => (socket.destroy(), resolve(answered));
    socket.once("connect", () => end(true)).once("error", () => end(false)).once("timeout", () => end(false));
  });

/** readTailnet reads how Tailscale is, and changes nothing. */
export async function readTailnet(run: Run): Promise<Tailnet | Lack> {
  const status = await run(["status", "--json", "--peers=false"]);
  if (!status.installed) return lack("install", { link: "https://tailscale.com/download" });
  if (!status.ok) return lack("signin", { reason: status.err });
  const { BackendState, Self, CertDomains } = JSON.parse(status.out) as { BackendState?: string; Self?: { DNSName?: string; TailscaleIPs?: string[] }; CertDomains?: string[] | null };
  const host = (Self?.DNSName ?? "").replace(/\.$/, "").toLowerCase();
  if (BackendState !== "Running") return lack("signin");
  if (!host || !CertDomains?.length) return lack("https", { link: "https://login.tailscale.com/admin/dns" });
  const served = await run(["serve", "status", "--json"]);
  if (!served.ok) throw new Error(`Tailscale does not say what it serves: ${served.err}`);
  return new Tailnet(host, Self?.TailscaleIPs ?? [], (JSON.parse(served.out || "{}") ?? {}) as ServeConfig);
}

/** serve puts the port of the app on the tailnet, and keeps it there after a restart. null when it did. */
export async function serve(run: Run, port: number, local: number): Promise<Lack | null> {
  const ran = await run(["serve", "--bg", `--https=${port}`, target(local)]);
  if (ran.ok) return null;
  const said = `${ran.out}\n${ran.err}`;
  if (/access denied/i.test(said)) return lack("permission", { command: process.platform === "linux" ? `sudo tailscale set --operator=${userInfo().username}` : "" });
  const link = /https:\/\/login\.tailscale\.com\/\S+/.exec(said)?.[0];
  if (link) return lack("https", { link });
  return lack("serve", { reason: ran.err });
}

/** unserve takes the port off the tailnet. The caller knows that it is the app's. */
export async function unserve(run: Run, port: number): Promise<void> {
  const ran = await run(["serve", `--https=${port}`, "off"]);
  if (!ran.ok) throw new Error(ran.err);
}
