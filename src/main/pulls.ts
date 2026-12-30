// The pull requests of the plans, read with the GitHub CLI of the developer.
import { gh as cli, type Gh } from "./github";
import { git } from "./plans/git";
import type { PullRequest } from "./plans/phase";
import type { Clone, PlanReader, ReadPlan } from "./plans/reader";

/** How long an answer of GitHub counts, in ms: the window asks for the work and the Inbox one after the other. */
const fresh = 5_000;

interface Listed {
  number: number;
  state: string;
  headRefName: string;
  headRefOid: string;
  body: string;
}

/** Found is what is known of the pull requests of a plan; unread says why nothing is. */
export type Found = { pulls: PullRequest[]; unread: string };

const stateOf = (state: string): PullRequest["state"] => (state.toUpperCase() === "MERGED" ? "merged" : state.toUpperCase() === "CLOSED" ? "closed" : "open");

/** shortIn is the first Short ID in the name of a branch, "" without one. */
const shortIn = (branch: string) => /(?:^|[^0-9a-z])(bfc-[0-9a-z]{4,16})(?:$|[^0-9a-z])/i.exec(branch)?.[1] ?? "";

export class Pulls {
  /** The last list of each clone, for the plans at this commit. */
  private readonly listed = new Map<string, { commit: string; at: number; list: Promise<Listed[]>; alone: Map<string, Promise<Listed[]>> }>();

  constructor(
    private readonly reader: PlanReader,
    private readonly gh: Gh = cli,
    private readonly now: () => number = Date.now,
  ) {}

  /**
   * of reads the pull requests of these plans. One list serves all; a plan that
   * it does not name is looked up by itself, because the list has only the
   * newest. again asks GitHub also when the last answer is fresh.
   */
  async of(dir: string, clone: Clone, plans: ReadPlan[], again = false): Promise<Map<string, Found>> {
    const found = new Map<string, Found>();
    if (!plans.length) return found;
    let known = this.listed.get(dir);
    if (again || !known || known.commit !== clone.commit || this.now() - known.at >= fresh) {
      known = { commit: clone.commit, at: this.now(), list: this.list(dir, []), alone: new Map() };
      this.listed.set(dir, known);
    }
    const { list, alone } = known;
    await Promise.all(
      plans.map(async (plan) => {
        try {
          const ofPlan = (all: Listed[]) => all.filter((one) => this.planOf(clone, one) === plan.id);
          let pulls = ofPlan(await list);
          if (!pulls.some((one) => stateOf(one.state) !== "closed")) {
            if (!alone.has(plan.id)) alone.set(plan.id, this.lookup(dir, clone, plan));
            pulls = ofPlan(await alone.get(plan.id)!);
          }
          found.set(plan.id, { pulls: pulls.map(({ number, headRefOid, state }) => ({ number, head: headRefOid, state: stateOf(state) })).sort((a, b) => a.number - b.number), unread: "" });
        } catch (e) {
          found.set(plan.id, { pulls: [], unread: (e as Error).message });
        }
      }),
    );
    return found;
  }

  private async list(dir: string, args: string[]): Promise<Listed[]> {
    return JSON.parse(await this.gh(dir, ["pr", "list", "--state", "all", "--limit", "100", "--json", "number,state,headRefName,headRefOid,body", ...args])) as Listed[];
  }

  /** lookup finds those that name the Short ID, and those of each branch that carries it. */
  private async lookup(dir: string, clone: Clone, plan: ReadPlan): Promise<Listed[]> {
    const short = this.reader.shortID(clone, plan);
    const refs = (await git(dir, ["for-each-ref", "--format=%(refname)", "refs/heads/", "refs/remotes/"])).toString().split("\n");
    const names = refs.map((ref) => ref.replace(/^refs\/(?:heads|remotes\/[^/]+)\//, "")).filter((name) => shortIn(name).toLowerCase() === short.toLowerCase());
    // The branches of Tasks and of the review never leave the clone.
    const branches = [...new Set(names)].filter((name) => !/.--(?:T-[0-9]+|review)$/.test(name));
    const all = [await this.list(dir, ["--search", short])];
    for (const branch of branches) all.push(await this.list(dir, ["--head", branch]));
    return [...new Map(all.flat().map((one) => [one.number, one])).values()];
  }

  /** planOf is the plan that the pull request belongs to: by the Short ID in its branch, else by a line "Plan: bfc-…" of its text (ADR 0015). "" for none, or when it is not clear. */
  private planOf(clone: Clone, { headRefName, body }: Listed): string {
    const short = shortIn(headRefName) || (/^\s*plan:\s*(bfc-[0-9a-z]{4,16})\s*$/im.exec(body.replaceAll("\r\n", "\n"))?.[1] ?? "");
    try {
      return short && this.reader.resolve(clone, short).id;
    } catch {
      return "";
    }
  }
}
