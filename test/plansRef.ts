import { spawn } from "node:child_process";
import { createHash } from "node:crypto";

// Writes a Plans ref straight into a repository, also one that bfc would never
// write: broken files, and Events that do not fit.

/** random is a repeatable source of numbers from 0 to 1 (mulberry32). */
export function random(seed: number) {
  let state = seed;
  const next = () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const pick = <T>(from: readonly T[]): T => from[Math.floor(next() * from.length)];
  const times = (max: number) => Array.from({ length: Math.floor(next() * (max + 1)) }, (_, i) => i);
  return { next, pick, times, chance: (p: number) => next() < p };
}
export type Random = ReturnType<typeof random>;

const digits = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

/** ulids makes ULIDs, each after the one before. */
export function ulids(r: Random): () => string {
  let time = 1_763_000_000_000;
  return () => {
    time += 1 + Math.floor(r.next() * 1000);
    let id = "";
    for (let rest = time, i = 0; i < 10; i++, rest = Math.floor(rest / 32)) id = digits[rest % 32] + id;
    for (let i = 0; i < 16; i++) id += r.pick([...digits]);
    return id;
  };
}

/** blobID is the object ID that git gives this text. */
export const blobID = (text: string) => createHash("sha1").update(`blob ${Buffer.byteLength(text)}\0${text}`).digest("hex");

/** commitPlans adds a commit with these files to the Plans ref; null deletes one. */
export async function commitPlans(dir: string, files: Record<string, string | null>, time: number, first = false): Promise<void> {
  const parts = [`commit refs/beforecode/plans\ncommitter Ana <ana@example.com> ${time} +0000\ndata 5\nplans\n`];
  if (!first) parts.push("from refs/beforecode/plans^0\n");
  for (const [path, text] of Object.entries(files)) {
    if (text === null) parts.push(`D ${path}\n`);
    else parts.push(`M 100644 inline ${path}\ndata ${Buffer.byteLength(text)}\n${text}\n`);
  }
  const child = spawn("git", ["-C", dir, "fast-import", "--quiet", "--force"], { stdio: ["pipe", "inherit", "inherit"] });
  child.stdin.end(parts.join(""));
  const code = await new Promise((resolve) => child.once("close", resolve));
  if (code !== 0) throw new Error(`git fast-import ended with ${code}`);
}

const people = [
  ["Ana", "ana@example.com"],
  ["Ana", "ANA@Example.com"],
  ["Ben", "ben@example.com"],
  ["Žofia Kováč", "zofia@example.com"],
] as const;

const plans = [
  "## Context\n\nCards.\n\n## Approach\n\nStripe.\n\n### The client\n\n## Affected areas\n\n## Out of scope\n\n## Tasks\n\n- T-1: Add it.\n- T-2: Wire it,\n  over two lines.\n  after: none\n\n## Acceptance criteria\n\n- AC-1: It pays.\n- AC-3: It refunds,\n\n  also later.\n",
  // Everything that plan.md can get wrong.
  "## Context\r\n\r\n## context\n<!-- ## Hidden\n- AC-9: no\n-->\n## Context\n```\n## In a fence\n- T-9: no\n```\n## Tasks\n* T-1: star\n- T-01: zero\n- T-2:\n- T-2: twice\n- T-2:\n1. one\n- T-3: three\n  after: T-9, T-3, T-4, x, none\n  after: T-2\n- T-4: four\n  after:\n- T-5: five \"quoted\"\n  ```\n  after: T-1\n- AC-7: still in the fence\n  ```\n\n  after: T-2 , T-4\n## Acceptance criteria ##\n- AC-1: x\n",
  "# Žltý kôň & Co. (v2)_x\n### ÀÉÎ ß ǅ ٣ — dash\n  ## Two spaces\n####### seven\n#none\n#\n## Tasks\ttab\n##\tAcceptance Criteria \t\n- AC-2: \n- AC-1:no space\n- AC-4:  spaces  \n    deeper\n\n\n  later\n## İstanbul ΣΑΣ\n## ##\n## a ## b ##\n",
  "",
  "no headings\n",
];

/** plan makes the files of a random plan in its directory. */
export function plan(r: Random, ulid: () => string): { id: string; files: Record<string, string> } {
  const id = ulid();
  const files: Record<string, string> = {};
  const document = r.chance(0.9) ? r.pick(r.chance(0.6) ? plans.slice(0, 1) : plans) : null;
  if (document !== null) files["plan.md"] = document;
  const blob = document === null ? "0".repeat(40) : blobID(document);
  if (r.chance(0.97)) {
    files["intent.md"] = r.pick([
      `---\ntitle: Payments ${id.slice(-4)}\nlabels: [payments, backend]\n---\n\n## Problem\n`,
      `---\ntitle: "  Quoted: # yes "\nrigor: careful\nunknown: {a: [1]}\n---\nText`,
      "---\ntitle: 2026\nlabels: []\n---",
      "---\ntitle: >\n  Folded\n  title\n---\n",
      "---\r\ntitle: Windows\r\n---\r\n",
      "---\ntitle: X\nlabels: [Not Lower]\n---\n",
      "---\ntitle: X\nrigor: extreme\n---\n",
      "---\ntitle: \n---\n",
      "---\ntitle: [a, list]\n---\n",
      "---\ntitle: A\ntitle: B\n---\n",
      "---\ntitle: Žltý kôň\nlabels:\n  - a-1\n---\n---\n",
      "no front matter\n",
    ]);
  }
  const author = () => {
    const [name, email] = r.pick(people);
    return `author:\n  name: ${name}\n  email: ${email}\n`;
  };
  const when = () => `at: ${r.pick(["2026-11-16T21:30:00Z", "2026-11-16T23:30:00.75+02:00"])}\n`;
  const event = (type: string, extra = "", by = author()) => {
    files[`events/${ulid()}.yaml`] = `type: ${type}\nplan: ${r.chance(0.97) ? id : ulid()}\n${by}${when()}${extra}`;
  };
  if (r.chance(0.96)) event("created", `short_id: bfc-${id.slice(10, 14).toLowerCase()}\n`, "author:\n  name: Ana\n  email: ana@example.com\n");
  const agent = () => r.pick(["", "", "", "agent: claude-code\n", "agent: claude-code\nwords: Approve it, please.\n"]);
  const task = () => `task: ${r.pick(["T-1", "T-1", "T-2", "T-01"])}\n`;
  const blobs = () => `plan_blob: ${r.pick([blob, blob, blob, blobID("old")])}\n`;
  // Some go the usual way first, else few plans would get far.
  const ben = "author:\n  name: Ben\n  email: ben@example.com\n";
  if (r.chance(0.4)) {
    const usual = [
      () => event("submitted", `plan_blob: ${blob}\n`, "author:\n  name: Ana\n  email: ana@example.com\n"),
      () => event("approved", `plan_blob: ${blob}\n${agent()}`, ben),
      () => event("claimed", "task: T-1\n", ben),
      () => event(r.pick(["completed", "released"]), `task: T-1\nhandoff: ${ulid()}\n`, ben),
      () => event("done", `plan_blob: ${blob}\n`, ben),
    ];
    for (const step of usual.slice(0, 1 + Math.floor(r.next() * usual.length))) step();
  }
  for (const _ of r.times(14)) {
    // Weighted, so that many plans reach the later states.
    const type = r.pick(["submitted", "submitted", "approved", "approved", "approved", "claimed", "claimed", "claimed", "completed", "released", "done", "withdrawn", "changes-requested", "closed", "checked"]);
    if (["withdrawn", "closed", "changes-requested"].includes(type) && r.chance(0.6)) continue;
    const extra = {
      submitted: () => blobs() + r.pick(["", "required_approvals: 0\n", "required_approvals: 1\n", "required_approvals: 2\n", "required_approvals: -1\n", "required_approvals: many\n"]),
      approved: () => blobs() + agent(),
      done: () => blobs() + agent(),
      claimed: () => task() + agent(),
      released: () => task() + `handoff: ${r.chance(0.9) ? ulid() : "none"}\n`,
      completed: () => task() + `handoff: ${ulid()}\n`,
    }[type];
    event(type, extra?.());
  }
  if (r.chance(0.1)) files[`events/${ulid()}.yaml`] = r.pick(["", "type: [", "- a list\n", "type: closed\n", `type: closed\nplan: ${id}\nauthor: {name: X}\nat: 2026-11-16T21:30:00Z\n`, `type: closed\nplan: ${id}\n${author()}at: yesterday\n`]);
  if (r.chance(0.1)) files["events/notes.yaml"] = `type: closed\nplan: ${id}\n`;
  if (r.chance(0.1)) files[`events/deeper/${ulid()}.yaml`] = `type: closed\nplan: ${id}\n${author()}${when()}`;

  const written: string[] = [];
  for (const _ of r.times(7)) {
    const message = ulid();
    const front = author() + when() + r.pick(["", "", "agent: claude-code\n"]);
    const to = r.pick(["", "", "to: [ana@example.com]\n", "to: [ai]\n", "to: [Ben@example.com, ai]\n", "to: []\n", "to: ana@example.com\n"]);
    const options = r.pick(["", "", "options: [EUR only, 'EUR and USD']\nrecommended: EUR only\n"]);
    const reply = written.length && r.chance(0.6) ? `reply_to: ${r.pick(written)}\n${r.pick(["", "", "skipped: true\n"])}` : "";
    const ref = r.pick(["", "ref: plan.md#AC-1\n", "ref: intent.md\n"]);
    const body = r.pick(["\nDoes it retry?\n\nOr not?\n", "\n\u00a0 Yes. \r\nNo.\n\n", "", "\n---\nA rule.\n---\n"]);
    files[`messages/${message}.md`] = r.chance(0.96) ? `---\n${front}${to}${reply}${ref}${options}---\n${body}` : r.pick(["", "no front matter", "---\nat: 1\n---\n"]);
    written.push(message);
  }
  return { id, files: Object.fromEntries(Object.entries(files).map(([path, text]) => [`plans/${id}/${path}`, text])) };
}
