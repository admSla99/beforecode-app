// A stand-in of the GitHub CLI for the tests: `gh pr list` over the pull
// requests of a file, which $FAKE_GH names. The app gets answer itself, and a
// program that starts gh gets this file through fakeGh of github.ts.
import { readFileSync } from "node:fs";

/** answer is what gh prints for args. */
export function answer(pulls, args) {
  const [command, what] = args;
  if (command === "auth" && what === "status") return "Logged in.\n";
  if (command !== "pr" || what !== "list") throw new Error(`the stand-in of gh does not know ${args.join(" ")}`);
  const flag = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : null);
  const [search, head, limit] = [flag("--search"), flag("--head"), Number(flag("--limit"))];
  const found = pulls.filter((one) => (search === null || `${one.body} ${one.headRefName}`.includes(search)) && (head === null || one.headRefName === head));
  return JSON.stringify([...found].sort((a, b) => b.number - a.number).slice(0, limit));
}

if (process.argv[2]) process.stdout.write(answer(JSON.parse(readFileSync(process.env.FAKE_GH, "utf8")), process.argv.slice(2)));
