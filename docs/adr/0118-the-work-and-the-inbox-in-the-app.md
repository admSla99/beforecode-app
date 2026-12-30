# ADR 0118: The app works out the work of the plans and the Inbox

Date: 2026-12-30. Status: accepted, with #41 (step 7 of #1). Ends decision 3 of ADR 0116 and changes decision 4 of ADR 0101.

## Decision

1. **The Plan phase comes in two parts.** `plans/phase.ts` says what a plan waits for from its files and pull requests alone, `crewside.ts` what the Runner does with it. The runner of `bfc`, its queue and its crewmates are not read any more: a Task that it holds is one that somebody works on.
2. **One look for the work and the Inbox** (`overview.ts`): the files of all plans with one git, which are read once, because a file named by its content never changes. An answer of GitHub counts for 5 seconds, for the window asks for both one after the other.
3. **The Inbox finds an old pull request as the work does**, by a search of its own when the list of the newest 100 does not name one. `bfc` did so only for the work.
4. **What `bfc` 0.12.0 answered is recorded** (`test/recorded/`). A comparison reads the recording, so it needs no `bfc` and takes 3 seconds instead of 60; `RECORD=1` asks `bfc` again. Other random plans (`PLANS_SEED`) still ask it, as long as it is there.

## Consequences

- The app takes no part of `bfc run` into its phases. Who works a plan with both sees "In progress" without who runs it.
- The branches of Tasks and of the review are not looked up on GitHub: they never leave the clone.
