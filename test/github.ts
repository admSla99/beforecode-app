import type { Gh } from "../src/main/github";

/** A pull request as gh prints it. */
export interface Pull {
  number: number;
  state: "OPEN" | "MERGED" | "CLOSED";
  headRefName: string;
  headRefOid: string;
  body: string;
}

export const pull = (number: number, state: Pull["state"], headRefName: string, body = ""): Pull => ({ number, state, headRefName, headRefOid: "a".repeat(40), body });

/** fakeGitHub is a GitHub with these pull requests, of which `gh pr list` says the newest first, and what the app asked it. */
export function fakeGitHub(pulls: Pull[]): { gh: Gh; asked: string[][]; pulls: Pull[] } {
  const asked: string[][] = [];
  const gh: Gh = async (_dir, args) => {
    asked.push(args);
    if (args[0] !== "pr" || args[1] !== "list") throw new Error(`the stand-in of gh does not know ${args.join(" ")}`);
    const flag = (name: string) => (args.includes(name) ? args[args.indexOf(name) + 1] : null);
    const [search, head] = [flag("--search"), flag("--head")];
    const found = pulls.filter((one) => (search === null || `${one.body} ${one.headRefName}`.includes(search)) && (head === null || one.headRefName === head));
    return JSON.stringify([...found].sort((a, b) => b.number - a.number).slice(0, Number(flag("--limit"))));
  };
  return { asked, pulls, gh };
}
