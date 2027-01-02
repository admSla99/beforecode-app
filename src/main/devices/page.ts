// What a browser gets without being paired: the page, and what it needs to be
// installed on a phone (ADR 0136). It tells nothing but the name of the
// computer, which whoever asks has in the address already.
import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";

/** --background of style.css, in light and dark. */
export const backgrounds = { light: "#ffffff", dark: "#1c1c1e" };

const escape = (text: string) => text.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);

/** computerOf is the name of the computer in the tailnet, such as "computer" of computer.example.ts.net:8444. */
export const computerOf = (host: string): string => host.split(/[.:]/, 1)[0];

export interface PageFile {
  type: string;
  body: string;
}

export class DevicePage {
  private constructor(
    /** Which page this is. Another build has another one, when anything in the page changed. */
    readonly id: string,
    private readonly files: Map<string, PageFile>,
  ) {}

  /** read takes the built page in root for the devices that open it at host. A file that is missing is not there for them either. */
  static async read(root: string, host: string): Promise<DevicePage> {
    const text = (name: string) => readFile(join(root, name), "utf8").catch(() => "");
    const [html, worker, assets] = [await text("index.html"), await text("sw.js"), await readdir(join(root, "assets")).catch(() => [])];
    const computer = computerOf(host);
    const name = `${computer} · BeforeCode`;
    const files = new Map<string, PageFile>();

    const head = [
      // Under an icon there is place for one word, so that is the computer.
      `<meta name="apple-mobile-web-app-title" content="${escape(computer)}">`,
      `<meta name="theme-color" media="(prefers-color-scheme: light)" content="${backgrounds.light}">`,
      `<meta name="theme-color" media="(prefers-color-scheme: dark)" content="${backgrounds.dark}">`,
      `<link rel="manifest" href="/manifest.webmanifest">`,
      `<link rel="icon" href="/icons/192.png">`,
      `<link rel="apple-touch-icon" href="/icons/apple.png">`,
    ].join("\n    ");
    // The names of the assets in html change with what is in them.
    const id = createHash("sha256").update([html, head, worker].join("\0")).digest("hex").slice(0, 16);
    const page = html.replace(/<title>.*?<\/title>/, () => `<title>${escape(name)}</title>\n    <meta name="beforecode-page" content="${id}">\n    ${head}`);
    if (html) files.set("/", { type: "text/html; charset=utf-8", body: page });

    const icon = (size: number) => ({ src: `/icons/${size}.png`, sizes: `${size}x${size}`, type: "image/png", purpose: "any maskable" });
    const manifest = { id: "/", name, short_name: computer, start_url: "/", scope: "/", display: "standalone", background_color: backgrounds.light, theme_color: backgrounds.light, icons: [icon(192), icon(512)] };
    files.set("/manifest.webmanifest", { type: "application/manifest+json; charset=utf-8", body: JSON.stringify(manifest) });

    const kept = { id, files: assets.map((file) => `/assets/${file}`) };
    if (worker) files.set("/sw.js", { type: "text/javascript; charset=utf-8", body: `self.page=${JSON.stringify(kept)};\n${worker}` });
    return new DevicePage(id, files);
  }

  /** file is what stands at path, unless it is a file of the folder as it is. */
  file(path: string): PageFile | undefined {
    return this.files.get(path);
  }
}
