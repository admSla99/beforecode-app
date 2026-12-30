# ADR 0117: The app reads the settings of the roles, and refuses a config with a mistake

Date: 2026-12-30. Status: accepted, with #39 (step 7 of #1). Follows ADR 0003 and 0051 of BeforeCode, with the changes below. Ends the second consequence of ADR 0101.

## Decision

1. **The layers are those of ADR 0051**: what a role begins with, the section `roles` of `.beforecode/config.yaml` on the default branch, then the personal file of the clone. They are read again for each session.
2. **A key that the app does not know is an error**, as in `bfc`. The app had read past it, so `check: {requird: true}` would have required no check.
3. **`sync.remote` may stay when `sync.enabled` is false.** `bfc` refuses that. It means nothing then, and somebody who turns the sync off for a while should not have to remove it.
4. **What a Crewmate may cost, and Auto resume, come from the personal file alone.** The team can set neither, and the app asks every few seconds.
5. **Auto resume is changed in its line**, so that the comments of the file stay. A file that is not written in lines is written anew. There is no other setting that the app writes.

## Consequences

- `commands` and `mcp` of a role are read and checked, and still do nothing in the app (ADR 0104).
- The app and `bfc` read the same files, so either may be used on a clone until `bfc` is gone.
