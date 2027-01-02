# ADR 0129: Several projects stand side by side in one window

Date: 2027-01-01. Status: accepted, with #76 (part of #64). Replaces the menu of the last 5 repositories, and the key `open` of ADR 0128.

## Context

The service works in several repositories at once (ADR 0128), but the window showed one, and read all of it again after each change to another. What went on in the others was not seen, and nothing in the window closed one.

## Decision

1. **The list at the left has every open repository with its plans.** What is in the list is open, and what is open is in the list: one key of the settings, `repositories`, says both. So the repositories of the old menu are in the list after an update.
2. **With one repository the list looks as before**, with a row for the First mate and no name of the repository.
3. **The window keeps the state of each repository**, and its page too, hidden, from the first time that it is shown. So a change loads nothing and loses nothing that was typed. Every call names the repository it began in.
4. **The number beside a name is what waits for the developer there**: the cards, and the plans under "Waits for you" without a card. The cards of all repositories have no common place (decided by the maintainer, 2027-01-01).
5. **Leaving a plan for another repository does not stop Claude's answer on it**; leaving it for another page of the same repository does, as before.
6. **The order of the list is the order in which repositories were added**, the newest first. A click moves nothing.
7. **The page keeps what is folded**, not the app: a phone may fold others than the desktop.
8. **The app looks at the work of a repository that is not on the screen every 15 s**, in the clone alone, and asks GitHub only when something changed there.

## Considered options

- **Reading a repository again when it is shown.** It needs less memory, but shows old or no numbers in the list, and what was typed has to be kept apart.
- **A menu beside each name.** It does not fit into the narrow list; the menu at the top is that of the repository on the screen.

## Consequences

- At the start the app reads all repositories of the list. One that is slow or gone holds up no other.
- A page that was shown stays in memory until its repository is removed from the list.
