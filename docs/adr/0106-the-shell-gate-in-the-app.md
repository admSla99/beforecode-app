# ADR 0106: The shell gate runs in the app

Date: 2026-12-30. Status: accepted, with #15 (first slice of step 5 of #1). Takes over ADR 0042 and 0059 of BeforeCode.

## Decision

1. **`src/main/gate/` judges a command by the same rules as `bfc hook shell`**: the fixed denials always, the table unless `gate.allow` of the default branch permits it. Anything else runs. It asks no model.
2. **The app calls it as a function**, in the hook of the session. No process starts for a command, unless it pushes or is in the table: then git says what the default branch and its config are.
3. **A gate that fails refuses**, and every verdict is a line of `run/<Short ID>/gate.log`, as before.
4. **Two things of `bfc` are left out**, because only the First mate needed them, which has no shell here: whether a line is certain to be only what it says, and the text of a heredoc for `bfc` that is not judged. Here every heredoc is judged as commands.

## Consequences

- What the gate cannot see is what ADR 0042 lists: a program that starts another one, or a script. It stops mistakes, not an agent that tries to get around it.
- The tests compare it with the released `bfc`, also on lines made at random (`PLANS_SEED`). The commands of the Go tests are in `test/commands.ts`, so they stay when `bfc` goes.
- The harder rule for a question without a plan (ADR 0060) is `ships` in `rules.ts` (ADR 0113).
