# ADR 0101: The app reads plans itself and keeps them in memory

Date: 2026-12-29. Status: accepted, with #4 (step 2 of #1). Replaces the SQLite cache of ADR 0005 for the app.

## Decision

1. **The app reads the Plans ref with the `git` of the system** (`src/main/plans/`), for the list of plans and the page of a plan. The format and the rules are those of ADR 0002 and 0013.
2. **What was read stays in memory**, for each clone, with the commit it was read from. A later read asks git for the commit of the ref. When it changed, only the plans whose directory changed are read again. Nothing is written to disk.
3. **Only what the window shows is derived.** Who holds a Task, Handoffs, checks and reviews are not read yet; they come from `bfc work` until the step that needs them.
4. **The released `bfc` is the test.** Plans made at random, broken files among them, are read by both, and the answers must be equal. The test goes away with `bfc` in step 7; by then the writing code needs its own examples.

## Considered options

- **SQLite, as `bfc`.** Not chosen: each command of `bfc` is a new process that would start from nothing, but the app stays open. Reading all plans of BeforeCode once took 161 ms.
- **A git library in JavaScript.** Not chosen: the system's `git` knows every kind of repository, worktree and setting of the user, and is needed for the sync anyway.

## Consequences

- The first list after the app starts takes a little longer than with `bfc`; everything after it is faster.
- `bfc` calls a config with any mistake unusable. The app reads only the version and the Approval policy of it, so with a mistake elsewhere it may offer an Approval under Self-approval that `bfc` then refuses.
- In a folder without plans the app still asks `bfc`, which knows whether the remote has some.
