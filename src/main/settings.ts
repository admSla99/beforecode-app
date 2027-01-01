import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

/** Settings are kept between starts of the app. */
export interface Settings {
  repository: string;
  /** The repositories opened last, the newest first. */
  repositories: string[];
  /** The repositories that are open, which its next start opens again. */
  open: string[];
  /** The clones with plans that the app works on, which its next start resumes. */
  working: string[];
}

const empty: Settings = { repository: "", repositories: [], open: [], working: [] };

/** The folder of the app in the user config directory. */
export const appDir = (configDir: string) => join(configDir, "BeforeCode");

/** settingsPath is the settings.json of the app. */
export const settingsPath = (configDir: string) => join(appDir(configDir), "settings.json");

/** limitPath is the file of the limit of the Claude subscription, beside the settings: it is that of the person, not of a clone. */
export const limitPath = (settings: string) => join(dirname(settings), "limit.json");

/** readSettings reads the kept settings; missing or unreadable ones are empty. */
export function readSettings(path: string): Settings {
  try {
    const kept = JSON.parse(readFileSync(path, "utf8")) as Partial<Record<keyof Settings, unknown>>;
    const { repository = "" } = kept;
    if (typeof repository !== "string") return empty;
    // An app before the list kept only the last repository.
    const listed = Array.isArray(kept.repositories) && kept.repositories.every((dir) => typeof dir === "string");
    const repositories = listed ? (kept.repositories as string[]) : repository ? [repository] : [];
    const folders = (kept: unknown) => (Array.isArray(kept) ? kept.filter((dir) => typeof dir === "string") : []);
    return { repository, repositories, open: folders(kept.open), working: folders(kept.working) };
  } catch {
    return empty;
  }
}

/** changeSettings changes some settings and keeps the others. */
export function changeSettings(path: string, change: Partial<Settings>): void {
  const { repository, repositories, open, working } = { ...readSettings(path), ...change };
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify({ repository, repositories, ...(open.length && { open }), ...(working.length && { working }) }, null, 2));
}
