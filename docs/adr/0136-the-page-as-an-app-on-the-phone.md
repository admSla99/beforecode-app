# ADR 0136: The page is an app on the phone

Date: 2027-01-02. Status: accepted, with #72 (part of #64).

## Context

A paired device has the page of the window in its browser (ADR 0132). On a phone it should open from the home screen, without the bars of the browser, also when the computer does not answer. The app is updated more often than a phone forgets a page.

## Decision

1. **The app writes the name of the computer into the page and the manifest.** It is the first part of its name in the tailnet, which whoever asks has in the address already. Under the icon stands only that name, because there is place for one word. Each computer is an app of its own, because it has an address of its own.
2. **All that a phone needs to install the page is there without pairing**: the manifest, the icons and the service worker. A browser asks for the manifest without cookies. It is only for the tailnet, as the page is.
3. **The service worker keeps the files of the page and nothing else.** It has nothing to do with calls and events. It asks the app for the page each time, and gives the kept one when no page comes within 4 s. So the next opening after an update has the new page.
4. **It keeps a page whole or not at all.** The app puts the ID of the page and the list of its files into the script, so each update has another script, which takes the new page and drops the old one.
5. **A page says which one it is with each call, and the app refuses another one before anything runs** (412). The ID is a hash of the built page, not the version of the app: when nothing in the page changed, it goes on. Who sends no ID is no page, and is answered.
6. **An old page says so and loads again by itself, once.** When something is typed in it, or when it is still old after that, it waits for the developer to press **Load again**.
7. **In the browser of an iPhone the page to pair says to add it to the home screen first**, because the app there does not have the cookies of Safari.
8. **The name of the computer is at the top of a narrow screen**, on the page to pair, on the page without a connection, and in the title. From 880 px on only the title has it, and nothing else changes.

## Considered options

- **Giving the kept page at once and the new one the next time.** It opens faster, but is old once after each update.
- **Keeping the last conversation to read without a connection.** A phone that is lost would have it.
- **The version of the app in place of the hash.** Two builds of a developer have the same one.

## Consequences

- Chrome on Android sends the address, the name and the icon of the page to Google, which makes the app. So the name of the computer in the tailnet gets there when the developer installs it.
- A name that changes in the tailnet is another address, and so another app, which has to be paired.
- The browser keeps beside the cache the folders of the repository that was on the screen and of those that are folded in the list (ADR 0132), and the ID of an old page. They hold no plan and no message.
- The splash screen of Android is light in the dark too, because a manifest has one color.
- The tests have the Chromium of Electron. They show that the page can be installed, and what the service worker does. What Safari and a home screen do is in the run by hand in `README.md`.
