import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

/** Settings are kept between starts of the app. */
export interface Settings {
  /** The repository on the screen. */
  repository: string;
  /** The open repositories, as the list has them. An app before the list kept the last 5 of its menu here. */
  repositories: string[];
  /** The clones with plans that the app works on, which its next start resumes. */
  working: string[];
  /** Where paired devices reach the app; null while that is off. */
  devices: DeviceAccess | null;
}

export interface DeviceAccess {
  /** The port on this computer that `tailscale serve` passes requests to. */
  port: number;
  /** The address on the tailnet that it serves. */
  origin: string;
}

const empty: Settings = { repository: "", repositories: [], working: [], devices: null };

/** The folder of the app in the user config directory. */
export const appDir = (configDir: string) => join(configDir, "BeforeCode");

/** settingsPath is the settings.json of the app. */
export const settingsPath = (configDir: string) => join(appDir(configDir), "settings.json");

/** limitPath is the file of the limit of the Claude subscription, beside the settings: it is that of the person, not of a clone. */
export const limitPath = (settings: string) => join(dirname(settings), "limit.json");

/** devicesPath is the file of the paired devices, beside the settings. */
export const devicesPath = (settings: string) => join(dirname(settings), "devices.json");

/** notificationsPath is the file of the key for notifications and of what was told, beside the settings. */
export const notificationsPath = (settings: string) => join(dirname(settings), "notifications.json");

/** accessOf is the kept access when it is whole, else null: then it is off. */
function accessOf(kept: unknown): DeviceAccess | null {
  const { port, origin } = (kept ?? {}) as Partial<Record<keyof DeviceAccess, unknown>>;
  if (!Number.isInteger(port) || (port as number) < 1 || (port as number) > 65535 || typeof origin !== "string" || !URL.canParse(origin)) return null;
  const url = new URL(origin);
  return url.protocol === "https:" && url.origin === origin ? { port: port as number, origin } : null;
}

/** readSettings reads the kept settings; missing or unreadable ones are empty. */
export function readSettings(path: string): Settings {
  try {
    const kept = JSON.parse(readFileSync(path, "utf8")) as Partial<Record<keyof Settings, unknown>>;
    const { repository = "" } = kept;
    if (typeof repository !== "string") return empty;
    // An app before the list kept only the last repository.
    const listed = Array.isArray(kept.repositories) && kept.repositories.every((dir) => typeof dir === "string");
    const repositories = listed ? (kept.repositories as string[]) : repository ? [repository] : [];
    const working = Array.isArray(kept.working) ? kept.working.filter((dir) => typeof dir === "string") : [];
    return { repository, repositories, working, devices: accessOf(kept.devices) };
  } catch {
    return empty;
  }
}

/** changeSettings changes some settings and keeps the others. */
export function changeSettings(path: string, change: Partial<Settings>): void {
  const { repository, repositories, working, devices } = { ...readSettings(path), ...change };
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify({ repository, repositories, ...(working.length && { working }), ...(devices && { devices }) }, null, 2));
}
