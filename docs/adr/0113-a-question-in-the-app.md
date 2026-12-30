# ADR 0113: A Crewmate for a question works in the app

Date: 2026-12-30. Status: accepted, with #31 (last slice of step 6b of #1). Takes over decisions 6 to 12 of ADR 0060 of BeforeCode. Its place in the line for room is added to ADR 0112.

## Decision

1. **It shares with the Crewmate of a Task all that is not about a Task** (`src/main/crewmate/worker.ts`): the kept session, words, stop, the limits, the log. `crewmate.ts` adds the Claim, the checks and the merge, `question.ts` the laboratory and the answer.
2. **The Runner starts both**, from one line for room. A question stands before all Tasks. It needs no plan that is worked on.
3. **The answer is a tool with four fields**: the answer, how sure it is, the evidence, and what was not checked. `bfc` looked for the headings in a text.
4. **Reports go into a file of their own that only grows**, `crew/questions/<ID>.reports.jsonl` in the clone. Closing removes the worktree and nothing else.
5. **Nothing leaves the worktree**, by the same rules as `bfc hook shell`, and it runs no `bfc` at all. What the prompt needs of a plan is in the prompt.
6. **Old ones are closed when a repository opens and when a new question is asked.** No timer of its own does it.

## Consequences

- The First mate still starts questions with `bfc crew spawn` until 6c, where the rule about the developer's words comes to the tool.
- `bfc` does not list the questions of the app, and the app does not list those of `bfc`. IDs of both have one place for worktrees; a new one looks whether its place is free.
