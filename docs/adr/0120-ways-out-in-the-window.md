# ADR 0120: A conflict, a Finding and a required check are settled in the window

Date: 2026-12-30. Status: accepted, with #44 (step 7 of #1). Ends the last consequence of ADR 0103. Changes ADR 0033, by which the app offers only submit and approve.

## Context

Three things could be settled only with `bfc`: two versions of a document, a Finding that the developer accepts, and a plan that needs no plan check. Without a terminal each would be a dead end.

## Decision

1. **A conflict is one card above every page.** It names the plans and documents and has two buttons, mine and theirs. A press takes the whole document of that side, as `bfc pull --keep` did, and the documents that do not conflict of both. The app shows no comparison: both versions stay in the history of the Plans ref.
2. **The merge keeps both parents and is built on the state that the card is about.** When somebody wrote meanwhile it is built again with the same choice.
3. **A Finding is accepted on its card**, with a reason. An Acknowledgement is about a check, so it covers all that this check found, and the card says so. The rule is that of the TUI: only the plan author.
4. **Done is a button on the page of a plan whose pull requests are merged, or whose Tasks are completed and no pull request is known** (#53), as in Local mode, where the developer merges the branch by hand. It asks once more, because done is final. Where a required plan check is missing, a reason takes its place.
5. **Withdraw, request changes and close get no button.** The First mate takes them on the developer's words.

## Consequences

- While Claude is not there, nobody can withdraw or close a plan.
- Who wants something of both versions keeps one and has the First mate or the Grill change the draft, or edits it (ADR 0125).
