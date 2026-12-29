# ADR 0103: The app syncs plans itself, and bfc sync does its chores beside it

Date: 2026-12-29. Status: accepted, with #8 (step 3 of #1). Follows ADR 0004, with the changes below.

## Decision

1. **Fetch, merge in memory, push**, with the `git` of the system, as ADR 0004 describes: `merge-tree`, a commit with two parents, and `update-ref` from the commit that was merged. No push is ever forced. A conflict writes nothing.
2. **Nothing is pushed when both sides are equal** after the fetch. `bfc` asks the remote a second time then.
3. **Two pushes at the same moment are a race too.** The remote answers one of them with "cannot lock ref" instead of "rejected". The app merges and tries again; `bfc` gives up with an error.
4. **`bfc sync` still runs for what is no sync**: under `done.on_merge: auto` it marks a plan done whose pull requests are merged, and it closes crewmates for a question that nobody touched for 7 days. It runs when a repository opens, once a minute while a plan is in progress, and else once an hour. Its failure is no failure of the sync. Step 6 ends this.
5. **A repository without plans in the clone is left to `bfc`**, which takes those of the remote.

## Consequences

- A plan whose pull request was merged is marked done within a minute, not within 15 seconds.
- A conflict is still solved with `bfc pull --keep` in a terminal. Before step 7 the app needs a way of its own.
