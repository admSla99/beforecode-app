import type { TestContext } from "vitest";
import type { Message } from "../src/shared/types";
import type { ServiceOptions } from "../src/main/service";
import { tempDir } from "./fake";
import { newService } from "./service";
import { clone, newProject } from "./repository";
import { joined } from "./terminal";

// Two clones of one bare remote.

/** Clone is one developer's clone and the service of their app. */
export class Clone {
  readonly service;
  readonly sent;

  constructor(
    readonly dir: string,
    test: TestContext,
    timing: { work?: number; sync?: number },
    session?: ServiceOptions["session"],
  ) {
    ({ service: this.service, sent: this.sent } = newService({ said: null, timing, session }, test.onTestFinished));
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
export async function twoClones(test: TestContext, timing: { work?: number; sync?: number } = {}, session?: ServiceOptions["session"]) {
  const parent = tempDir();
  const { remote, ana: dir, short } = await newProject(parent);
  const ana = new Clone(dir, test, timing, session);
  await ana.sync();
  const ben = new Clone(await clone(remote, parent, "Ben"), test, timing);
  await joined(ben.dir);
  return { ana, ben, short, bare: remote };
}
