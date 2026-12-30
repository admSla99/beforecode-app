# ADR 0110: The app stays in the tray when its window closes

Date: 2026-12-30. Status: accepted. Decided by the maintainer in #1 (decisions 3 and 6), built with #22. Replaces the background process of ADR 0037 of BeforeCode for the work that the app does.

## Decision

1. **Closing the window hides it.** The page stays as it is, with what was typed. Turns, Crewmates and syncs go on as they do without the focus.
2. **Only Quit ends the app**: in the menu of the icon in the tray, and in the menu under the repository's name, for desktops without a tray. Quit ends the turns; the Crewmates go on at the next start (ADR 0109).
3. **The app runs once for each user.** Starting it again shows the window that is there. When the first one is just ending, the second start follows it.
4. **Without a repository, closing ends the app.** There is nothing to go on with.
5. **It does not start with the computer.** After a restart the work goes on when the person starts the app.

## Considered options

- **A separate process for the work.** Not chosen by the maintainer: a second process to start, stop and update, and to find when it hangs.
- **Closing the page and opening a new one.** It frees the memory of the page, but loses what was typed and opens slower.

## Consequences

- The app from the source and an installed one have the same directory, so only one of them runs at a time.
- When the computer shuts down the app is not asked. What the clone keeps is enough to go on (ADR 0109).
