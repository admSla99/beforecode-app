# BeforeCode

BeforeCode is a Desktop app for managing plans for AI coding agents: Electron with React, all in TypeScript. Use the terms in `CONTEXT.md` exactly in code, issues and docs.

It is moving here from [admSla99/BeforeCode](https://github.com/admSla99/BeforeCode), a program in Go named `bfc`. The steps are in the tracking issue (#1). Until a step replaces it, the app runs a released `bfc`; the Go repository is the reference for how something works.

## Decisions that are settled

Do not reopen these without the maintainer asking. The reasons are in `docs/adr/0100-one-app-in-typescript.md`.

- TypeScript only, everything in the app: no CLI and no TUI.
- Agents work through typed tools of the app, not through shell commands of BeforeCode. The First mate has no shell at all (ADR 0104).
- Plans stay shared in Git.
- Work goes on after the window is closed.
- The app keeps the name BeforeCode.

An ADR numbered 0001 to 0062, in the code and in `CONTEXT.md`, is one of admSla99/BeforeCode. New ones are in `docs/adr/` from 0100 on. ADR 0100 says which old ones hold.

## Rules no check enforces

- Work on a GitHub issue: one thin slice with acceptance criteria. If it is unclear, ask the maintainer before writing code.
- One issue, one branch, one small pull request that says `Closes #<n>`.
- CI tests every push on Linux. Before a merge give the pull request the label `merge`, which starts Windows, and merge only when both have passed on its last commit.
- Test first. A new or changed test is run once against code it should reject. Weakening, skipping or deleting a test needs the maintainer's approval.
- The app works after each step. It never needs a `bfc` that is not released: `scripts/bfc.mjs` pins one.
- Never force-push the Plans ref (`refs/beforecode/plans`), and never touch the user's working tree, index or current branch when reading or writing plans.
- Events, Messages, Handoffs and checks are append-only: one new file each, never rewritten.
- The window is not trusted; the rules are in `README.md`, "Rules of the window".
- Record a decision that is not obvious as an ADR in `docs/adr/`. `docs/` and `README.md` say how it works now; a record of a manual run goes in a comment on the pull request.

`CLAUDE.md` only imports this file; edit `AGENTS.md`.
