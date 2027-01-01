import * as decode from "./decode";
import type { Said } from "./fake";
import type { CrewSide } from "../src/main/crewside";

/** saidCrew answers for the crewmates in place of the Runner, with what a test says there is. */
export function saidCrew(said: Said): CrewSide {
  const json = async <T>(dir: string, args: string[], read: (value: unknown) => T) => read(JSON.parse(await said.run(dir, args)));
  return {
    status: (dir) => json(dir, ["crew", "status", "--json"], decode.crew),
    log: (dir, id, after) => json(dir, ["crew", "log", id, "--json", ...(after < 0 ? [] : ["--after", String(after)])], decode.crewLog),
    reports: async (dir, id) => (id.startsWith("crew-") ? json(dir, ["crew", "show", id, "--json"], decode.crewReports) : []),
    steer: async (dir, id, text) => decode.steered(JSON.parse(await said.run(dir, ["crew", "steer", id, "-m", text, "--json"]))),
    stop: async (dir, id) => void (await said.run(dir, ["crew", "stop", id, "--json"])),
    allow: async (dir, id, dollars) => void (await said.run(dir, ["crew", "allow", id, dollars.toFixed(2), "--json"])),
    close: async (dir, id) => void (await said.run(dir, ["crew", "close", id])),
    resume: async (dir) => void (await said.run(dir, ["crew", "resume", "--json"])),
    start: async (dir, plan) => void (await said.run(dir, ["run", plan, "--background"])),
    ask: async (dir, { goal, words, plan }) => said.run(dir, ["crew", "spawn", "--goal", goal, "--words", words, ...(plan ? ["--plan", plan] : [])]),
    check: async (dir, plan, pr) => void (await said.run(dir, ["check", plan, String(pr)])),
    checking: async () => ({ byHand: null, delivers: false }),
    leave: async () => {},
    changes: async () => "",
    work: async (_dir, work) => work,
  };
}
