# ADR 0115: The app opens the pull request and checks it against the plan

Date: 2026-12-30. Status: accepted, with #35 (second slice of step 6c of #1). Takes over ADR 0021 and 0035 of BeforeCode for the work of the app.

## Decision

1. **The app runs git and gh, an agent writes.** The app pushes the branch and opens the pull request, with the `gh` that the developer signed in to. The agent only reads, and gives a title and a body. Before, the agent ran `gh pr create` itself, and `bfc` did not call GitHub to write.
2. **Starting a plan is still the yes to its pull request** (ADR 0021). Merging it stays with people.
3. **GitHub says whether there is one.** The app asks for the pull requests of the branch each time, so it opens none twice, also when it ended right after opening one. One that a person closed stays closed until they start the plan again.
4. **No push is forced.** When the remote has other commits, a person brings both together.
5. **What was written is kept until the pull request is open.** An error of GitHub costs no second session.
6. **The plan check is the one of ADR 0035**, with `check.run: auto`: it judges the head that was pushed, once for each head and `plan.md`. The app compares its result with the criteria of `plan.md`, and writes the file of `bfc`. Nothing of it goes to GitHub.
7. **Then the plan is not worked on any more.** `done` is a Gate, or follows the merge.

## Consequences

- A plan check that cannot be made holds the plan as waiting, and says why. In `bfc` it was a line in a log.
- A repository that is not on GitHub gets its branch pushed, and then the error of `gh` at the plan, which is tried again now and then. Local mode has neither.
- `done.on_merge: auto` and a check that somebody asks for by hand still go through `bfc`.
