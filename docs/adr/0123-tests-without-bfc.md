# ADR 0123: The tests are without bfc

Date: 2026-12-30. Status: accepted, with #51 (last slice of step 7 of #1). Ends decision 4 of ADR 0118 and the second consequence of ADR 0100, but for Go.

## Decision

1. **What `bfc` 0.12.0 answered is recorded, and stays the measure** (`test/recorded/`). The random plans of the tests come from a fixed seed, so the app has to say the same of the same plans: the list and the page of a plan, what a person may do and why not, which Task is next, the work and the Inbox, the settings, and the verdicts of the shell gate. The recordings were made on 2026-12-30 with the released program, those of the gate on Windows and on Linux, because a path means something else there.
2. **The files that the app writes are compared letter by letter** with those that `bfc` wrote for the same step (`finish.test.ts`): each Event, each kind of Message, a new plan, an Acknowledgement. A Handoff is compared by what its YAML says.
3. **Words that name a command were changed in the recordings** to those of the app, and nothing else.
4. **A recording is changed by hand, and only with a rule that is changed on purpose.** There is nothing to record it with any more.
5. **`faults` in `test/terminal.ts` takes the place of `bfc doctor`**: no file that cannot be read, and no Event that changes nothing.
6. **The repositories of the tests are made by the app** (`newProject`) or written straight into the Plans ref (`solo`).

## Consequences

- `npm test` needs no network and no download. It still needs Go for `test/fakeclaude`: the app starts `claude` as a program without a shell, and on Windows only an `.exe` is one.
- Another seed tries other plans only where nothing is compared with a recording, as in the test of the sync.
- A Change review and a plan check are written by the app as when `bfc` still read them in the tests of step 6; their recorded form is what `review.test.ts` and `delivery.test.ts` read from the file.
