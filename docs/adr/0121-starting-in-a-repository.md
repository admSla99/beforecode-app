# ADR 0121: The app starts BeforeCode in a repository

Date: 2026-12-30. Status: accepted, with #46 (step 7 of #1). Takes over `bfc init` and `bfc bootstrap`. Ends decision 5 of ADR 0103 and the last consequence of ADR 0101.

## Decision

1. **The plans of a remote come without a press.** A clone that has none asks its remote when it opens, and takes them. That writes only refs and the refspec of that remote.
2. **A start is one press, on one question: alone or with a team.** Alone is Self-approval (`required_approvals: 0`). `bfc init` wrote 1, with which somebody who works alone cannot approve a plan of their own.
3. **The remote is not asked for.** It is `origin`, else the first one, and the plans of a repository without a remote stay in the clone (Local mode). Who wants something else writes `.beforecode/config.yaml` first; a config that is there stays as it is.
4. **It writes the config and nothing else into the folder.** The templates and skills that `bfc init` wrote are not read by the app. The window says so before the press, and that the file is to be committed. The app commits nothing on a branch.
5. **While the remote does not answer nothing starts**, for it may have plans, and two histories would have to be joined. `bfc` offered Local mode then.
6. **In Local mode the sync has nothing to do, and says that the plans stay in the clone.** It was shown as a failure.

## Consequences

- No call of the app falls back to `bfc` any more. An app that finds something wrong with the plans says so; there is no `bfc doctor` to send the developer to.
