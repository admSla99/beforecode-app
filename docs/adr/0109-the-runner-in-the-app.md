# ADR 0109: The Runner works in the app

Date: 2026-12-30. Status: accepted, with #21 (first slice of step 6 of #1). Takes over ADR 0037, 0038 and 0062 of BeforeCode. The room on the computer and the limits (ADR 0061) come with the next slices.

## Decision

1. **The Runner is a part of the app, not a process** (`src/main/runner/`). It works every plan that somebody started, in every clone, until the Tasks of the plan are merged. It needs no lock of the clone: the app runs once for each user (#22).
2. **It looks at everything again after each change**: the Plans ref, the worktrees, and one small file for each plan and for each Crewmate. A look decides what can go on now. After a restart the first look is like any other, so there is no second way to go on. Beside the changes that the app sees, it looks every 15 seconds.
3. **A plan stays started while something waits**, such as an answer, a checkout that has its branch, or a Task that somebody else holds. The runner of `bfc` ended then, and something had to start it again. It ends when all is merged, or when the plan is no longer approved: then it has to be started again.
4. **What an agent gave back waits for a person.** A Paused Task goes on by itself when its Question is answered, or when a person released it. One that a Crewmate gave back without a Question goes on when somebody starts the plan after that. A restart is no such start.
5. **The clone knows of each step before it happens**: that a Claim is about to be made, the session once it has a name, and the work that was reported done before it is merged. The app may end at any of them.
6. **In the git of the clone the Tasks take turns** for worktrees, merges and Handoffs. Syncs of a clone take turns apart from that, also with that of the window, so that a slow network holds no merge up.
7. **An error stops one Task**, which is tried again after 30 seconds, then after twice as long each time, up to 15 minutes. What the session ends with is no such error: it makes the Crewmate stuck.
8. **An answer on a plan that the app works on is written by the app.** `bfc reply` would start its own runner for it (this ends ADR 0102, decision 5, for these plans).

## Considered options

- **The scheduler of `bfc`**, which remembers what it tried and polls files. Not chosen: what it remembers is gone after a restart, and after one it tried what an agent had given back once more.
- **Ending the run when only waiting work is left.** Not chosen: it was right for a process that must not stay for nothing. The app is there anyway.

## Consequences

- Nothing in the window starts a plan here yet. Tasks go through `bfc` until 6c.
- Until 6b nothing limits how many Crewmates work at once, a stuck one gives its Task back at once, and nobody can say something to one or stop it.
- When every Task is merged nothing follows yet: the Change review and the pull request are 6c.
- A completed Task whose merge conflicts has no session any more. A person merges the branch of the plan in its worktree and commits; then the app goes on.
- When `bfc` works the same plan, each leaves the Claims of the other alone.
