import * as decode from "../src/shared/decode";
import type { Bfc } from "../src/main/bfc";
import type { CrewSide } from "../src/main/crewside";

/**
 * bfcCrew answers for the crewmates from bfc crew, as the app did before it had
 * a Runner of its own. The tests of the service, of the window and of the First
 * mate say with it which crewmates there are.
 */
export function bfcCrew(bfc: Bfc): CrewSide {
  const asFirstmate = { env: { BFC_RUN: "firstmate", BFC_SESSION: "firstmate" } };
  const as = (by: string) => (by === "firstmate" ? asFirstmate : {});
  return {
    status: (dir) => bfc.json(dir, ["crew", "status", "--json"], decode.crew),
    log: (dir, id, after) => bfc.json(dir, ["crew", "log", id, "--json", ...(after < 0 ? [] : ["--after", String(after)])], decode.crewLog),
    reports: async (dir, id) => (id.startsWith("crew-") ? bfc.json(dir, ["crew", "show", id, "--json"], decode.crewReports) : []),
    steer: async (dir, id, text, by) => decode.steered(JSON.parse(await bfc.run(dir, ["crew", "steer", id, "-m", text, "--json"], as(by)))),
    stop: async (dir, id, by) => void (await bfc.run(dir, ["crew", "stop", id, "--json"], as(by))),
    allow: async (dir, id, dollars) => void (await bfc.run(dir, ["crew", "allow", id, dollars.toFixed(2), "--json"])),
    close: async (dir, id) => void (await bfc.run(dir, ["crew", "close", id])),
    resume: async (dir) => void (await bfc.run(dir, ["crew", "resume", "--json"])),
    start: async (dir, plan) => void (await bfc.run(dir, ["run", plan, "--background"])),
    ask: async (dir, { goal, words, plan }) => bfc.run(dir, ["crew", "spawn", "--goal", goal, "--words", words, ...(plan ? ["--plan", plan] : [])]),
    leave: async () => {},
    changes: async () => "",
    work: async (_dir, work) => work,
  };
}
