# ADR 0100: One Desktop app in TypeScript

Date: 2026-12-29. Status: accepted. Decided by the maintainer; the work is tracked in #1. The first ADR of this repository: 0001 to 0062 are those of [admSla99/BeforeCode](https://github.com/admSla99/BeforeCode/tree/main/docs/adr).

## Context

BeforeCode was a Go program, `bfc`, with a CLI, a TUI and a Desktop app that ran `bfc … --json`. Agents worked through shell commands of `bfc`. The maintainer wants to work only in the Desktop app, and wants agents to call functions of the app, as in Infinitary and T3 Code.

An analysis (issue 359 of admSla99/BeforeCode) had advised to keep Go and `claude -p`: the Agent SDK starts the same `claude` program, and a second runtime beside the Go binary costs more than it gives. That rested on a CLI that has to work outside the app. Without one the reasons for Go are gone.

## Decision

1. **TypeScript only, everything in the app.** There is no CLI and no TUI. BeforeCode does not have to work outside the app.
2. **A new repository.** The Desktop app moved here with its history. `admSla99/BeforeCode` stays as the reference and the fallback.
3. **Work goes on after the window is closed.** How is decided in the step that builds it.
4. **Plans stay shared in Git.**
5. **The name stays BeforeCode.** Until this app replaces the old one it is "BeforeCode Preview", with its own app ID and directories, so that both can be installed.
6. **One step at a time.** The app runs a released `bfc` for everything that is not written here yet.

## Which ADRs of admSla99/BeforeCode hold

While a step has not replaced a part, that part works as its ADR says, because it is still `bfc`. The table says what the new code follows.

| | ADRs |
| --- | --- |
| Hold: the data, the rules of plans, and the app | 0001 to 0004, 0013, 0016, 0017, 0019, 0023, 0026, 0033, 0035, 0036, 0038 to 0041, 0045 to 0050, 0052, 0054 to 0058, 0060 to 0062 |
| The rule holds, the way it is done changes | 0005 (the cache), 0011 and 0042 (hooks become callbacks), 0022 and 0044 (tools of the app instead of `bfc` commands), 0037 (the runner is no process of `bfc`), 0051 (roles), 0059 (commands behind `rtk`) |
| End with `bfc` | 0006 to 0010, 0012, 0014, 0015, 0018, 0020, 0021, 0024, 0025, 0027 to 0032, 0034, 0043, 0053 |

A step that finds that an ADR belongs in another row changes this table.

## Considered options

- **Keep Go as the core under the app**, with tools for agents served by `bfc`. Not chosen: two languages, and a boundary between them that every feature crosses.
- **Rewrite everything before the first use.** Not chosen: the app would be unusable for weeks, and nothing could be compared with `bfc`.
- **Do it in the old repository.** Not chosen: the Go program should stay as it is, in case something of it is needed.

## Consequences

- Teammates need the app to work with plans; an agent in a terminal without the app cannot.
- Until step 7 the tests need the released `bfc` and, for a stand-in of Claude Code taken over from the Go repository, Go.
- The app takes no updates until it has releases.
