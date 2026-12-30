# ADR 0111: Words to a Crewmate, stop, and the help of the First mate

Date: 2026-12-30. Status: accepted, with #25 (first slice of step 6b of #1). Takes over ADR 0057 of BeforeCode, and decisions 3, 4, 5 and 8 of ADR 0058, for the Crewmates of the app.

## Decision

1. **Words wait in a file of the clone until a session read them.** One that runs gets them over its input and reads them when its command ends; Claude Code says which it read. Words that come as the turn ends get a turn of their own, and those that are still left get one more before the merge.
2. **A report from before words does not count.** The session has to report again, also when it changed nothing.
3. **Words that a failed session got start none again by themselves**, or a Claude Code that cannot start would be started without end. The next session gets them.
4. **A stop interrupts the turn, waits a second and ends the process.** The result of an interrupted turn comes before its command has ended. The SDK alone gives the process more time, in which words that wait begin another turn. After a stop the gate refuses every tool.
5. **Stopped is a mark of the clone.** No restart and no new start of the plan takes it away, only words.
6. **A Crewmate that cannot go on waits for the First mate once for each Claim**, when there is one (`help`). `leave` gives its Task back when a turn of the First mate ends without words for it. Words of the developer allow a new help.
7. **Words also start a Task that was given back**, with its worktree and a new session. An open Task has no Crewmate that could hear them, and a Blocked one waits for its answer in the plan.

## Consequences

- The window and the First mate still use `bfc crew` for this until 6c. Until then the Runner of the app has no First mate, and a Task is given back at once.
- The rules for the words are text for a model, as before: whether they widen a Task is judged by the Crewmate.
