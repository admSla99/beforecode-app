# ADR 0102: The app writes Messages and Gates in one step on the state it checked

Date: 2026-12-29. Status: accepted, with #6 (step 3 of #1). Changes how ADR 0004 and ADR 0023 are met when a write meets another one in the same clone.

## Decision

1. **One `git fast-import` writes one commit** that only adds files: Events and Messages. It touches no index, working tree or branch.
2. **The write is built on the commit that its rule was checked on.** Without `--force`, git moves the ref only forward and only from where it was. When somebody wrote meanwhile, nothing is written, and the app reads the plans, checks the rule and builds the write again. `bfc` puts the same files on the new state and looks afterwards whether its Event counts.
3. **IDs of Events come after the newest Event of the plan**, whatever the clock says, as in ADR 0023.
4. **What a person does in the app is theirs.** The app never writes `agent`. In an app that an agent started (`CLAUDECODE`), submit, approve and skip refuse, as ADR 0011 says.
5. **A reply on a plan that is approved or in progress still runs `bfc reply`**, because the answer may start the runner of `bfc` again. Step 6 ends this; for a plan that the app itself works on it has ended (ADR 0109).

## Considered options

- **`hash-object`, a temporary index, `write-tree`, `commit-tree` and `update-ref`, as `bfc`.** Not chosen: seven or more processes for one Message, and starting git is slow on Windows. `update-ref` gives the same protection.

## Consequences

- A Gate can be refused because of what somebody wrote a moment ago, with the reason of the new state. It is never written and then skipped.
- When git fails for another reason it may leave a `fast_import_crash_*` file in the git directory.
