# ADR 0105: The Grill, plan.md and the answers of the AI run in the app

Date: 2026-12-29. Status: accepted, with #13 (step 4 of #1). Applies ADR 0104 to the sessions of ADR 0012, 0017, 0022 and 0028.

## Decision

1. **Each is one turn of a session like that of the First mate** (`src/main/agent/session.ts`): the installed `claude`, tools that only read, and one tool of its own. The Grill has `ask_round`, writing has `save_plan`, an answer has `reply`.
2. **The app decides which turn comes**, not the agent: a round while there are fewer than 3 and none has an open Question, else `plan.md`. A round that asks nothing leads to `plan.md` at once.
3. **A round is one call and one commit.** With a mistake in one Question none is written.
4. **`save_plan` takes only a document without problems**, on a draft, and in place of the `plan.md` that the turn read. When somebody changed it meanwhile, nothing is written.
5. **The prompt has everything**: the Intent, `plan.md`, the Questions with their answers, and for an answer its Thread. The Grill keeps a session for each plan so that it remembers what it read in the code. Writing `plan.md` begins a new one.
6. **What the agents are told is part of the app.** The copies of the skills `grill-intent`, `write-plan` and `answer-thread` in `.beforecode/skills/` describe `bfc` commands and are not read.

## Consequences

- ADR 0002 let the copy of a repository win over the skill of `bfc`. A repository that changed one has to say so in another place; there is none yet.
- A Grill that `bfc` began goes on in the app with a new session. Its Questions and answers are on the plan.
- The Grill of `bfc` in a terminal and that of the app may run at the same time on one plan. Then both ask.
