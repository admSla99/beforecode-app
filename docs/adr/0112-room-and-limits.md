# ADR 0112: Room on the computer, and the limits of cost and of the subscription

Date: 2026-12-30. Status: accepted, with #27 (second slice of step 6b of #1). Takes over decisions 1 to 5 of ADR 0060 and ADR 0061 of BeforeCode, and the turns for room of ADR 0062, for the Crewmates of the app. The settings are those of `bfc`: `crewmate.max_cost` and `crewmate.auto_resume`.

## Decision

1. **One line for room in the whole app** (`src/main/runner/room.ts`), in memory. The numbers are those of ADR 0061. The computer is one, so the plans of all clones stand in one line; `bfc` has one for each clone. Node reads the processors and the memory on every system.
2. **The limit of the subscription is one for the app too**, because the account is. It is in `limit.json` beside the settings, so that a restart does not forget it.
3. **What refused a turn comes from the last `rate_limit_event`**, and what Claude Code says then is no answer: it ends no limit, and words in the prompt do not count as read.
4. **A cost limit is given to each session by the SDK**, less what the earlier ones cost. Without readable settings none starts.
5. **Work that was reported done is merged, also when the limit came right after.** `bfc` stopped such a Crewmate until more was allowed, which paid for nothing.
6. **At used up credits the words that wait were tried**: only new ones start the Crewmate again.

## Consequences

- A refusal at the limit of the subscription was never seen with a real account, as in ADR 0061. The tests write it by hand. If it looks different, the Crewmate is stuck and its Task is given back.
- What `bfc` runs in the same clone is in the line only once a reading shows it.
- On macOS Node counts only memory that is quite free, so fewer Crewmates start there than would fit. One always does.
- Nothing in the window shows or resumes this before 6c.
