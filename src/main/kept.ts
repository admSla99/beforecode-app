// Small files that the clone keeps between starts of the app. The app may end at
// any moment, so a file is either the old one or the new one, never a part.
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

/** readKept is what the file has, null without one that can be read. */
export const readKept = <T>(file: string): Promise<T | null> => readFile(file, "utf8").then((text) => JSON.parse(text) as T).catch(() => null);

/** writeKept replaces the file with the value. Two writes of one file must not meet. */
export const writeKept = (file: string, value: unknown, mode?: number) => writeWhole(file, JSON.stringify(value), mode);

/** onlyOwner is the mode of a file with secrets. Windows has none: there the folder is that of the person. */
export const onlyOwner = 0o600;

/** writeWhole is writeKept for a text. */
export async function writeWhole(file: string, text: string, mode?: number): Promise<void> {
  await mkdir(dirname(file), { recursive: true });
  await writeFile(`${file}.new`, text, { mode });
  for (let left = 10; ; left--) {
    try {
      return await rename(`${file}.new`, file);
    } catch (e) {
      // On Windows another program, such as a virus scanner, may have it open for a moment.
      if (!left) throw e;
      await sleep(50);
    }
  }
}
