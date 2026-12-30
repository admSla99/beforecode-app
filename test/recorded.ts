import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/**
 * recorded gives the answers that bfc 0.12.0 gave once, from
 * test/recorded/<name>.json, so that a test compares with them without bfc. An
 * answer comes from live, and so from bfc itself, when the plans are others than
 * those of the recording, and with RECORD=1, which also writes it down.
 */
export function recorded(name: string, usual = true) {
  const file = join(import.meta.dirname, "recorded", `${name}.json`);
  const answers = (existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {}) as Record<string, unknown>;
  return async <T>(key: string, live: () => Promise<T>): Promise<T> => {
    if (usual && !process.env.RECORD && key in answers) return answers[key] as T;
    if (usual && !process.env.RECORD) throw new Error(`${file} has no ${JSON.stringify(key)}; record it with RECORD=1`);
    const answer = await live();
    if (usual) {
      answers[key] = answer;
      writeFileSync(file, JSON.stringify(Object.fromEntries(Object.entries(answers).sort(([a], [b]) => (a < b ? -1 : 1))), null, 1).replace(/\n\s*/g, (gap) => (gap.length <= 3 ? "\n" : "")) + "\n");
    }
    return answer;
  };
}
