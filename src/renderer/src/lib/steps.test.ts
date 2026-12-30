import { expect, it } from "vitest";
import { entryWords, sessionEntries, toolWords } from "./steps";

// Plan bfc-hpc6 AC-8: a tool call is one line in plain words.
it.each([
  ["Bash", { command: "git log --oneline\ngit status", description: "x" }, "Runs git log --oneline"],
  ["Bash", { command: "cd /c/work && go test ./..." }, "Runs go test ./..."],
  ["Bash", { command: '\n  cd "C:/my work" && git add -A && git commit -m x' }, "Runs git add -A && git commit -m x"],
  ["Bash", {}, "Runs a command"],
  ["Read", { file_path: "C:\\work\\cmd\\run.go" }, "Reads run.go"],
  ["Edit", { file_path: "/work/cmd/run.go", old_string: "a" }, "Edits run.go"],
  ["Write", { file_path: "docs/new.md", content: "x" }, "Writes new.md"],
  ["NotebookEdit", { notebook_path: "a/b.ipynb" }, "Edits b.ipynb"],
  ["Grep", { pattern: "func main", path: "cmd/bfc" }, "Searches for “func main” in bfc"],
  ["Grep", { pattern: "x" }, "Searches for “x”"],
  ["Glob", { pattern: "**/*.go" }, "Looks for the files **/*.go"],
  ["WebFetch", { url: "https://example.com/a" }, "Opens https://example.com/a"],
  ["WebSearch", { query: "go 1.27" }, "Searches the web for “go 1.27”"],
  ["TodoWrite", { todos: [] }, "Updates its list"],
  ["Skill", { skill: "tdd" }, "Follows the skill tdd"],
  ["mcp__github__get_issue", { n: 1 }, "Uses get_issue of github"],
  ["mcp__beforecode__read_plan", { id: "bfc-1aaa" }, "Reads the plan bfc-1aaa"],
  ["mcp__beforecode__ask_question", { id: "bfc-1aaa", question: "Which cards?\nAll?" }, "Asks on bfc-1aaa: Which cards?"],
  ["mcp__beforecode__take_gate", { id: "bfc-1aaa", gate: "approve" }, "Approves bfc-1aaa"],
  ["mcp__beforecode__take_gate", { id: "bfc-1aaa", gate: "close" }, "Asks you to close bfc-1aaa"],
  ["mcp__beforecode__read_repository", { what: "ci-log", target: "42" }, "Reads ci log 42"],
  ["mcp__beforecode__new_one", {}, "Uses new_one of beforecode"],
  ["Teleport", { to: "x" }, "Uses Teleport"],
  ["Read", { file_path: 7 }, "Reads a file"],
])("%s %j reads as %s", (tool, input, words) => {
  expect(toolWords(tool, input)).toBe(words);
});

const entry = (kind: string, over: object = {}) => ({ at: null, kind, text: "", tool: "", tool_id: "", input: {}, ...over });

it("says a text by its first line", () => {
  expect(entryWords(entry("text", { text: "\nReading the plan.\nThen more." }))).toBe("Reading the plan.");
  expect(entryWords(entry("tool_use", { tool: "Read", input: { file_path: "a/b.go" } }))).toBe("Reads b.go");
});

it("leaves out a result that repeats the last text, and blank entries", () => {
  const list = [entry("text", { text: "Done." }), entry("result", { text: "Done." }), entry("text", { text: " " }), entry("bfc", { text: "merged" }), entry("result", { text: "Other." })];
  expect(sessionEntries(list).map((e) => [e.kind, e.text])).toEqual([["text", "Done."], ["bfc", "merged"], ["result", "Other."]]);
});
