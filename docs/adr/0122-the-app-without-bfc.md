# ADR 0122: The app is without bfc

Date: 2026-12-30. Status: accepted, with #48 (step 7 of #1). Completes decision 1 of ADR 0100. The rows "Hold" and "The rule holds" of its table stay; what "ends with `bfc`" has ended.

## Decision

1. **The app starts no `bfc`, brings none and looks for none.** One that an earlier release installed stays where it is, with its entry in `PATH`: the app did not ask before it put it there, but somebody may use it in a terminal.
2. **A refusal says what to do, and names no command.**
3. **`bfc` stays a name in the data**: the prefix of a Short ID, the commits of the Plans ref (`bfc submit bfc-7k2m`), `.git/beforecode`, the scheme and the bridge of the window. The format v2 does not change, and somebody may still read the plans with `bfc` 0.12.0.
4. **An agent of the app may not run `bfc` where one is installed.** It would write to the plans beside the app, with other rules for words.
5. **Beside a runner of the old BeforeCode that is alive in a clone the app starts nothing**, as since ADR 0116: both may be installed.
6. **Plans of format version 1 are refused.** Only `bfc migrate` brings them to 2, and all known plans are there.

## Consequences

- Who has `bfc` can remove it: delete the program (`%LOCALAPPDATA%\Programs\bfc` or `~/.local/bin/bfc`). The files `bfc/desktop.json` and `BeforeCode Preview/old-app-offered` in the user config directory have no use any more.
- Hooks that `bfc setup claude` wrote into a repository call `bfc`. Without it they fail in the developer's own sessions of Claude Code, and are to be removed from `.claude/settings.json`.
