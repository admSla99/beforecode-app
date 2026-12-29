// What an agent does, in plain words: one line for each tool call. It knows no
// React, so that the crewmates (#322) and the First mate (#321) can share it.
import type { CrewEntry } from "@shared/types";

type Input = Record<string, unknown>;

const text = (value: unknown): string => (typeof value === "string" ? value.trim() : "");
const firstLine = (value: string): string => value.trim().split("\n")[0].trim();

/** fileOf is the last part of a path of any system, "" without one. */
const fileOf = (path: unknown): string => text(path).split(/[\\/]/).filter(Boolean).at(-1) ?? "";

/** commandOf is the first line of a shell command, without the change of directory that agents put before it. */
const commandOf = (command: unknown): string => firstLine(text(command).replace(/^cd\s+(?:"[^"]*"|'[^']*'|[^\s&|;]+)\s*&&\s*/, ""));

const words: Record<string, (input: Input) => string> = {
  Bash: (i) => `Runs ${commandOf(i.command) || "a command"}`,
  Read: (i) => `Reads ${fileOf(i.file_path) || "a file"}`,
  Edit: (i) => `Edits ${fileOf(i.file_path) || "a file"}`,
  MultiEdit: (i) => `Edits ${fileOf(i.file_path) || "a file"}`,
  NotebookEdit: (i) => `Edits ${fileOf(i.notebook_path) || "a notebook"}`,
  Write: (i) => `Writes ${fileOf(i.file_path) || "a file"}`,
  Grep: (i) => `Searches for “${text(i.pattern)}”${fileOf(i.path) && ` in ${fileOf(i.path)}`}`,
  Glob: (i) => `Looks for the files ${text(i.pattern)}`,
  WebFetch: (i) => `Opens ${text(i.url) || "a page"}`,
  WebSearch: (i) => `Searches the web for “${text(i.query)}”`,
  TodoWrite: () => "Updates its list",
  Skill: (i) => `Follows the skill ${text(i.skill)}`.trim(),
};

/** The tools of the app, which the First mate has (src/main/firstmate/tools.ts). */
const own: Record<string, (input: Input) => string> = {
  list_plans: () => "Lists the plans",
  read_plan: (i) => `Reads the plan ${text(i.id)}`,
  read_inbox: () => "Reads what waits for you",
  write_intent: (i) => (text(i.id) ? `Writes the Intent of ${text(i.id)}` : `Writes a new plan: ${text(i.title)}`),
  ask_question: (i) => `Asks on ${text(i.id)}: ${firstLine(text(i.question))}`,
  comment: (i) => `Comments on ${text(i.id)}: ${firstLine(text(i.text))}`,
  run_grill: (i) => `Runs the Grill of ${text(i.id)}`,
  take_gate: (i) => `${{ submit: "Submits", approve: "Approves", withdraw: "Withdraws", "request-changes": "Requests changes to", close: "Asks you to close", done: "Asks you to finish" }[text(i.gate)] ?? "Decides on"} ${text(i.id)}`,
  start_work: (i) => `Starts the work on ${text(i.id)}`,
  read_crew: (i) => (text(i.crewmate) ? `Reads the session of ${text(i.crewmate)}` : "Looks at the crewmates"),
  steer_crewmate: (i) => `Says to ${text(i.crewmate)}: ${firstLine(text(i.text))}`,
  stop_crewmate: (i) => `Stops ${text(i.crewmate)}`,
  start_question: (i) => `Sends a crewmate to find out: ${firstLine(text(i.goal))}`,
  close_crewmate: (i) => `Closes ${text(i.crewmate)}`,
  resume_work: () => "Resumes what waits at the limit",
  read_repository: (i) => `Reads ${text(i.what).replaceAll("-", " ") || "the repository"} ${text(i.target)}`.trim(),
  read_usage: (i) => `Reads the cost${text(i.id) && ` of ${text(i.id)}`}`,
};

/** toolWords is a tool call in one line. */
export function toolWords(tool: string, input: Input): string {
  const say = Object.hasOwn(words, tool) ? words[tool] : undefined;
  if (say) return say(input);
  const mcp = /^mcp__(.+?)__(.+)$/.exec(tool);
  if (mcp?.[1] === "beforecode" && Object.hasOwn(own, mcp[2])) return own[mcp[2]](input);
  return mcp ? `Uses ${mcp[2]} of ${mcp[1]}` : `Uses ${tool || "a tool"}`;
}

/** entryWords is an entry of a session in one line. */
export const entryWords = (entry: Pick<CrewEntry, "kind" | "text" | "tool" | "input">): string => (entry.kind === "tool_use" ? toolWords(entry.tool, entry.input) : firstLine(entry.text));

/** sessionEntries leaves out what says nothing: a blank entry, and a result that repeats the last text. */
export function sessionEntries(entries: CrewEntry[]): CrewEntry[] {
  let said = "";
  return entries.filter((e) => {
    if (e.kind === "tool_use") return true;
    const now = e.text.trim();
    if (!now || (e.kind === "result" && now === said)) return false;
    if (e.kind === "text") said = now;
    return true;
  });
}
