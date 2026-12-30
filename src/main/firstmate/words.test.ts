import { expect, it } from "vitest";
import { quotes, sentences } from "./words";

// The cases of words_test.go.
it.each([
  ["Approve it. Then build v0.9 now!", ["Approve it", "Then build v0.9 now"]],
  ["schváľ ten plán\nďakujem", ["schváľ ten plán", "ďakujem"]],
  ["“Approve it.” he said", ["Approve it", "he said"]],
  ["  ...  ", []],
  ["これを承認して。次へ", ["これを承認して", "次へ"]],
])("splits %j into its sentences", (text, want) => expect(sentences(text)).toEqual(want));

it.each([
  ["Do not approve it.", "approve it", false],
  ["Approve the  payments plan, please!", "Approve the payments plan, please", true],
  ["Approve it. Then build it. Thanks.", "Approve it. Then build it.", true],
  ["Approve it. Thanks. Then build it.", "Approve it. Then build it.", false],
  ["Approve it", "approve it", false],
  ["Approve it", " . ", false],
])("of %j the words %j are whole sentences: %j", (message, words, want) => expect(quotes(message, words)).toBe(want));
