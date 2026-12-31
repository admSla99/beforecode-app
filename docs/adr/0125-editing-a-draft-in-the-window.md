# ADR 0125: The author edits a draft in the window

Date: 2026-12-31. Status: accepted, with #61. Adds to what the window offers after ADR 0120.

## Context

Only agents wrote `plan.md` and the Intent. A typing error needed a turn of Claude, and nothing could be changed while Claude was not there or its limit was used up.

## Decision

1. **The plan author edits the Plan document and the Intent of a draft on the page of the plan**, as plain Markdown. The rule is the action `edit` of a plan, checked again on the state that the write is built on. The First mate and the Grill keep `saveIntent` and `savePlan` with their own rules.
2. **A save names the text that the edit began with**, not the one that a sync brought since. When the document is another one by then, nothing is written. The app offers no merge: the person copies what they typed and edits the new version.
3. **The Intent is edited whole, with its front matter.** The title, the labels and the rigor are the author's, and a form beside the text would hide a key that it does not know. The app writes what was typed; it only makes the line ends LF and trims the end.
4. **What is typed is in the state of the window, not in the page of the plan.** So neither a reload nor another page takes it away. It is not kept on disk: Quit drops it.
5. **While an edit is open the page offers no Gate.** Submit and approve are about what is saved, and a submit would leave the edit without a draft to be saved to.

## Left open

- A draft without `plan.md` offers no edit of it; the Grill writes the first one.
- The Intent of an approved plan cannot be edited, although `bfc edit --intent` allowed it for the `rigor`.

## Consequences

- The recordings of `bfc` do not know the action `edit`; the tests take it out before they compare (`ofBfc`).
- The First mate sees the action too when it reads a plan. It is about the person at the window.
