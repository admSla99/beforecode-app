import { join } from "node:path";
import { onTestFinished } from "vitest";
import type { EventName, Events } from "../src/shared/api";
import { Service, type ServiceOptions } from "../src/main/service";
import { bfcCrew } from "./bfcCrew";
import { bfcOverview } from "./bfcOverview";
import { fakeBfc, FakeBfc, tempDir, waitFor } from "./fake";

// Not in fake.ts: the service imports most of the main process, and CI picks
// the tests of a pull request by what they import.

/** Sent keeps the events a service sent, by name. */
export class Sent {
  readonly sync: Events["sync"][] = [];
  readonly turn: Events["turn"][] = [];
  readonly firstmate: Events["firstmate"][] = [];
  readonly work: Events["work"][] = [];
  readonly crew: Events["crew"][] = [];
  readonly decisions: Events["decisions"][] = [];
  readonly emit = <K extends EventName>(name: K, data: Events[K]) => void (this[name] as Events[K][]).push(data);

  /** syncs waits until n syncs have finished. */
  syncs = (n: number) => waitFor(() => this.sync.length >= n);
}

/** No test reaches GitHub. */
export const noGitHub = () => Promise.reject(new Error("gh is not there in the tests"));

/**
 * newService is a service with the fake bfc that does not wake the First mate
 * itself and does not look for changes of the work, unless the test says so.
 * What goes on with the plans is what a fake bfc says.
 * Its crewmates are those of that bfc, unless crew is "app": then the Runner of
 * the app has them. It closes after the test; a concurrent test passes its own finished.
 */
export function newService({ crew, bfc = fakeBfc(), ...options }: Partial<Omit<ServiceOptions, "crew">> & { crew?: "app" } = {}, finished: typeof onTestFinished = onTestFinished) {
  const sent = new Sent();
  const settings = join(tempDir(), "BeforeCode", "settings.json");
  const service = new Service({ bfc, crew: crew === "app" ? undefined : bfcCrew(bfc), overview: bfc instanceof FakeBfc ? bfcOverview(bfc) : undefined, gh: noGitHub, settings, choose: async () => "", emit: sent.emit, autoWake: false, ...options, timing: { work: 3_600_000, ...options.timing } });
  // It waits for every bfc that runs, which is slow on the Windows of CI.
  finished(() => service.StopAll(), 60_000);
  return { service, sent };
}
