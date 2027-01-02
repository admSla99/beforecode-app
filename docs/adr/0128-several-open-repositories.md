# ADR 0128: Several repositories are open at once, for several clients

Date: 2027-01-01. Status: accepted, with #65 (part of #64). Changes when the app syncs (ADR 0110, decision 1).

The window lists the open repositories since ADR 0129.

## Context

The maintainer works on several projects side by side, and later from a phone too (#64). The service had one open repository: opening another one ended the syncs of the first, and its First mate was not woken any more.

## Decision

1. **Opening a repository ends nothing in another.** Each open one has its syncs, its looks at the work and the crewmates, and its wakes of the First mate. The start of the app opens the same ones again.
2. **What is open belongs to the app, not to a client.** A client says what it shows: a repository, a plan, and whether it has the focus. So two clients share one set of loops, and one that goes away ends nothing. Closing a repository closes it for all.
3. **The focus decides how often, not whether.** The repository that a client with the focus shows syncs every 15 s; every other open one once a minute, also while the window is hidden. Before, nothing synced without the focus, so an answer of a colleague did not wake the First mate of a project in the background.
4. **A client says which plan is open, not that an answer shall stop.** The service stops the answer of Claude on a plan that was left, unless another client shows it. Another repository on the screen, and a client that goes away, stop no answer. **Stop** always does.
5. **An answer belongs to the clone and the Short ID**, because two repositories may have the same Short ID.
6. **Syncs still run one at a time over all repositories.** Each command has a time limit, so a remote that hangs holds the others up only for that long.

## Consequences

- The window still shows one repository. Until it lists the open ones (#76), one that was opened stays open and nothing in the window closes it.
- Each open repository costs a `git fetch` every minute, and a change there may start a turn of its First mate.
