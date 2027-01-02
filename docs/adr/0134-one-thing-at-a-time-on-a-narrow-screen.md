# ADR 0134: A narrow screen shows one thing at a time

Date: 2027-01-02. Status: accepted, with #70 (part of #64).

## Context

A paired device has the page of the window (ADR 0132), which was made for at least 900 px: the list at the left has a fixed width, Enter sends, and the buttons are made for a mouse.

## Decision

1. **It is one page with a layout for narrow screens**, the variant `phone` in `style.css`. It begins below 880 px, not 900: the window may be 900 px wide with its frame, and the page in it is then a little narrower. Above it no style of this holds.
2. **A bar at the top has the button for the list and the menu of the repository on the screen.** It stays above the list, a plan and the keyboard, so the name is always seen. The number on the button is the sum of the numbers in the list, for all repositories.
3. **The list lies over the page**, which stays as it is below it, with its place and all that was typed.
4. **Each thing over the conversation has one entry in the history of the browser**: the list, and the plan. The back of the system closes the upper one. What is closed in the page takes its entry away again, so no press of back does nothing. An entry is made only when the developer opens something, because Chrome skips one that a page makes by itself. On the conversation alone, back leaves the page as on any other. The window has no such entries.
5. **Enter breaks the line where the screen is touched** (`pointer: coarse`), whatever its width. Send then stands beside Stop while a turn runs and something is typed, because Enter does not send there. Nothing gives a text box the focus by itself on such a screen, because that brings the keyboard.
6. **The keyboard makes the page lower.** Chrome does so when the page asks for it. Safari does not, so the page takes its height and place from `visualViewport`. Safari says more than a second late there that the keyboard is gone. So the page is whole again as soon as the field is left, and does not wait for that.
7. **Each button and field is at least 44 px high and wide**, in the components of `components/ui`, so a new one is too. Fields have text of 16 px, because Safari zooms into smaller ones. Zooming by hand stays possible.

## Considered options

- **A page of its own for phones.** See ADR 0132.
- **Keeping the developer on the conversation when they press back there.** A page that can not be left is worse than one that is opened again.
- **`maximum-scale=1` against the zoom.** In Chrome it takes away the zoom by hand too.

## Consequences

- The page of a plan has its parts under each other, which is enough to read and approve it. Its own layout, and the session of a crewmate, are #71.
- A phone in landscape that is 880 px wide or more has the layout of the window, also with its smaller text, and Safari may zoom there.
- The tests have the Chromium of Electron at 360 px with touch, a lower page for the keyboard, and a notch. They do not show what Safari and a real keyboard do; that is in the run by hand in `README.md`.
