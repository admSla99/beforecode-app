# ADR 0137: The phone says when something waits for the developer

Date: 2027-01-02. Status: accepted, with #75 (part of #64).

## Context

A phone stops the page of BeforeCode when it is not in front (ADR 0131), so the page cannot say that something waits. Web Push can: the app hands an encrypted message to the push service of the browser, which wakes the service worker of the page (ADR 0136). Nothing in the app told the developer of news outside its window before, on the desktop neither.

## Decision

1. **The app encrypts and signs with `node:crypto`**, in `devices/push.ts`. The issue proposed the package `web-push` when its dependencies are few. Version 4.0.0 has four, and about 15 packages with theirs, some of them years old, for what Node has itself. The code is about a hundred lines, and a test has the example of RFC 8291.
2. **A notification has the kind of thing, the name of the repository and the Short ID.** The push service sees none of it: the text is encrypted for the browser. It sees the address of the computer that asks, when, and how long the text is. The signature names the project on GitHub, not the developer.
3. **What is told is what the list has under "Waits for you"**: each Question, plan check with Findings, review, submit, merge and Blocked Task of the Inbox, and a plan whose Plan phase waits for the developer. The limit of the Claude subscription and the cards for a final Gate are not among it. Several Questions of one plan that come together are one notification.
4. **Each thing is told once.** What was told is in `notifications.json`, and is written before it is sent: when the app ends in between, a thing is told never, not twice. What the developer has in front counts as told. What waits already when the first device turns notifications on, or in a repository that is added, is not new. A thing can be new again after it was gone for 90 s, such as a plan that comes back for another review.
5. **A Plan phase has to last 90 s before it is told.** A plan waits for a moment between two phases, or until the app sees the merge that the developer just made.
6. **A reply of the First mate goes to the device that the message came from**, when its page is not in front. All else goes to every device that turned notifications on.
7. **None comes while a client that is in front shows the repository.** A phone may stop a page before that can say that it is not in front any more, and its stream looks open for long. So a page in front says so every 20 s, and the app takes its word for 50 s.
8. **The address comes from the device, so it has to be one of the push services** of Chrome, Safari or Firefox, over HTTPS on the usual port. It is checked when it comes and before each request, and no redirect is followed. Else a device could have the app send requests into the local network.
9. **The subscription belongs to the paired device**, in `devices.json`, and goes with it. It is also forgotten when the push service says 404 or 410. The key of the app is in `notifications.json`. Only the user may read both files where the system has modes. No log and no error has an address.
10. **Turning it on is no call of `src/shared/api.ts`**, but `POST /push/on`, `/push/off` and `/push/state`: it is about the device that asks, and the window has no such thing. It needs the same two locks.
11. **The page asks for the permission only after the press** in the menu under the name of the repository. On an iPhone only the app on the home screen has notifications, and the page in Safari says so. The menu offers it on a narrow screen only: from 880 px on nothing changes.
12. **A tap opens the conversation for what is decided on a card there** (a Question, a Finding, a merge, a reply), and else the plan. A page that is open goes there by itself and keeps what was typed. Without a connection it goes there when that is back, unless the developer went elsewhere. The repository is named as in the list, because its folder is nobody's business.

## Considered options

- **Declarative Web Push**, which Safari has beside this. A tap would load the page again and lose what was typed.
- **Telling everything again until it is done.** The list has the number of what waits; a phone that rings twice is turned off.
- **Words of the Question in the notification.** It stands on the locked screen, for everybody to read.

## Consequences

- The app needs the internet to reach the push service. What does not get through is tried again after 10 s, 1 min and 10 min, while the app runs.
- A repository in front of a window that the developer left open at their desk tells nothing. The app knows that its window has the focus, not that somebody sits there.
- A thing that came within 50 s after a phone was stopped without a word counts as seen.
- Two repositories with the same name and the same folder above are not told apart by a tap.
- Edge on Windows has a push service of its own, which the app does not know.
- [Safari takes the permission away](https://developer.apple.com/documentation/usernotifications/sending-web-push-notifications-in-web-apps-and-browsers) from a page that shows nothing for a push, so the service worker always shows something.
- The tests reach no push service, and Electron has none. What iOS and Android do is in the run by hand in `README.md`.
