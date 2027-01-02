# BeforeCode

The Desktop app for plans that people approve and agents build. It takes the place of [admSla99/BeforeCode](https://github.com/admSla99/BeforeCode), a program in Go named `bfc`, which it does not need ([ADR 0122](docs/adr/0122-the-app-without-bfc.md)). An ADR below 0100 is one of [its ADRs](https://github.com/admSla99/BeforeCode/tree/main/docs/adr); [ADR 0100](docs/adr/0100-one-app-in-typescript.md) says which hold. Issues named below, such as #322, are of that repository too, except #1.

In the Desktop app the developer talks to the First mate and decides what waits on them, and a reviewer reviews plans (ADR 0027, 0044, 0054). It reads the list and the page of a plan from Git itself ([ADR 0101](docs/adr/0101-reading-plans-without-bfc.md)), writes Messages, submit and approve there ([ADR 0102](docs/adr/0102-writing-plans-without-bfc.md)), and syncs them with the remote ([ADR 0103](docs/adr/0103-syncing-plans-without-bfc.md)). The turns of the First mate, the Grill, writing `plan.md` and the answers of the AI run in the app too ([ADR 0104](docs/adr/0104-the-first-mate-on-the-agent-sdk.md), [0105](docs/adr/0105-the-grill-on-the-agent-sdk.md)); what goes on with the plans and what waits for you ([ADR 0118](docs/adr/0118-the-work-and-the-inbox-in-the-app.md)) are worked out there as well, and it makes, closes and finishes plans itself ([ADR 0119](docs/adr/0119-close-and-done-in-the-app.md)). It starts them in a repository that has none ([ADR 0121](docs/adr/0121-starting-in-a-repository.md)).

**The list of plans** is at the left, each plan once, under the first group that fits:

| Group | When |
| --- | --- |
| Done | it is `done`, for 7 days |
| Waits for you | the Inbox has a Question, Finding, review, submit, merge or Blocked Task of it, or its Plan phase waits on you, except at the limit of the Claude subscription, which is one card for all plans |
| Working | a session works on it, only stuck crewmates are left, its Change review runs, the runner takes it up next, or its crewmates wait for room or at the limit ("Queued") |
| Waits for others | its Plan phase waits on somebody else, or it is in review |
| Drafts | it is a draft that waits for nothing of yours |

A row has the title and at most one word: the number of open Questions to you, the completed Tasks of all, or "Queued". "First mate" above them has the number of cards in the conversation. **Find a plan** finds every plan that is not closed, in all repositories, by a part of its title or Short ID: Enter opens the first, Escape ends the search.

**The conversation** is the start screen: the turns of the First mate in this clone, each with its time and what the First mate did in a fold, then the messages that run or wait, then a card for each thing that is decided there. It opens at its end with the last 50 turns; a click shows earlier ones. The cards:

- A Question addressed to you, the oldest first: one click on an option records it, the recommended one is marked and none picked, and a field takes an answer of your own, word for word. Skip shows on a Grill Question only. A refusal stays on the card with what you typed. The others are one click away.
- A pull request that waits for your merge opens on GitHub; the address comes from the remote `origin`.
- The limit of the Claude subscription, while work waits at it for your Resume: one card, however many crewmates and plans wait, and none with auto resume.
- A Finding of a plan check leads to its plan. You accept it with a reason, together with all else that this check found ([ADR 0120](docs/adr/0120-ways-out-in-the-window.md)).

When you and somebody else changed the same document of a plan, a card above every page names it: **Keep mine** or **Keep theirs** takes that whole version, and nothing is synced before the press. The other version stays in the history of the Plans ref.

**The crewmates** (#322, ADR 0055) show above the text box while one works in this clone: how many, and for each plan a line that starts at the First mate and branches along the `after:` lines of the Tasks. Each Task has its text and state once, and one at work its last step in plain words ("Runs git log", "Edits run.go"). A crewmate that said nothing for 20 minutes is marked with since when; nothing stops it. Only one that waits for you has the color: for your answer, or stopped. The panel folds to one line, is folded beside an open plan, and scrolls when it is higher than 260 pixels. When a crewmate ends, a mark goes back along the line. A click or Enter opens its **session** at the right: the Task, the state, the model, how long it runs, the last report, and below them the texts and tool calls, each call in one line with its whole input on a click. While it is open the app reads every 2 seconds what is new in its log; the view stays at the end unless you scrolled up. Escape closes it. The session of a Task that ended opens the same way.

At the foot of a session you **say something to the crewmate** (#324, ADR 0057): Enter sends the text exactly as typed, Shift+Enter breaks the line. The words show at once as "not read yet" and change when the crewmate read them, with "You" or "First mate" above them; it reads them when the command it runs ends. Words that are refused come back into the box with the reason. They say how to do the Task and never change what was approved. A crewmate that is done or waits for the answer to its question has a sentence instead of the box. **Stop** at the top ends its turn and the command it runs and keeps its Task, session and work; it goes on when you say something to it. The panel stays while one is stopped, and a plan that has nothing else left is under "Waits for you". A crewmate that cannot go on "Waits for the First mate" (#325, ADR 0058), in the panel and in its session: its Task, session and work are kept, the panel stays, and the box takes your words for it, which start it again. It has no color, because it does not wait for you; when the First mate does not help, it waits for you and has the color.

**A question** (#326, ADR 0060) has a line of its own under the plans, without the branching line: what the crewmate finds out, and its state or last step. The panel stays while one is open. Its session begins with your words and its newest report whole, for an answer with how sure it is, the evidence and what was not checked; links open in the browser. The text box asks it further, also after an answer. While it works there is Stop; afterwards **Close crewmate** removes its worktree and keeps its reports. An answered one without activity for 7 days closes with a sync. The First mate starts one when you ask for something that needs a longer look, and tells you the answer.

**The cost limit** of a crewmate, of a Task or a question, is `crewmate.max_cost` in the personal file of the clone, `.git/beforecode/config.yaml` (a field in Settings is #313):

```yaml
roles:
  crewmate:
    max_cost: 5        # dollars; without it there is no limit
    auto_resume: on    # go on by itself after the limit of the subscription
```

Its session shows what it cost. One that used it up has the color of what waits for you, says what it cost, and has one button that names the amount and allows the limit once more. It takes no words before that.

**Queued** (#323, ADR 0061) is a crewmate that waits, for room on this computer or at the limit of the Claude subscription. It has its reason in the panel and in its session, and no color: the first starts by itself, and the second is one item for all. While work waits at the limit, a line at the foot of the panel, also when it is folded, says so, with the reset in the time of this computer when it is known and what comes next. **Resume** beside it, and on the card in the conversation, starts everything that waited. The switch **Auto resume** sets the personal key `crewmate.auto_resume` of this clone; with it the work goes on by itself and the card is gone. The switch shows only while work waits at the limit; elsewhere it is `on` or `off` in the personal file (Settings is #313). When the credits are used up or a spending cap is reached, a crewmate is stopped instead and has the color; your words start it again. The limit and a spending cap wake nobody.

**The text box** to the First mate is at the bottom of every page. Enter sends the text exactly as typed, because a Gate needs your words (ADR 0049); Shift+Enter breaks the line. The message shows at once in the conversation and the reply when the turn ends. While a turn runs, a line says so and Stop takes the place of Send. The turns of a clone go through one queue, one at a time, in order: a message sent during a turn waits and goes next, and Stop ends the running turn only. Another clone has its own queue, so a long turn in one holds up no other ([ADR 0127](docs/adr/0127-a-queue-of-the-first-mate-for-each-clone.md)). A wake looks for news when a repository opens, after each sync that brings changes, after your own writes, and when a crewmate got stuck, needs a decision or answered a question, or the runner finished a plan. It starts a turn only for something that the First mate waits on, and else shows nothing. What a failed turn was told is told again.

The First mate has no shell: it reads code, and does the rest with the tools of the app (`src/main/firstmate/tools.ts`). Submit, approve, withdraw and request changes happen when your message asks for them. **Close and done** wait on a card for your press, because they are final; "Not now" takes the card away, and so does closing the app. A turn has no time limit.

**The page of a plan** shows its state, author, approvals, labels and Short ID to copy; the Plan phase in one line, with **Start work** when the app can take the plan up, and **Mark as done** once its pull requests are merged or when none is known, which asks once more, and for a reason where a required plan check is missing; its Tasks, the Change review and the pull request with their state, holder and since when, and what the last Handoff of a Paused Task says; the newest plan check of each pull request, as the next paragraph says; the Plan document or the Intent with an outline; and the Discussion (comments, replies, Questions). On a draft its author edits the Plan document and the Intent there as Markdown, the Intent with its front matter ([ADR 0125](docs/adr/0125-editing-a-draft-in-the-window.md)): a text with problems, or one that somebody changed meanwhile, is not saved, and what you typed stays, also through a sync and while you look at another page, until you save, cancel or quit. The Grill writes the first `plan.md`. Claude Code answers a question about a part of the plan or the selected text; in the document Shift and the arrow keys select, and Enter asks. Submit and approve, with an optional note, are its other Gates (ADR 0033); under Self-approval Approve submits your draft too. Withdraw, request changes and close are for the First mate, on your words, and the app offers no claim.

**The plan checks** of a plan are on its page: for each pull request when its newest check was made and of which commit, whether it is stale, its Findings, the criteria that could not be verified, the summary of the agent, and who accepted it with which reason. An open pull request of an approved or in-progress plan without a check of its head and the present `plan.md` has a button that starts one, also when the app did not open it and under `check.run: manual` ([ADR 0126](docs/adr/0126-a-plan-check-by-hand.md)). The check reads the head that GitHub names, needs room on the computer and the limit like a crewmate, and writes nothing to GitHub. One that fails says why. Quit drops one that runs; press the button again. Findings are accepted on their cards in the conversation.

**A repository without plans** gets those of its remote when it opens. When there are none, the window asks whether you work alone or with a team, and one press writes `.beforecode/config.yaml` and the Plans ref ([ADR 0121](docs/adr/0121-starting-in-a-repository.md)). Commit the file yourself. Without a remote the plans stay in the clone.

**With several repositories** the list has each one with its plans under it ([ADR 0129](docs/adr/0129-several-projects-in-one-window.md)). A click on its name opens its conversation, in place of the row "First mate"; the arrow folds its plans, also after a restart. Beside the name stand a mark while something works there, "Not synced" or "Did not open", and how many things wait for you: its cards, and each plan under "Waits for you" that has no card. Changing to another one loads nothing: what you typed, the edit of a draft and the place in the conversation stay, and turns and answers go on meanwhile.

**The menu under the repository's name** is that of the one on the screen. It has the folder, **Add repository…**, **Remove from the list**, which deletes nothing on the disk and asks first while something works there or a document is not saved, the last sync with Sync now, Quit, and "Working alone" when nobody else has an active plan. When a sync fails, "Not synced" shows beside the name, with the reason in the menu; reading, answering and commenting go on.

Every repository that you opened stays open, also after a restart of the app ([ADR 0128](docs/adr/0128-several-open-repositories.md)): opening another one ends nothing there. The app syncs the plans ref of the one on the screen every 15 s while the window is focused, and that of every other open one once a minute, as it does for all of them without the focus. Under `done.on_merge: auto` it asks GitHub with it, once a minute while a plan is in progress, and marks a plan done whose pull requests are all merged ([ADR 0119](docs/adr/0119-close-and-done-in-the-app.md)). The app follows the clone without a click: a loop beside the sync loop looks at the work of the plans every 5 seconds, or every 15 seconds in a repository that is not on the screen, which reads only the clone and starts no `gh`. When it differs from the last time, a claim, a Handoff or the end of a run for example, the app reads the pull requests too and sends the result to the window as the `work` event. It also does so when the repository opens, after a sync that brings changes, after the app's own writes, and once a minute while a plan waits for its merge, because a merge on GitHub changes nothing in the clone. Beside it, every 5 seconds, the app looks at the crewmates, and the `crew` event tells the window when something changed. This look goes on without the focus and in the repositories that are not on the screen, so that a report wakes the First mate while you work elsewhere: every 15 seconds while a crewmate works, is stuck or is Queued and starts by itself, or the runner is at the steps after the last Task of a plan, and else once a minute.

**The look** (#330) is ink, greys and hairlines, in light and dark after the system. One color, `--warning` in `style.css`, means that something waits for the developer or failed, always with words. A view names the tokens of `style.css` and no color of its own; `look.test.ts` checks that and a contrast of 4.5:1. With reduced motion nothing moves. The window works from 900 pixels of width. Below 880 the page shows one thing at a time: the conversation or a plan, under a bar with the button for the list ([ADR 0134](docs/adr/0134-one-thing-at-a-time-on-a-narrow-screen.md)).

It is an Electron app with React and TypeScript (ADR 0052), one npm package.

## Install

Take the package for your system from the [latest release](https://github.com/admSla99/beforecode-app/releases/latest):

- Windows: `BeforeCode-<version>-windows-x64.exe`. It is not signed, so SmartScreen warns: **More info**, then **Run anyway**.
- Linux: `BeforeCode-linux-x86_64.AppImage`, or the `.deb`.

It needs `git`, and for the agents Claude Code (`claude`) installed and signed in; pull requests need the GitHub CLI (`gh`), signed in too. It takes the place of the app of admSla99/BeforeCode and works on the same plans; remove that one first. There is no package for macOS.

The app looks for a newer release at its start and every 4 hours, and downloads and installs one only when you press the button.

## Run

Needs Node.js 24.15 or newer with npm, `git`, and for the agents Claude Code (`claude`) installed and signed in. Pull requests need the GitHub CLI (`gh`), signed in too.

```
npm ci
npm run dev                         # the window reloads when the code changes
npm run build && npm start          # the built app
```

`npm ci` installs no Electron binary. `npm run dev`, `npm start` and `npm run test:e2e` download it first when it is missing (`install-electron`). On Linux, Chromium's sandbox needs user namespaces or its helper owned by root; when the app says so (Ubuntu 24.04 does):

```
sudo chown root:root node_modules/electron/dist/chrome-sandbox
sudo chmod 4755 node_modules/electron/dist/chrome-sandbox
```

## Package

`electron-builder.yml` has the packages:

```
npm run build && npx electron-builder --publish never    # into release/
```

- The Windows installer is for one user, needs no administrator and is not signed.
- The AppImage needs no `libfuse2`. Where `unshare -Ur true` fails, its start script adds `--no-sandbox` itself, so Chromium's sandbox is off there. The `.deb` sets the sandbox up when it is installed.

The `overrides` in `package.json` give `electron-builder` and `electron-updater` the fixed versions of `tar`, `minimatch` and `semver`, which the ranges they declare do not reach (#346). Each names the range it replaces, so packages that need `minimatch` 3 or 5 keep it. Remove an override when `npm audit` stays clean without it. Those of `@anthropic-ai/claude-agent-sdk` keep out the `claude` that the Agent SDK would bring, 330 MB for each system: they name a folder that is not there. The app runs the installed one.

## Release

A tag `v*` starts `.github/workflows/release.yml`. It takes only a commit of `main` whose CI has passed, makes a draft with the message of the tag as its notes, adds the packages, checks them against their `latest*.yml` and only then publishes. What fails leaves a draft, which no installed app sees.

```
git tag -a v1.2.3 -F notes.md && git push origin v1.2.3
```

The version of the app is that of the tag.

## Test

```
npm run check                       # TypeScript
npm test                            # vitest: main process and views
npm test -- --project renderer      # only the views
npm run build && npm run test:e2e   # Playwright starts the built app
```

What a test does not try is said by a stand-in from files (`Said` in `test/fake.ts`), a colleague or a second app is played by `test/terminal.ts`, and Claude Code by `test/fakeclaude`, which the tests build: they need Go and git. What `bfc` 0.12.0 said of the plans that the tests make at random is in `test/recorded` ([ADR 0123](docs/adr/0123-tests-without-bfc.md)). `PLANS_SEED=2 npm test` syncs in another random order. No test itself uses the network, your home directory or your Claude Code.

CI (`.github/workflows/ci.yml`) runs all tests on Linux. On Windows, where they are slow, a pull request runs only the tests that import a file it changed, as `npx vitest run --changed main` does; after a merge all run there too. So a test of one module should not import `test/service.ts`, which reaches most of the main process. A file that tests use without an import belongs in `forceRerunTriggers` in `vitest.config.ts`. The end-to-end tests and the packages are left out when only documents or unit tests changed.

## Layout

- `src/shared`: `types.ts` and `api.ts` have the calls and events between the window and the main process; `update.ts` has those of the update (`window.updates`); `phone.ts` is what the window shows of Phone access; `notification.ts` is what a notification has, and `names.ts` what a repository is called; `links.ts` says which links open in the browser.
- `src/main`: the main process. `plans/` reads plans from Git: `git.ts` runs git, `format.ts` reads the files, `document.ts` plan.md, `state.ts` derives the state, `discussion.ts` and `actions.ts` say what is answered and allowed, `reader.ts` puts it together and keeps it in memory, `writer.ts` writes, and `sync.ts` fetches, merges and pushes; `phase.ts` says what a plan waits for and `waiting.ts` what waits for you. `update.ts` can update an installed app with `electron-updater` and is off until there are releases; only a test names a feed. `service.ts` has the calls and the sync loop, `overview.ts` the work of all plans and the Inbox, `pulls.ts` their pull requests from `gh`, `setup.ts` starts BeforeCode in a repository, `finish.ts` marks plans done, `checks.ts` the plan checks on the page of a plan and the start of one, `work.ts` the look for a change of it, `crew.ts` the crewmates, `remote.ts` the address of the repository on GitHub, `turns.ts` the turns of Claude on Questions. `agent/` is what every agent of the app shares: `session.ts` one turn through the Agent SDK, `role.ts` the settings of its role ([ADR 0117](docs/adr/0117-the-settings-of-the-roles.md)) and the usage log, `tools.ts` how a tool is made. `planning/` has the Grill, writing `plan.md` and the answers in the Discussion. `runner/` works the plans that were started ([ADR 0109](docs/adr/0109-the-runner-in-the-app.md)): `next.ts` says which Task can go on, `runner.ts` starts a Crewmate for each goes on after a restart, passes words on and stops one ([ADR 0111](docs/adr/0111-words-stop-and-help.md)), and `room.ts` says how many fit on the computer ([ADR 0112](docs/adr/0112-room-and-limits.md)). `crewside.ts` is what the window and the First mate see of it ([ADR 0116](docs/adr/0116-the-switch-to-the-runner-of-the-app.md)). `crewmate/` has the sessions behind the gate: `worker.ts` what all of them share, `crewmate.ts` one Task, `question.ts` one question without a plan ([ADR 0113](docs/adr/0113-a-question-in-the-app.md)), `review.ts` the Change review and its fixes ([ADR 0114](docs/adr/0114-the-change-review-in-the-app.md)), `delivery.ts` the pull request and the plan check ([ADR 0115](docs/adr/0115-the-pull-request-in-the-app.md)). `tasks/` takes, checks, hands off and merges a Task. `kept.ts` writes the small files that the clone keeps of all this. `gate/` judges the shell commands of a session: `line.ts` reads a command line, `rules.ts` and `paths.ts` have the rules, `gate.ts` decides and logs. `firstmate/` is the First mate: `queue.ts` its queue, `turn.ts` a turn and what is kept of it, `tools.ts` its tools, `words.ts` the rule of your words, `news.ts` what is new and what wakes it, `decisions.ts` the cards, and `prompt.ts` what it is told. `ipc.ts` checks who calls and with what. `devices/` answers paired devices: `phone.ts` turns Phone access on and off, `tailscale.ts` runs Tailscale, `server.ts` answers over HTTP, `devices.ts` has the pairing, `allowed.ts` what they may call, `notify.ts` says which device is told what, and `push.ts` encrypts it for the push service. `things.ts` has the things that wait for the developer. `tray.ts` has the icon in the tray. `window.ts` and `assets.ts` hold the rules of the window.
- `src/preload`: gives the window the typed calls and events, and nothing else.
- `src/renderer/src`: the window. `lib/app.ts` has the list of repositories and which one is on the screen, `lib/project.ts` the state of one repository and what changes it, `lib/web.ts` the bridge of the page in a browser of a paired device and its connection, `sw.ts` its service worker, `lib/screen.ts` what the page knows of a narrow or touched screen and its keyboard, `lib/back.ts` the back of the system, `lib/follow.ts` what a client reads that did not hear all events ([ADR 0131](docs/adr/0131-a-client-that-did-not-hear-all.md)), `lib/plans.ts` the groups and the search of the list, `lib/conversation.ts` the conversation, `lib/crew.ts` what the panel of the crewmates says, `lib/crewline.ts` where each Task and each piece of the line goes, `lib/steps.ts` the plain words of a tool call (these three without React), `views/` the React views, `components/ui` the components of shadcn/ui (add one with `npx shadcn add`, then import `cn` from `@/lib/utils`).

## Rules of the window

It shows text that other people wrote, so it is not trusted: `contextIsolation` and `sandbox` are on, `nodeIntegration` is off, and it loads only its own files, through the scheme `bfc-app:` under a content security policy without inline code. It never navigates and opens no window. Links open in the system browser, and only `http`, `https` and `mailto`. A view must not need an inline script, an inline `<style>` or a request; `npm run dev` runs without the policy, so check with the built app.

An error of a call is a value (`{ok: false, error}`), because Electron puts its own words before the text of one that is thrown in a handler.

## Phone access

Use BeforeCode in the browser of your phone, with the app on your computer ([ADR 0133](docs/adr/0133-phone-access-in-the-window.md)):

1. Install [Tailscale](https://tailscale.com/download) on the computer and on the phone, and sign in to the same tailnet.
2. Open the menu under the repository's name, **Phone access…**, and press **Turn on**. The app runs `tailscale serve` itself. What is still missing stands there with the way to it, such as HTTPS in the settings of Tailscale.
3. Point the camera of the phone at the QR code, open the link and press **Pair**. The code works once, for 5 minutes.

The page can be an app on the home screen, with the icon of BeforeCode and the name of the computer ([ADR 0136](docs/adr/0136-the-page-as-an-app-on-the-phone.md)). Each computer is an app of its own.

- **Android**, in Chrome: open the link, then **⋮** and **Add to Home screen** or **Install**. It shares the pairing of Chrome. Chrome has Google make the app, and sends it the address and the name of the computer for that.
- **iPhone**, in Safari: open the link, but do not press **Pair**. Press **Share** and **Add to Home Screen**, with **Open as Web App** on. Open the app there and type the code. It does not share the pairing of Safari.

**Notifications** ([ADR 0137](docs/adr/0137-notifications-on-the-phone.md)): on the phone, press the name of the repository at the top, and **Turn on notifications**. The phone then says when something new is under "Waits for you" in any repository of the list, and when the First mate replied to a message from this phone. None comes while you have that repository in front, on any device. On an iPhone only the app on the home screen has them (iOS 16.4 or later). The text goes through the push service of Google, Apple or Mozilla, encrypted for your phone: the kind of thing, the name of the repository and the Short ID, and no title or text of a plan.

On Linux, Tailscale lets only root change what it serves. Allow your user once, with the command that the app shows: `sudo tailscale set --operator=$USER`.

The app never takes a port that has something else, or one that is on the public internet (Funnel). **Revoke** takes the rights of a device at once. **Turn off** ends all connections at once and takes the address away. The computer has to be on and the app has to run; its window may be closed.

## Rules of paired devices

A phone or another computer of the developer can make the calls of the window over HTTP ([ADR 0130](docs/adr/0130-paired-devices-over-http.md)). It gets the page of the window in its browser ([ADR 0132](docs/adr/0132-the-page-in-the-browser-of-a-device.md)). It is off until the developer turns on Phone access. A paired device has the rights of the developer, the Gates and the words to the First mate included, so there are two locks:

- **The tailnet.** The server listens on `127.0.0.1` only, whatever the settings say, and `tailscale serve` puts it on the tailnet. A request without the login that Tailscale adds is refused before anything else; one from the public internet (Funnel) has none.
- **The pairing.** A code works once, for 5 minutes, and ends after 5 wrong tries. The device then has a secret in a cookie, for the login that paired it. The app keeps a hash of it. A revoked device is refused at once and its stream of events ends.

Another page is refused: `Host` and `Origin` have to be the address in the settings. Only the page itself, which has no data, is there for a device that is not paired and for a link from elsewhere. Its content security policy is that of the window, and allows requests to its own server and the manifest too. What the page needs to be installed is there without pairing as well, and tells only the name of the computer, which is in the address. A phone keeps the files of the page and nothing that the app answers. A device makes only the calls that `src/main/devices/allowed.ts` names, and only for the repositories of the list; a new call fails a test there until somebody decides. The arguments are checked by the code that checks those of the window. The server writes no log.

`POST /pair` takes `{code, name}`; `POST /call/<name>` takes the arguments as a list, and the answer is a value as in the window; `GET /events` is the stream of events (Server-Sent Events). `GET /` and `/assets/` have the page, and `/manifest.webmanifest`, `/icons/` and `/sw.js` what a phone installs. A page sends which one it is, as the header `BeforeCode-Page`, or as `?page=` to `/events`. One that is not that of the app gets the status 412, and nothing runs. `POST /push/on` takes the subscription of the browser for notifications, `/push/off` ends it, and `/push/state` says how it is; each is about the device that asks. The app sends requests only to the push services that `src/main/devices/push.ts` names.

## Files

In the user config directory (`%AppData%`, `~/Library/Application Support`, `$XDG_CONFIG_HOME` or `~/.config`):

- `BeforeCode/settings.json`: the repository on the screen, those of the list, the clones where the app works on plans, and with `devices` the port and the address for paired devices.
- `BeforeCode/devices.json`: the paired devices, each with its name, its Tailscale login, when it was paired and last seen, and a hash of its secret, and with notifications the address and the keys of its browser. Without the file they pair again.
- `BeforeCode/notifications.json`: the key that signs the notifications, and what was told of each repository. Without the file each device has to turn them on again.
- `BeforeCode/limit.json`: while the limit of the Claude subscription is used up, since when and until when.
- `BeforeCode/chromium/`: what Chromium keeps for itself.

## Closing

Closing the window does not end the app: it stays in the tray, and what runs goes on ([ADR 0110](docs/adr/0110-the-app-stays-in-the-tray.md)). A click on the icon, or starting the app again, shows the window as it was. Without a repository closing ends it.

**Quit**, in the menu of the icon or under the repository's name, ends the app. It stops the running turns of Claude and of the First mate, in all repositories, and drops the messages that wait. The crewmates stop with all they have, and go on when the app starts again ([ADR 0109](docs/adr/0109-the-runner-in-the-app.md)); a plan check that you started by hand does not. The window disappears at once, and the process ends when the writes and the sync that still run have ended.

## Checklist for a manual run

For Windows and Linux, on a clone with a remote, a draft of yours and a plan of someone else in review. Write the result as a comment on the pull request.

Start and repositories

- [ ] Without a repository the window says what to do and offers that one action.
- [ ] **Open repository…** opens the folder dialog of the system. Cancel changes nothing; a folder without git says so.
- [ ] A new repository offers to start, and **I work alone** opens the conversation. A second clone of it has the plans when it opens.
- [ ] Quit the app and start it again: it opens the last repository. **Add repository…** in the menu under its name adds a second one: both are in the list with their plans, and after a restart too. Type a message and an edit in one, change to the other and back: both are still there, and so is the place in the conversation. Rename the folder of one and start the app again: its place in the list says that it is gone, and the other one works. **Remove from the list** leaves the folder on the disk.
- [ ] On Windows no console window flashes, not at the start and not while the app syncs for a minute.

Phone access, with a phone in the same tailnet

- [ ] **Phone access…** in the menu says what is missing, such as Tailscale that is stopped, and goes on by itself when it is there.
- [ ] **Turn on** shows a QR code. `tailscale serve status` has one port more, without Funnel, and all else as before.
- [ ] The camera of the phone opens the page, and **Pair** shows the repositories. On the computer the code goes and the phone is in the list.
- [ ] Send a message to the First mate from the phone. Its steps show on the phone as soon as in the window.
- [ ] Lock the phone for a minute, and turn its network off and on: the page says that there is no connection, and is then up to date.
- [ ] On the phone the name of the repository is always at the top, and nothing scrolls sideways. The button beside it opens the list. Back closes the list, and goes from a plan to the conversation.
- [ ] Touch the text box: it stands right above the keyboard, the page does not zoom, and the name at the top stays. Enter breaks the line. Touch the page beside it: the keyboard closes, and the text box goes down with it, without a wait. The same in landscape.
- [ ] Open a plan on the phone. **Document**, **Outline**, **Discussion** and **Approve** or **Submit** are one tap away each, and the document is at the same place when you come back to it. A wide table and code scroll in their own box ([ADR 0135](docs/adr/0135-the-parts-of-a-plan-on-a-narrow-screen.md)).
- [ ] Press **⋯** at a criterion and comment on it, reply to a Message, and ask Claude. With the keyboard open you see the text and its button, and one tap on the button sends; then the keyboard closes and the page is whole again. The same with the edit of a draft and **Save**.
- [ ] Open the session of a crewmate on the phone: it fills the screen and stays at its end, also when the keyboard comes and goes. Say something, press **Stop**, and go back: the plan or the conversation is as before.
- [ ] The notch and the bar at the bottom cover nothing, also with the list open.
- [ ] Add the page to the home screen of an iPhone and of an Android phone, as said under "Phone access". It opens without the bars of the browser, with the icon of BeforeCode and the name of the computer. On the iPhone, type the code in the app.
- [ ] Turn Tailscale off on the phone, and open the app from the home screen: it opens, says that there is no connection, and shows nothing of a plan. Turn Tailscale on: it goes on.
- [ ] Update BeforeCode on the computer, and open the app on the phone: it has the new page.
- [ ] Press the name of the repository on the phone, and **Turn on notifications**: the phone asks only now. In Safari on an iPhone the menu says that only the app has them.
- [ ] Lock the phone and have something new wait for you, such as a Question, with the window of BeforeCode not in front: within a minute one notification comes, with the kind, the repository and the Short ID. Its tap opens the conversation or the plan, once with the app open in the background and once after you closed it.
- [ ] Send a message to the First mate from the phone and lock it: the reply is told. With the page in front nothing comes.
- [ ] Quit the app and start it again: the phone is still paired, and nothing is told twice. After **Revoke** nothing comes any more.
- [ ] **Revoke** shows the page to pair on the phone at once. **Turn off** takes the port out of `tailscale serve status`, and nothing else.

The list and the conversation

- [ ] Each plan is in one group, and what the TUI's Inbox has under "Ready for you" is a card or a plan under "Waits for you".
- [ ] The search finds a plan done long ago by a part of its title and by its Short ID, with the keyboard alone.
- [ ] A message to the First mate shows at once, then "First mate is working…", then the reply, with what it did in a fold. Shift+Enter breaks the line. From a plan's page it leads to the conversation.
- [ ] A second message sent during a turn waits and goes next. **Stop** ends the running turn only.
- [ ] A Question with options is answered with one click, a Grill Question can be skipped, and the next Grill round starts by itself.
- [ ] The card of a pull request to merge opens it in the browser.

Crewmates, with an approved plan whose Tasks can run beside each other

- [ ] Press **Start work** on a plan: within 10 seconds the panel shows each crewmate on its Task with its last step, and its line grows from the First mate. When one ends, a mark goes back along the line, and the Tasks that waited for it start.
- [ ] A click and Enter open a session, which grows by itself. Scroll up: it stays there. A tool call opens to its whole input. Escape closes it and the focus is back on the Task.
- [ ] The session of a completed Task says when it ended and what it reported. After `T-<n>.log` is renamed, it says that the log is gone.
- [ ] Ask the First mate something that needs a command: a crewmate for the question shows under the plans, and when it answers, the First mate tells you the answer and how sure it is. Close it: its line goes, and it does not come back.
- [ ] Set `crewmate.max_cost` to a small amount: a crewmate stops with the color and what it cost, and one press on the button lets it go on.
- [ ] With more independent Tasks than the computer has room for, some show "Queued for room" and start by themselves when one ends.
- [ ] Say something to a crewmate while it runs a command: the words show at once, are read when the command ends, and the crewmate follows them.
- [ ] Stop one while it runs a command: the command ends within 10 seconds, the panel says who stopped it, and its next words start it again where it was.
- [ ] Quit while crewmates work and start the app again: they go on where they were.

Plan

- [ ] A plan opens with a click and with Enter, and "First mate" or the arrow leads back to the conversation.
- [ ] The Plan phase and the Tasks follow a claim made in a terminal within 10 seconds, and a click on the Short ID puts it on the clipboard.
- [ ] The outline follows the scrolling and scrolls on a click. Plan document and Intent switch.
- [ ] A link in the plan opens in the system browser.
- [ ] "Comment on this" on a heading or criterion, a reply and an "Ask" to a colleague show in the TUI, and in the colleague's clone after a sync.
- [ ] Select text in the document, press **Ask Claude** and ask: the lines stream, Stop stops, and the reply shows in the Thread.
- [ ] Edit the Plan document and the Intent of your draft with the keyboard alone. Remove a section: Save names it and keeps the text. Leave the edit open for a minute and open another plan meanwhile: the text is still there. After Save the colleague's clone has it with the next sync. The other plan offers no edit.
- [ ] Open a pull request for an approved plan by hand, with a line `Plan: <Short ID>` in its text, from a clone other than this one. The page of the plan offers to check it. Press the button: the page says that the check is under way and has no second button, and `git status` and `git branch -v` in this clone stay as they were. The result shows on the page and, after a sync, in the other clone; nothing is on GitHub.
- [ ] Push another commit to it and open the plan again: the check is stale and can be started again. Quit while it runs: after the next start nothing runs, and the button is back.
- [ ] Submit your draft and approve the other plan with a note. A refusal shows its reason in the box.

Closing and looks

- [ ] Close the window during a turn: the icon stays in the tray, and its menu has Open and Quit. Open the window with it: the reply is there, and so is what you had typed.
- [ ] Send the First mate a message, then another one, and quit during the turn. After the next start the conversation has no turn for a message that waited.
- [ ] Turn the network off: "Not synced" shows beside the name, the menu has the reason, and reading, answering and commenting still work. Turned on again, the next sync sends the comment.
- [ ] Light and dark follow the system, and nothing is cut off at 100 % and 150 % scaling and in a window 900 pixels wide.
- [ ] Every action works with the keyboard alone, with a visible focus. With reduced motion set in the system nothing moves.
