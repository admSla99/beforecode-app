import type { Overview } from "../src/main/overview";
import type { Inbox } from "../src/main/plans/waiting";
import * as decode from "./decode";
import type { Said } from "./fake";

/** saidOverview answers what goes on with the plans, and what waits, with what a test says there is. */
export const saidOverview = (said: Said): Pick<Overview, "work" | "inbox"> => ({
  work: async (dir, local) => decode.work(JSON.parse(await said.run(dir, ["work", "--json", ...(local ? ["--local"] : [])]))),
  inbox: async (dir) => decode.inbox(JSON.parse(await said.run(dir, ["inbox", "--json"]))) as Inbox,
});
