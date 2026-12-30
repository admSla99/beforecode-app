# ADR 0114: The Change review runs in the app

Date: 2026-12-30. Status: accepted, with #33 (first slice of step 6c of #1). Takes over ADR 0040 and 0046 of BeforeCode.

## Decision

1. **The reviewer has no shell.** It reads files, and the change with one tool of the app. What `bfc show` printed for it, the plan and the Handoffs with their Evidence, is in its prompt.
2. **The verdict follows from the findings.** The reviewer gives findings and a summary with a tool. The app says "blocking" when one is, so the two cannot disagree. The files in the plan are those of `bfc`.
3. **Where the review stands follows from the plan and its branch**: the newest review and the commit that it read. A review that judged the branch as it is counts; after any new commit the change is read again. The clone keeps only the session, and that its fixes were reported.
4. **Fixes run their checks through the app**, as a Task does. The next round sees what came out. In the first trial a reviewer noted that it could not tell whether the new tests were ever run.
5. **A person decides after 3 rounds of fixes.** They start the plan again, which allows 3 more, or commit on the branch themselves. The same start goes on after fixes that were stuck and after a review without a verdict.
6. **It is a step of the plan, not a Crewmate**: it takes room and waits at the limit of the subscription like one, but it has no cost limit and takes no words.
7. **The rigor of a plan is told to its Crewmates**, and at `quick` no review runs. The Intent wins over the config, as before.

## Consequences

- When the review has passed, the plan is not worked on any more. The pull request comes with the next slice.
- A review costs two sessions for each round that finds something, at most eight before a person is asked.
- The rules for the reviewer are part of the app. A copy of a review skill in a repository is not read.
