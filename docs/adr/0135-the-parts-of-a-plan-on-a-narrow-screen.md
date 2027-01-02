# ADR 0135: The parts of a plan on a narrow screen

Date: 2027-01-02. Status: accepted, with #71 (part of #64). It goes on from ADR 0134.

## Context

Below 880 px the page of a plan had its document, outline, Discussion and Gate under each other in one long scroll. The Gate was after the whole document, and the keyboard left no place to write. The session of a crewmate was a panel of a fixed width.

## Decision

1. **The page shows one part at a time**: the document, the outline, the Discussion, or the Gate. A row under the title has one tab for each. The other parts lie over the document, which keeps its place. What is chosen in the outline, and the part that a Message points at, show the document.
2. **The Gate has a part of its own**, named after what can be done there, so Approve and Submit are never under a finger that scrolls. The tab is also there when the Gate says why not. It goes when the Gate is taken.
3. **The facts of the plan and its phase scroll with the document.** Only the title and the tabs stay.
4. **The parts of the document have one button, "⋯"**, for "Comment on this" and "Ask Claude", which the window shows under the mouse. Both lead to the Discussion, where the box to write is above the Threads and all scrolls as one.
5. **While the developer writes in a plan, all else goes**: the title, the crewmates and the text box to the First mate, and on a low screen the tabs too. A button of the form leaves the field the focus while it is pressed, or the page would move under the finger and the press would miss. The field is left when the form is sent. Nothing else gives a field the focus on a touched screen, also not the edit of a draft.
6. **The session of a crewmate fills the screen, the bar at the top too**, because it is about one crewmate and its head says which. It has one entry in the history, above the plan and below the list. A tab of the plan has none: back goes from each part to the conversation.

## Considered options

- **Approve and Submit in a bar that is always seen.** It takes place from the document and is near the finger that scrolls.
- **"Comment on this" and "Ask Claude" always seen.** With them the criteria are twice as high.
- **The box to write at the foot of the Discussion, as in the window.** With the keyboard open it covers the Thread that is answered.

## Consequences

- From 880 px on nothing changes.
- "Ask Claude" for a text that is selected still needs a mouse or a keyboard. On a phone a Question is about a part or the whole plan.
- The tests have the Chromium of Electron, as in ADR 0134. Safari and a real keyboard are in the run by hand in `README.md`.
