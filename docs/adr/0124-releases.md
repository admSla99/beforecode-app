# ADR 0124: Releases of the app

Date: 2026-12-30. Status: accepted, with #55 (step 8 of #1). Ends the "Preview" of decision 5 of ADR 0100.

## Decision

1. **The app is BeforeCode**, with the app ID, the names of the packages and the directory of the app of admSla99/BeforeCode. That one is replaced, and two with one directory cannot run beside each other: they share the lock of one app for each user.
2. **The versions go on after 0.12.0**, the last release of admSla99/BeforeCode. The first one here is 0.13.0.
3. **A tag releases, and only what CI has tested**: the workflow refuses a commit without a passed run of CI on `main`, and runs no tests again.
4. **A release is a draft until it is complete.** The packages are read back from GitHub and compared with `latest*.yml`, which an installed app trusts.
5. **An installed app updates itself on a click.** It asks GitHub at its start and every 4 hours. The packages are not signed; the updater checks their SHA-512.

## Consequences

- The app of admSla99/BeforeCode takes its updates from its own repository, so it never offers this one.
- What "BeforeCode Preview" kept in its directory is not taken over: the repository is opened once more. The plans are in the clone.
- The app starts the `claude` that the person installed and signed in to. It offers no sign-in and keeps no credentials. The terms of Anthropic do not name this case; the maintainer decided to release it as the app before it.
