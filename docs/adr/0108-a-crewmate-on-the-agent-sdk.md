# ADR 0108: A Crewmate runs on the Agent SDK

Date: 2026-12-30. Status: accepted, with #19 (third slice of step 5 of #1). Applies ADR 0104 to the Crewmates of ADR 0055 and 0058 of BeforeCode.

## Decision

1. **A Crewmate is one kept session in the worktree of its Task** (`src/main/crewmate/`). Beside the tools that read it has Bash, Edit and Write. The app decides on each use of these: a command by the gate (ADR 0106), a file by its place in the worktree.
2. **Without the gate there is no session.** The hook is registered with `onFailure: "block"`, so a Claude Code that does not run it ends at the start or refuses the tool. A result of such a tool that the app was not asked about ends the session.
3. **It ends each turn with a report**, a tool each: `report_done`, `report_stuck`, `report_decision`. `report_done` has the note of the Handoff, and refuses while something is missing: a commit, a check, a note. The agent learns it in the same turn. A turn without a report gets one more.
4. **A conflict goes back to it once**, and it has to check again. The second one makes it stuck.
5. **Who waits keeps everything**: the Claim, the session, the worktree. Words start it again. `giveBack` releases the Task, and a decision becomes a Question to the plan author.
6. **It leaves the config of git alone.** A worktree shares that of the clone. In the first trial the agent set `user.email` there, by a rule in the developer's own CLAUDE.md, and changed who the developer is in the clone. `gate.allow` can permit it with `git config`.
7. **It runs no `bfc`.** Its tools do what it needs.

## Consequences

- Nothing in the app starts a Crewmate yet. Tasks go through `bfc` until step 6, which adds which Task is next, several at once, words while it works, the cost limit, the limit of the subscription and the help of the First mate.
- The rigor of a plan does not change what it is told yet.
- `bfc` 0.12.0 lets an agent change the config of git in the clone. It is not changed there.
