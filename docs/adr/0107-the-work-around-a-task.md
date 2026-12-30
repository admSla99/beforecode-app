# ADR 0107: The app claims, checks, hands off and merges a Task

Date: 2026-12-30. Status: accepted, with #17 (second slice of step 5 of #1). Takes over ADR 0013, 0036, 0039 and 0048 of BeforeCode for the work that the app does itself.

## Decision

1. **`src/main/tasks/` does what surrounds the work of an agent**: `task.ts` takes, finishes and releases a Task, `worktree.ts` has its worktree and the merge, `evidence.ts` runs and records checks. The files on the Plans ref and the places in the clone are those of `bfc`, so each can go on with a Task of the other.
2. **A check is a command line that the app runs** with bash, that of Git on Windows, as Claude Code does. `bfc evidence run` took a program with arguments, because it stood in a shell already. The agent sees the reading, and never writes one.
3. **What would stop a completing Handoff is looked at before the merge**: something not committed, no commit, no note, no check and no reason. Then nothing is merged and the Task stays held.
4. **A Claim is synced before and after.** When another one came first, that clone holds the Task, and the app says who.
5. **A check that is stopped or takes too long leaves no reading**, and everything it started ends.

## Consequences

- Only the Runner of the app uses this (ADR 0109), and nothing in the window starts it yet. Tasks go through `bfc` until step 6 (decided by the maintainer on 2026-12-30).
- A worktree that an old `bfc` made beneath `.git` is not moved. Nobody has one.
- When the app ends between the merge and the Handoff, the Task has nothing left to merge. The clone keeps what was reported, and the Runner completes it (ADR 0109).
