// What plan.md says: its sections, Tasks, acceptance criteria and headings, and
// what keeps it from review (ADR 0002 section 6, ADR 0013 section 3 and ADR
// 0038 of admSla99/BeforeCode).
import type { Ref } from "@shared/types";
import { trim } from "./format";

const requiredSections = ["Context", "Approach", "Affected areas", "Out of scope", "Tasks", "Acceptance criteria"];

/** The sections whose list items carry stable IDs. */
const itemSections: Record<string, { pattern: RegExp; prefix: string; noun: string }> = {
  "acceptance criteria": { pattern: /^- AC-([1-9][0-9]*):(?: ([^\n]*))?$/, prefix: "AC-", noun: "an acceptance criterion" },
  tasks: { pattern: /^- T-([1-9][0-9]*):(?: ([^\n]*))?$/, prefix: "T-", noun: "a task" },
};

interface Item {
  id: string;
  text: string;
  line: number;
  after: string;
  /** 0 without an after: line. */
  afterLine: number;
}

const isFence = (trimmed: string) => trimmed.startsWith("```") || trimmed.startsWith("~~~");
const linesOf = (plan: string) => plan.replaceAll("\r\n", "\n").split("\n");
const at = (line: number, message: string) => `line ${line}: ${message}`;

/** scan reads the items with IDs of plan.md and lists its problems. */
export function scan(plan: string): { criteria: Item[]; tasks: Item[]; problems: string[] } {
  const items: Record<string, Item[]> = { "acceptance criteria": [], tasks: [] };
  const problems: string[] = [];
  const sections = new Set<string>();
  const seen = new Map<string, number>();
  let section = ""; // the current one, when its items have IDs
  let [inComment, inFence, itemFence] = [false, false, false];
  let item: Item | null = null; // the one that indented lines extend
  let blanks = 0; // empty lines since its last line
  const close = () => {
    if (!item) return;
    if (!item.text) problems.push(at(item.line, `${item.id} has no text`));
    items[section].push(item);
    [item, blanks, itemFence] = [null, 0, false];
  };

  for (const [i, line] of linesOf(plan).entries()) {
    const n = i + 1;
    const trimmed = trim(line);
    const fence = isFence(trimmed);
    if (item) {
      if (!trimmed && !itemFence) {
        blanks++;
        continue;
      }
      if (itemFence || line.startsWith("  ")) {
        if (section === "tasks" && !itemFence && trimmed.startsWith("after:")) {
          if (item.afterLine) problems.push(at(n, `${item.id} after: has more than one line`));
          item.after = trim(trimmed.slice("after:".length));
          item.afterLine = n;
        }
        item.text = item.text ? item.text + "\n".repeat(blanks + 1) + trimmed : trimmed;
        blanks = 0;
        if (fence) itemFence = !itemFence;
        continue;
      }
      close();
    }
    if (fence) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    if (inComment || trimmed.startsWith("<!--")) {
      inComment = !line.includes("-->");
      continue;
    }
    const heading = /^##[\t\n\f\r ]+([^\n]*?)[\t\n\f\r ]*$/.exec(line);
    if (heading) {
      const name = heading[1].toLowerCase();
      sections.add(name);
      section = Object.hasOwn(itemSections, name) ? name : "";
      continue;
    }
    if (!section || !/^(?:[-*+]|[0-9]+[.)])(?:[\t\n\f\r ]|$)/.test(line)) continue;
    const { pattern, prefix, noun } = itemSections[section];
    const found = pattern.exec(line);
    if (!found) {
      problems.push(at(n, `not ${noun}: ${JSON.stringify(line)}; write "- ${prefix}<n>: <text>"`));
      continue;
    }
    const id = prefix + found[1];
    const text = trim(found[2] ?? "");
    const first = seen.get(id);
    if (first) {
      problems.push(at(n, `${id} is used more than once (first on line ${first})`));
      if (!text) problems.push(at(n, `${id} has no text`));
      continue;
    }
    seen.set(id, n);
    item = { id, text, line: n, after: "", afterLine: 0 };
  }
  close();
  for (const name of requiredSections) {
    if (!sections.has(name.toLowerCase())) problems.push(`missing section "## ${name}"`);
  }
  const { tasks, "acceptance criteria": criteria } = items;
  if (sections.has("acceptance criteria") && !criteria.length) problems.push(`no acceptance criteria; add "- AC-1: <text>"`);
  return { criteria, tasks, problems: [...problems, ...afterProblems(tasks)] };
}

/** afterProblems lists the after: lines that name no Task above them. */
function afterProblems(tasks: Item[]): string[] {
  const problems: string[] = [];
  const positions = new Map(tasks.map((task, i) => [task.id, i]));
  for (const [i, task] of tasks.entries()) {
    if (!task.afterLine || task.after === "none") continue;
    const bad = (message: string) => problems.push(at(task.afterLine, `${task.id} after: ${message}`));
    if (!task.after) {
      bad("is empty; name Tasks above it or none");
      continue;
    }
    for (const id of task.after.split(",").map(trim)) {
      const position = positions.get(id);
      if (id === "none") bad("none cannot be combined with Task IDs");
      else if (!/^T-[1-9][0-9]*$/.test(id)) bad(`invalid Task ID ${JSON.stringify(id)}`);
      else if (position === undefined) bad(`names unknown Task ${id}`);
      else if (position === i) bad(`names itself (${id})`);
      else if (position > i) bad(`names Task ${id} below it`);
    }
  }
  return problems;
}

/** slug is the anchor GitHub gives a heading, before a repeated one gets its number. */
const slug = (text: string) =>
  [...text]
    .map((c) => c.toLowerCase())
    .join("")
    .replaceAll(" ", "-")
    .replace(/[^\p{L}\p{N}_-]/gu, "");

/** headings lists the headings of plan.md outside code blocks and comments, each as a Ref. */
function headings(plan: string): Ref[] {
  const refs: Ref[] = [];
  const used = new Map<string, number>();
  let [inComment, inFence] = [false, false];
  for (const line of linesOf(plan)) {
    const trimmed = trim(line);
    if (!inComment && isFence(trimmed)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    if (inComment || trimmed.startsWith("<!--")) {
      inComment = !line.includes("-->");
      continue;
    }
    const found = /^ {0,3}(#{1,6})(?:[ \t]+([^\n]*?))?(?:[ \t]+#+)?[ \t]*$/.exec(line);
    if (!found) continue;
    const text = trim(found[2] ?? "");
    const base = slug(text);
    const times = used.get(base) ?? 0;
    used.set(base, times + 1);
    refs.push({ label: `${found[1]} ${text}`, ref: `plan.md#${times ? `${base}-${times}` : base}` });
  }
  return refs;
}

/** refs lists what a Message may point at: intent.md, each heading of plan.md and each criterion. */
export const refs = (plan: string): Ref[] => [
  { label: "intent.md", ref: "intent.md" },
  ...headings(plan),
  ...scan(plan).criteria.map(({ id, text }) => ({ label: `${id}: ${text.split("\n", 1)[0]}`, ref: `plan.md#${id}` })),
];
