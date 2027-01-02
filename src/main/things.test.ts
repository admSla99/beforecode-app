import { expect, it } from "vitest";
import type { Work, WorkPhase } from "@shared/types";
import type { Inbox } from "./plans/waiting";
import { thingsOf } from "./things";

const [ann, ben] = ["ann@example.com", "ben@example.com"].map((email) => ({ name: "", email }));
const ref = (n: number) => ({ plan: `0${n}`, short_id: `bfc-${n}`, title: "Secret title" });
const inbox = (over: object = {}) => ({ identity: ann, findings: [], reviews: [], submits: [], questions: [], merges: [], blocked: [], work: {}, ...over }) as unknown as Inbox;
const work = (...phases: (Partial<WorkPhase> | null)[]) => ({ viewer: ann, plans: phases.map((phase, i) => ({ short_id: `bfc-${i + 1}`, title: "Secret title", phase: phase && { message: "Secret", waits_on: [ann], ...phase } })) }) as unknown as Work;
const said = (i: Inbox, w: Work = work()) => thingsOf(i, w).map(({ kind, plan }) => `${kind} ${plan}`);

it("has each kind, and nothing of the text of a plan", () => {
  const all = inbox({
    questions: [{ ...ref(1), id: "q1", body: "Secret" }, { ...ref(1), id: "q2", body: "Secret" }],
    findings: [{ ...ref(2), check: "c", criterion: "AC-1" }, { ...ref(2), check: "c", criterion: "AC-2" }],
    merges: [{ ...ref(3), pr: 7 }],
    reviews: [ref(4)],
    submits: [ref(5)],
    blocked: [{ ...ref(6), task: "T-1", text: "Secret", questions: [] }],
  });
  expect(said(all)).toEqual(["Question bfc-1", "Question bfc-1", "Finding bfc-2", "Pull request to merge bfc-3", "Plan to review bfc-4", "Draft to submit bfc-5", "Blocked Task bfc-6"]);
  expect(JSON.stringify(thingsOf(all, work()))).not.toContain("Secret");
  expect(new Set(thingsOf(all, work()).map(({ key }) => key)).size).toBe(7);
  expect(thingsOf(all, work()).filter(({ card }) => card).map(({ plan }) => plan)).toEqual(["bfc-1", "bfc-1", "bfc-2", "bfc-3"]);
});

it("has a Blocked Task and its Question to the developer once", () => {
  const blocked = (questions: string[]) => inbox({ questions: [{ ...ref(1), id: "q1" }], blocked: [{ ...ref(1), task: "T-1", questions }] });
  expect(said(blocked(["q1"]))).toEqual(["Question bfc-1"]);
  expect(said(blocked(["other"]))).toEqual(["Question bfc-1", "Blocked Task bfc-1"]);
});

it("has a plan whose phase waits for the developer, unless the Inbox has it or it is Queued", () => {
  const phases = work({ name: "stopped" }, { name: "working", waits_on: [] }, { name: "queued" }, { name: "ready", waits_on: [ben] }, null, { name: "merge" });
  expect(said(inbox(), phases)).toEqual(["Plan waits for you bfc-1", "Pull request to merge bfc-6"]);
  expect(said(inbox({ reviews: [ref(1)] }), phases)).toEqual(["Plan to review bfc-1", "Pull request to merge bfc-6"]);
});
