import type { Ran, Run } from "../src/main/devices/tailscale";

interface Config {
  TCP?: Record<string, object>;
  Web?: Record<string, { Handlers: Record<string, { Proxy: string }> }>;
  AllowFunnel?: Record<string, boolean>;
}

/** FakeTailscale answers as tailscale 1.104 does, and keeps what it serves. A test changes how it is. */
export class FakeTailscale {
  installed = true;
  backend = "Running";
  host = "computer.example.ts.net";
  https = true;
  /** What `serve` says in place of serving. */
  refusal = "";
  config: Config = {};
  /** The runs that change something. */
  readonly changes: string[] = [];

  /** put serves something of somebody else. */
  put(port: number, proxy: string, funnel = false) {
    const at = `${this.host}:${port}`;
    this.config = {
      TCP: { ...this.config.TCP, [port]: { HTTPS: true } },
      Web: { ...this.config.Web, [at]: { Handlers: { "/": { Proxy: proxy } } } },
      AllowFunnel: { ...this.config.AllowFunnel, ...(funnel && { [at]: true }) },
    };
  }

  /** proxy is where a port leads, undefined for nowhere. */
  proxy(port: number): string | undefined {
    return this.config.Web?.[`${this.host}:${port}`]?.Handlers["/"]?.Proxy;
  }

  readonly run: Run = async (args) => {
    const said = (ok: boolean, text = ""): Ran => ({ ok, out: ok ? text : "", err: ok ? "" : text, installed: true });
    if (!this.installed) return { ok: false, out: "", err: "", installed: false };
    const line = args.join(" ");
    if (line === "status --json --peers=false") {
      return said(true, JSON.stringify({ BackendState: this.backend, Self: { DNSName: `${this.host}.`, TailscaleIPs: [] }, CertDomains: this.https ? [this.host] : null }));
    }
    if (line === "serve status --json") return said(true, JSON.stringify(this.config));
    this.changes.push(line);
    if (this.refusal) return said(false, this.refusal);
    const [, port, rest] = /^serve (?:--bg )?--https=(\d+) (.+)$/.exec(line) ?? [];
    if (!port) return said(false, "invalid argument format");
    if (rest !== "off") this.put(Number(port), rest);
    else {
      if (!this.proxy(Number(port))) return said(false, "error: failed to remove web serve: handler does not exist");
      delete this.config.TCP![port];
      delete this.config.Web![`${this.host}:${port}`];
    }
    return said(true);
  };
}
