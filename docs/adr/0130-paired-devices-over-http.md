# ADR 0130: Paired devices make the calls of the window over HTTP

Date: 2027-01-02. Status: accepted, with #67 (part of #64).

## Context

The developer wants to work with BeforeCode from a phone, connected to the app on their computer through Tailscale. The calls and events of `src/shared/api.ts` reached only the window.

## Decision

1. **A paired device has the rights of the developer**, Gates and Words included (decided by the maintainer, 2027-01-02). With less it could only read, and what waits for the developer is most of what a phone is for. So who holds an unlocked paired phone can have agents run on the computer.
2. **There are two locks: the tailnet and the pairing.** The tailnet alone would let in every person and every computer in it, also one that somebody shared. The pairing alone would stand on the public internet when the port is served wrongly. A device needs the login that Tailscale adds to a request and its own secret, and the secret holds only for the login that paired it.
3. **The server listens on `127.0.0.1` only**, and no setting changes that. `tailscale serve` adds HTTPS and the login, and takes away a login that a client sent. A request through Funnel has no login, and is refused.
4. **`POST` for a call and Server-Sent Events for the events**, with `node:http`. It needs no package, and a browser opens the stream again by itself.
5. **What a device may call is a list of names.** What belongs to the computer is not in it: the list of repositories, quitting, updates, pairing and the devices. A test fails for a new call until somebody decides. A folder in a call has to be in the list of repositories, and events of another folder are not sent.
6. **A device with an open stream is a client (ADR 0128)**, one for all its streams. It goes away with the last one. So two tabs of one device share what they show.
7. **A stream that is not read ends** at 4 MB. The device opens it again and reads what there is now, in place of all that it missed.

## Considered options

- **A WebSocket.** It does the same with one package more, and has to open again by itself.
- **Listening on the address of the tailnet.** The app would need certificates, and would have to ask Tailscale who calls.
- **Only the login of Tailscale, without pairing.** One step less, but every device and program with that login could run agents, and a single one could not be revoked.

## Consequences

- A program on the computer itself can send the login that it likes to `127.0.0.1`. It still needs the secret of a device. One that runs as the developer can read their files anyway.
- A cookie does not belong to a port: another service on the same host name gets it from the browser too. The check of `Origin` keeps its pages from calling the app, but who runs that service could read the secret, and would still need the login of the same person.
- A computer with a tag in Tailscale has no login, and cannot be a paired device.
- Losing `devices.json` pairs all devices again, which is safe.
- **Resume** after the limit of the Claude subscription goes on in every clone, as in the window, because the limit is that of the person. It is the one call that reaches beyond the repository it names.
