# ADR 0119: The app makes plans and ends them

Date: 2026-12-30. Status: accepted, with #43 (step 7 of #1). Ends decision 4 of ADR 0103.

## Decision

1. **A new plan is one commit with the Intent that was written.** `bfc new` wrote its template first and the Intent after it.
2. **Close and done are written in the app**, on the press of the developer, with the Events of `bfc`. A plan that needs no plan check because the developer says why keeps the reason (`skip_check`).
3. **A required plan check is asked of GitHub when the button is pressed**, never from an answer of before. When GitHub cannot say, the plan is not done.
4. **A done after the merge** (`done.on_merge: auto`) is looked for with the sync of the open repository, once a minute, and only while a plan is in progress. It is shared at once.
5. **The usage and the conversation are read from their files.** A line that was cut off is counted or left out; `bfc` refused to show the conversation then.

## Consequences

- In Local mode there is no sync, and so no done after the merge, as in `bfc`.
- The app runs `bfc` only for its version and in a folder without plans.
