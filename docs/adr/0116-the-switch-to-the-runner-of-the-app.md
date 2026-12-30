# ADR 0116: The window and the First mate use the Runner of the app

Date: 2026-12-30. Status: accepted, with #37 (last slice of step 6 of #1). Ends decision 5 of ADR 0102 and the last consequence of ADR 0104.

## Decision

1. **One interface stands between the app and its crewmates** (`src/main/crewside.ts`): what they do, and what is done with them. Behind it is the Runner. The tests of the window and of the First mate that say which crewmates there are still have `bfc crew` behind it (`test/bfcCrew.ts`), so they stayed as they were.
2. **What a crewmate did is read from its log.** The app writes its model, its reports and its errors there beside what the session said. So it is still there when the Task is merged.
3. **`bfc work` still says what a plan waits for, and the app corrects it** for a plan that it works on: the Plan phase, the steps after the last Task, and what is Queued. bfc takes a crewmate of the app for somebody who holds a Task.
4. **Starting is a button** where the window showed `bfc run` to copy, and what the First mate does after an Approval.
5. **A stuck crewmate that the First mate did not help keeps all it has** and waits for words of the developer, as since ADR 0104. **A decision becomes a Question** to the plan author then, and its Task is given back until they answer.
6. **No answer goes through `bfc`**, because it would start its runner. Beside a runner of `bfc` that is alive the app starts nothing.

## Consequences

- Work that `bfc` began is finished with `bfc`: `bfc run <id>` in a terminal, or `bfc run stop <id>`, which gives its Tasks back. The app then takes them up in their worktrees.
- A crewmate for a question that `bfc` started does not show any more. `bfc crew show` still has its reports.
- The app still reads `bfc work`, `inbox`, `usage` and `config`, and `bfc sync` marks plans done. Step 7 ends that.
