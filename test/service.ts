import { join } from "node:path";
import { onTestFinished } from "vitest";
import type { EventName, Events } from "../src/shared/api";
import type { CrewSide } from "../src/main/crewside";
import { Service, type ServiceOptions } from "../src/main/service";
import { saidCrew } from "./saidCrew";
import { saidOverview } from "./saidOverview";
import { Said, tempDir, waitFor } from "./fake";

// Not in fake.ts: the service imports most of the main process, and CI picks
// the tests of a pull request by what they import.

/** Sent keeps the events a service sent, by name. */
export class Sent {
  readonly sync: Events["sync"][] = [];
  readonly turn: Events["turn"][] = [];
  readonly firstmate: Events["firstmate"][] = [];
  readonly work: Events["work"][] = [];
  readonly crew: Events["crew"][] = [];
  readonly checks: Events["checks"][] = [];
  readonly decisions: Events["decisions"][] = [];
  readonly repositories: Events["repositories"][] = [];
  readonly emit = <K extends EventName>(name: K, data: Events[K]) => void (this[name] as Events[K][]).push(data);

  /** syncs waits until n syncs have finished. */
  syncs = (n: number) => waitFor(() => this.sync.length >= n);
}

/** No test reaches GitHub. */
export const noGitHub = () => Promise.reject(new Error("gh is not there in the tests"));

/** syncsAs has the service take each sync from sync, in place of the repository. */
export const syncsAs = (service: Service, sync: (dir: string) => Promise<Partial<Events["sync"]>>) =>
  void Object.assign(service, { sync: async (dir: string) => ({ repository: dir, ok: true, changed: false, error: "", conflict: false, conflicts: [], local: false, at: new Date().toISOString(), ...(await sync(dir)) }) });

/**
 * newService is a service that does not wake the First mate itself and does not
 * look for changes of the work, unless the test says so. Which crewmates there
 * are, what goes on with the plans and what the agents answer comes from the
 * files of Said. With said null the app does all of it, with the session of the
 * test. crew "app" has the Runner of the app beside Said, and else the test
 * gives its own. It closes after the
 * test; a concurrent test passes its own finished.
 */
export function newService({ crew, said = new Said(), ...options }: Partial<Omit<ServiceOptions, "crew">> & { crew?: "app" | CrewSide; said?: Said | null } = {}, finished: typeof onTestFinished = onTestFinished) {
  const sent = new Sent();
  const settings = join(tempDir(), "BeforeCode", "settings.json");
  const fakes = said ? { ...(crew !== "app" && { crew: saidCrew(said) }), overview: saidOverview(said), turn: said.turn, answer: said.answer } : {};
  const service = new Service({ ...fakes, ...(crew && crew !== "app" && { crew }), gh: noGitHub, settings, choose: async () => "", emit: sent.emit, autoWake: false, ...options, timing: { work: 3_600_000, ...options.timing } });
  // It waits for every write that runs, which is slow on the Windows of CI.
  finished(() => service.StopAll(), 60_000);
  return { service, sent };
}
