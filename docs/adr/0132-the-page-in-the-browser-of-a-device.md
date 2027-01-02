# ADR 0132: The page of the window runs in the browser of a paired device

Date: 2027-01-02. Status: accepted, with #68 (part of #64).

## Context

The app answers paired devices over HTTP (ADR 0130), and a client that missed events can catch up (ADR 0131). The window talks to `window.bfc`, which only the preload script gives.

## Decision

1. **It is the same page.** Without a bridge of the preload script, `main.tsx` makes one over HTTP (`lib/web.ts`). The views know of it only what a device may not do, which they do not offer, and that there may be no connection.
2. **The server gives the page to everybody in the tailnet**, also to a device that is not paired: it has no data. So it does not ask where such a request came from, and a link or a QR code opens it. All else is asked only by the page itself.
3. **The code stands behind the `#` of the link.** No server gets it, and the page takes it out of the address at once. The developer still presses **Pair**, and sees what it allows.
4. **Without a connection all that writes is disabled, through `useAction`**, so a new form or button has it without doing anything. What was typed stays. A gap of less than 3 s is not worth a word.
5. **A message whose answer got lost is not sent again by itself.** The page says that it is not known whether it arrived, and puts the text back. When the connection is there again, the conversation shows whether it did.
6. **The page opens its stream again** when a phone had it in the background for 10 s, and when it heard nothing for 60 s. The app sends a beat every 25 s, as an event, because a page does not hear a comment.
7. **Each device keeps the repository on its screen for itself.** The list is that of the app: an event tells when it changes.
8. **The policy of the page allows requests to its own server**, which that of the window does not.

## Considered options

- **Sending a call again with an ID that the app knows.** It hides the gap, but the app has to keep the answers of all calls for the longest gap.
- **A page of its own for devices.** It would show less and differ more with each change.

## Consequences

- The end to end test has the Chromium of Electron as its browser, so that CI loads no other one. It does not show what Safari on a phone does; that needs the run by hand of #69.
- A browser may refuse to open a link that the page asks for only after an answer of the app, such as a pull request. The page says so then, with the address.
- A link in a text of Markdown has `target="_blank"`. In a browser it would take the place of the page otherwise; the window sends both kinds to the browser.
