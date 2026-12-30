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

/** What bfc says, and what the app says in its place, because there is no command to name any more. */
const words: [RegExp, string][] = [
  [/no write to refs\/beforecode\/ except through bfc: /g, "no write to refs/beforecode/: "],
  [/which only bfc writes/g, "which only BeforeCode writes"],
  [/has no plan\.md yet; write it with bfc edit bfc-[0-9a-z]+/g, "has no plan.md yet; the Grill writes it"],
  [/cannot be submitted; fix plan\.md with bfc edit bfc-[0-9a-z]+:/g, "cannot be submitted; plan.md has to be fixed:"],
  [/; answer (?:them|it) with bfc reply <ULID> before approving:/g, " to answer before approving:"],
  [/to take it back for changes use bfc withdraw/g, "to take it back for changes, withdraw it"],
  [/to send it back use bfc request-changes/g, "to send it back, request changes"],
  [/; see bfc doctor|; run bfc doctor|; bfc ready lists the open Tasks|; bfc show (?:bfc-[0-9a-z]+|<id>) lists (?:its Tasks|the open Questions of a plan)|; bfc list shows the plans/g, ""],
  [/answer it with bfc reply/g, "answer it"],
];

/** inOurWords is an answer of bfc with the words of the app. */
export const inOurWords = <T>(said: T): T => JSON.parse(words.reduce((text, [theirs, ours]) => text.replace(theirs, ours), JSON.stringify(said))) as T;
