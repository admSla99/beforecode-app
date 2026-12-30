import type { TestContext } from "vitest";
import type { Message } from "../src/shared/types";
import { Bfc } from "../src/main/bfc";
import type { ServiceOptions } from "../src/main/service";
import { tempDir } from "./fake";
import { newService } from "./service";
import { clone, newProject, runBfc } from "./repository";

// Two clones of one bare remote with the real bfc of this repository, as in
// desktop/internal/service/clones_test.go.

/** Clone is one developer's clone and the service of their app. */
export class Clone {
  readonly service;
  readonly sent;

  constructor(
    readonly dir: string,
    private readonly path: string,
    test: TestContext,
    timing: { work?: number; sync?: number },
    session?: ServiceOptions["session"],
  ) {
    ({ service: this.service, sent: this.sent } = newService({ bfc: new Bfc({ path }), timing, session }, test.onTestFinished));
  }

  /** bfc runs bfc as in a terminal. */
  bfc(args: string[], stdin = ""): Promise<string> {
    return runBfc(this.path, this.dir, args, stdin);
  }

  async sync() {
    const result = await this.service.SyncNow(this.dir);
    if (!result.ok) throw new Error(`sync in ${this.dir}: ${result.error}`);
    return result;
  }

  async message(plan: string, body: string): Promise<Message> {
    const { messages } = await this.service.Plan(this.dir, plan);
    const found = messages.find((m) => m.body === body);
    if (!found) throw new Error(`no Message ${body} in ${JSON.stringify(messages)}`);
    return found;
  }

  async action(plan: string, name: string) {
    return (await this.service.Plan(this.dir, plan)).actions.find((a) => a.name === name)!;
  }
}

/**
 * twoClones is Ana, who set up BeforeCode with one plan and pushed it, and
 * Ben, who joined, with the plan's Short ID.
 */
export async function twoClones(test: TestContext, bfc: string, timing: { work?: number; sync?: number } = {}, session?: ServiceOptions["session"]) {
  const parent = tempDir();
  const { remote, ana: dir, short } = await newProject(bfc, parent);
  const ana = new Clone(dir, bfc, test, timing, session);
  await ana.sync();
  const ben = new Clone(await clone(remote, parent, "Ben"), bfc, test, timing);
  await ben.bfc(["bootstrap"]);
  return { ana, ben, short, bare: remote };
}
