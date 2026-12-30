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

/** approvedPlan is an approved plan with a history of its Tasks: Claims, Handoffs, and Questions that these name. */
export function approvedPlan(r: Random, ulid: () => string) {
  const id = ulid();
  const files: Record<string, string> = {};
  const people = ["ana", "ben"].map((name) => `author: {name: ${name}, email: ${name}@example.com}\nat: 2026-11-16T21:30:00Z\n`);
  const tasks = Array.from({ length: 1 + Math.floor(r.next() * 5) }, (_, i) => `T-${i + 1}`);
  const after = (i: number) => {
    if (!i || r.chance(0.4)) return "";
    if (r.chance(0.3)) return "\n  after: none";
    return `\n  after: ${tasks.slice(0, i).filter((_, at) => at === 0 || r.chance(0.5)).join(", ")}`;
  };
  const document = `## Context\n\n## Approach\n\n## Affected areas\n\n## Out of scope\n\n## Tasks\n\n${tasks.map((task, i) => `- ${task}: Do ${i}.${after(i)}\n`).join("")}\n## Acceptance criteria\n\n- AC-1: It works.\n`;
  files["plan.md"] = document;
  files["intent.md"] = `---\ntitle: Plan ${id.slice(-4)}\n---\n\nText.\n`;
  const event = (type: string, by: number, extra: string) => (files[`events/${ulid()}.yaml`] = `type: ${type}\nplan: ${id}\n${people[by]}${extra}`);
  event("created", 0, `short_id: bfc-${id.slice(10, 16).toLowerCase()}\n`);
  event("submitted", 0, `plan_blob: ${blobID(document)}\nrequired_approvals: 1\n`);
  if (r.chance(0.93)) event("approved", 1, `plan_blob: ${blobID(document)}\n`);
  for (const task of tasks) {
    for (const _ of r.times(3)) {
      const by = r.pick([0, 0, 1]);
      event("claimed", by, `task: ${task}\n${r.pick(["", "agent: claude-code\n"])}`);
      if (r.chance(0.15)) break;
      const done = r.chance(0.5);
      let note = "Some of it.";
      if (!done && r.chance(0.6)) {
        const question = ulid();
        files[`messages/${question}.md`] = `---\n${people[by]}agent: claude-code\nto: [${r.pick(["ana@example.com", "ANA@example.com", "ben@example.com", "ai"])}]\n---\n\nWhich?\n`;
        note = `It asks.\n\n## Questions\n${r.chance(0.5) ? question : question.toLowerCase()}`;
        if (r.chance(0.5)) files[`messages/${ulid()}.md`] = `---\n${people[r.pick([0, 0, 1])]}reply_to: ${question}\n${r.pick(["", "", "agent: claude-code\n"])}---\n\nThis.\n`;
      }
      const handoff = ulid();
      files[`handoff/${handoff}.md`] = `---\n${people[by]}${r.pick(["", "agent: claude-code\n"])}task: ${task}\ndone: ${done}\n---\n\n${note}\n`;
      event(done ? "completed" : "released", by, `task: ${task}\nhandoff: ${handoff}\n`);
      if (done) break;
    }
  }
  return { id, files: Object.fromEntries(Object.entries(files).map(([path, text]) => [`plans/${id}/${path}`, text])) };
}

/**
 * workedPlan is an approvedPlan with what comes later: a Change review, plan
 * checks, an Acknowledgement, a done that names its pull requests. at is the
 * time of the last Event, and people have their say in the Discussion.
 */
export function workedPlan(r: Random, ulid: () => string, at: string) {
  const { id, files } = approvedPlan(r, ulid);
  const root = `plans/${id}/`;
  const ana = `author: {name: Ana, email: ${r.pick(["ana@example.com", "Ana@Example.com"])}}\nat: 2026-11-17T08:00:00Z\n`;
  const blob = blobID(files[`${root}plan.md`]);
  const tasks = [...files[`${root}plan.md`].matchAll(/^- (T-\d+)/gm)].map(([, task]) => task);
  if (r.chance(0.3)) files[`${root}intent.md`] = files[`${root}intent.md`].replace("\n---", "\nlabels: [api, web]\n---");
  // Else few plans would have all their Tasks completed.
  if (r.chance(0.6)) {
    for (const path of Object.keys(files)) if (/\/(?:handoff|messages)\//.test(path) || /^type: (?:claimed|released|completed)/.test(files[path])) delete files[path];
    for (const task of tasks) {
      const handoff = ulid();
      files[`${root}events/${ulid()}.yaml`] = `type: claimed\nplan: ${id}\n${ana}task: ${task}\n`;
      files[`${root}handoff/${handoff}.md`] = `---\n${ana}agent: claude-code\ntask: ${task}\ndone: true\n---\n\nDone.\n`;
      files[`${root}events/${ulid()}.yaml`] = `type: completed\nplan: ${id}\n${ana}task: ${task}\nhandoff: ${handoff}\n`;
    }
  }
  const front = (more: string) => `---\n${ana}head_sha: ${"a".repeat(40)}\nbase_sha: ${"b".repeat(40)}\nplan_blob: ${r.pick([blob, blob, blobID("old")])}\n${more}---\n\nSaid.\n`;
  for (const round of r.times(2)) {
    const [verdict, findings] = r.pick([["pass", "[]"], ["pass", "[{severity: advice, text: Rename it.}]"], ["blocking", "[{severity: blocking, file: a.ts, line: 3, text: Broken.}, {severity: advice, text: Hm.}]"], ["failed", "[]"], ["pass", "[{severity: blocking, text: It does not follow.}]"]]);
    files[`${root}reviews/${ulid()}.md`] = front(`round: ${round + 1}\nverdict: ${verdict}\nfindings: ${findings}\n`);
  }
  for (const _ of r.times(2)) {
    const check = ulid();
    files[`${root}checks/${check}.md`] = front(`plan: ${r.chance(0.95) ? id : ulid()}\npr: ${r.pick([7, 7, 8])}\ncriteria: {AC-1: ${r.pick(["met", "met", "not-met", "cannot-verify"])}}\nout_of_scope: ${r.pick(["[]", "[]", "[A new file., Another.]"])}\n`);
    if (r.chance(0.5)) files[`${root}messages/${ulid()}.md`] = `---\n${ana}${r.pick(["", "", "agent: claude-code\n", "to: [ben@example.com]\n"])}ref: checks/${check}\n---\n\nFine by me.\n`;
  }
  if (r.chance(0.3)) files[`${root}messages/${ulid()}.md`] = `---\nauthor: {name: Ben, email: ben@example.com}\nat: 2026-11-17T09:00:00Z\n${r.pick(["", "agent: claude-code\n"])}to: [${r.pick(["ana@example.com", "ben@example.com"])}]\nref: plan.md#AC-1\noptions: [One, Two]\nrecommended: Two\n---\n\n\nWhich one?\n`;
  if (r.chance(0.25)) files[`${root}events/${ulid()}.yaml`] = `type: done\nplan: ${id}\nauthor: {name: Ana, email: ana@example.com}\nat: ${at}\nplan_blob: ${blob}\n${r.pick(["", "merged_prs: [9, 11]\n", "skip_check: true\n"])}`;
  else if (r.chance(0.1)) files[`${root}events/${ulid()}.yaml`] = `type: ${r.pick(["withdrawn", "closed"])}\nplan: ${id}\nauthor: {name: Ana, email: ana@example.com}\nat: ${at}\n`;
  return { id, files };
}
