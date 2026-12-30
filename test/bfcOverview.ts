import * as decode from "../src/shared/decode";
import type { Bfc } from "../src/main/bfc";
import type { Overview } from "../src/main/overview";
import type { Inbox } from "../src/main/plans/waiting";

/** bfcOverview answers with bfc work and bfc inbox, so that a test with the fake bfc says what there is. */
export const bfcOverview = (bfc: Bfc): Pick<Overview, "work" | "inbox"> => ({
  work: (dir, local) => bfc.json(dir, ["work", "--json", ...(local ? ["--local"] : [])], decode.work),
  inbox: (dir) => bfc.json(dir, ["inbox", "--json"], (value) => decode.inbox(value) as Inbox),
});
