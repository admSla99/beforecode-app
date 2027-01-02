# ADR 0131: A client that did not hear all events reads what was so far

Date: 2027-01-02. Status: accepted, with #66 (part of #64).

## Context

The window learned what runs only from the events since its start. A phone joins in the middle, and loses its connection each time it is locked.

## Decision

1. **The app keeps what the events told.** `FirstmateSoFar` has the last event of each message and wake of a repository, the last 20 as a client keeps; `AnswerSoFar` has the events of the answer that runs on a plan, or of the last one when it failed. A client folds them as it folds events, so it shows what one shows that heard all.
2. **Events of these two have a number, and the answer says which was the last one in it.** The answer of a call and an event may arrive in any order. A client takes what it heard since it asked and the answer does not have, and drops what comes late.
3. **The answer replaces what the client shows**, so nothing stays at work that ended in the gap. What was typed, the open plan and the page stay.
4. **All else is read again as at the start.** The crewmates come as an event when a client opens or follows a repository. Cards that came as an event during the read are newer than its answer.
5. **Coming back is one call, `AppStore.rejoin`.** It also says once more what the client shows, because the app forgets a client whose stream ended (ADR 0130). The page in a browser calls it when its stream opens again (#68); the window never has to.
6. **The IDs of the cards and the numbers of the work begin at the time of the start of the app, not at 1.** Else a client that was away during a restart could press the button of another card with the same ID, or take new work for old.

## Considered options

- **Sending the lost events again (`Last-Event-ID`).** The app would have to keep all events for the longest gap, and a client that joins needs the state anyway.
- **Merging the states by what comes later.** It needs a rule for each case, such as a wake that ended without a word just before the answer came.

## Consequences

- What is so far is gone when the app ends, as the messages that wait are.
- A plan that is opened shows a running answer, and not one that failed before.
- `rejoin` did not read the list of repositories again, and no event told that it changed. Since ADR 0132 it does, and the event `repositories` tells.
