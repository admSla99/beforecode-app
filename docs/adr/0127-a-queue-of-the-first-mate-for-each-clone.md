# ADR 0127: The First mate has a queue for each clone

Date: 2027-01-01. Status: accepted, with #77 (part of #64). Changes the queue of ADR 0104, decision 1.

## Context

Messages and wakes of all repositories waited for each other in one queue. The maintainer works on several projects side by side (#64), and there a long turn in one held up the others.

## Decision

1. **Each clone has its own queue.** In one clone the turns run one after the other, because they go on with one session. Turns of two clones run at the same time.
2. **A clone is its common Git directory, not the folder that is open.** Two worktrees of a clone share the session and the files of the First mate, so two turns there would overwrite each other.
3. **Stop names the repository**, and ends the turn of its clone only.
4. **The turns of the First mate have no common limit.** A person starts them or waits for them, there is at most one for each clone, and they never counted for the room on the computer (ADR 0112).

## Consequences

- At the start of the app with several open repositories a wake may start a turn in each at once. They share the limit of the subscription.
