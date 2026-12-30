# ADR 0104: The First mate runs in the app, with typed tools and no shell

Date: 2026-12-29. Status: accepted. Decided by the maintainer (#10, step 4 of #1). Replaces how decisions 2, 3 and 7 of ADR 0044 are met, the commands of the First mate in ADR 0051, and the second sentence of ADR 0049 for close and done.

## Decision

1. **A turn is one query of the Agent SDK**, with the `claude` that the user installed and signed in to. The app ships none, and offers no sign-in. A message goes on with the kept session; messages and wakes wait for each other as before.
2. **No shell.** The session has Read, Grep and Glob, the tools of the app (`src/main/firstmate/tools.ts`), and what the setting `tools` of the developer adds. Claude Code names the tools of a session before it asks the model. When there is one that runs commands or writes files, or one the app does not know, the turn ends there.
3. **A tool checks everything itself**: its input, the rule and the words. A refusal goes back to the agent as an error, and nothing is written then. git and gh are started without a shell and only to read.
4. **Submit, approve, withdraw and request changes** need whole sentences that the developer wrote, and a plan that is as it was then (ADR 0049). The app keeps the last 20 messages in memory. After a restart the words of earlier messages do not count.
5. **Close and done wait for a press.** The tool shows a card, and the button on it takes the Gate, as a person. A card lasts while the app runs.
6. **A stuck crewmate that a turn was told of and did not help waits for the developer.** The app marks it so. Before, `bfc` gave its Task back as Blocked.
7. **What the First mate is told** is part of the app. The copy of its skill in `.beforecode/skills/firstmate/` describes `bfc` commands and is not read.
8. The conversation and the usage stay in the files of `bfc`. The session and what the last turn knew are in `beforecode/firstmate/app.json` beside them.

## Considered options

- **Tools beside a shell.** Not chosen by the maintainer: the refusals of the shell gate would stay.
- **A press for every Gate.** Not chosen: submit and approve are taken back with one sentence.
- **One live session that takes words during a turn.** Not now: the turns of the First mate take seconds, and it would change how messages wait.
- **The `claude` that the SDK brings.** Not chosen: 330 MB more, a second version beside the installed one, and a sign-in of its own.

## Consequences

- The settings `commands` and `mcp` of the role `firstmate` do nothing in the app. A question that needs a command goes to a crewmate.
- `claude` has to be a program on `PATH`; a `claude.cmd` of an old npm install is not found.
- An answer on a plan that is worked on wakes the First mate only when it asked the Question itself. The runner takes up the others.
- The app takes no lock of the clone: a turn of `bfc firstmate`, or of the old app, may run at the same time.
- The Grill behind the tools is that of the app since ADR 0105, the runner and the crewmates since ADR 0116.
