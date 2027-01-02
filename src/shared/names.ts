// What the folders of the list are called, in the window and in a notification.

/** nameOf is the last folder of a path of any system. */
export const nameOf = (dir: string) => dir.split(/[\\/]/).filter(Boolean).at(-1) ?? dir;

/** namesOf is what each folder is called in the list: two with the same name have the folder above it too. */
export function namesOf(dirs: readonly string[]): string[] {
  return dirs.map((dir) => (dirs.filter((other) => nameOf(other) === nameOf(dir)).length > 1 ? dir.split(/[\\/]/).filter(Boolean).slice(-2).join("/") : nameOf(dir)));
}

/** dirOf is the folder that was called name when the list may have been another one, or undefined. */
export const dirOf = (dirs: readonly string[], name: string): string | undefined => dirs[namesOf(dirs).indexOf(name)] ?? dirs.find((dir) => nameOf(dir) === nameOf(name));
