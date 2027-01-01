# ADR 0126: A person starts a plan check, and the page of the plan shows the result

Date: 2027-01-01. Status: accepted, with #60. Adds to ADR 0115, and differs from decision 6 of ADR 0035 of BeforeCode.

## Context

The app checked a pull request only under `check.run: auto`, as the last step of the Runner. One that was opened outside the app had no check, so under `check.required: true` its plan was done only with a reason that skips it. The window showed Findings as cards, and nothing else of a check.

## Decision

1. **The button shows under `check.run: manual` too.** The TUI offered `v` only under `auto`. But `manual` is where nothing else starts a check, and a press is no start by itself. This was the proposal of #60, which the maintainer did not confirm yet.
2. **It is for an open pull request of an approved or in-progress plan** without a check of its head and the present `plan.md`. In another state the plan has no work to judge, and the page does not ask GitHub; it shows the checks that it has. The window sends the number of the pull request, and the main process asks GitHub again whether it belongs to the plan, is open and has no valid check.
3. **It judges the head that GitHub names when it begins.** The app fetches `refs/pull/<n>/head` and the branch that the pull request goes to, from the remote of the plans. The fetch moves no ref, not even one of the remote or `FETCH_HEAD`; the commits belong to a worktree without a branch, which goes when the check ends. The change is compared with the commit where it left its own base, not the default branch.
4. **The pull request may be of a stranger.** The check of the Runner reads work that the app made; this one reads what anybody pushed. So the session takes no settings, hooks or skills of that worktree, and no Git hook runs when it is made: a `post-checkout` of the developer that installs packages would run the scripts of the pull request.
5. **The Runner runs it**, so it waits for room and at the limit of the subscription as all sessions do. It stands with the questions, because a person waits for it. A plan has one at a time. While the Runner is at the pull request of the plan none starts, and while one works or waits that step of the Runner waits. Afterwards the step finds the result and makes no second one.
6. **A failure is not tried again by itself.** The page says why, and the person decides. Only one at the limit goes on alone, with auto resume or when they resume it.
7. **Quit drops one that runs or waits.** It is not in the files that the next start reads: it has written nothing, and somebody who comes back tomorrow may not want its cost any more. The worktree goes with it; one that a crash left is removed by the next check of the plan. Before a restart for an update the app names it among what would end.
8. **The page shows the newest check of each pull request, and the Acknowledgement.** A Finding is still accepted on its card (ADR 0120), so there is one place for it.

## Consequences

- The remote of the plans has to be the repository of the pull request. In a clone of a fork whose `gh` looks at the other repository, the check says that the remote does not have the commit.
- A new head on GitHub changes nothing in the clone, so an open page shows it only when it reads again: after a change of the work, a sync that brought something, or when the plan is opened. The start always asks.
- Without the settings of the project the session does not have the `CLAUDE.md` of the repository either, unless it reads the file.
