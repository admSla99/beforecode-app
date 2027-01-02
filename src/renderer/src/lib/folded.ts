// Which repositories are folded in the list. It is kept by the page and not by
// the app, because a phone may fold others than the desktop.
const key = "folded";

export function readFolded(): string[] {
  try {
    const kept: unknown = JSON.parse(localStorage.getItem(key) ?? "[]");
    return Array.isArray(kept) ? kept.filter((dir) => typeof dir === "string") : [];
  } catch {
    return [];
  }
}

export function writeFolded(dirs: readonly string[]): void {
  try {
    localStorage.setItem(key, JSON.stringify(dirs));
  } catch {
    // It is only not kept.
  }
}
