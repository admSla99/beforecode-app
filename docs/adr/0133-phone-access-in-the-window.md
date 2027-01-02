# ADR 0133: The app itself puts Phone access on the tailnet

Date: 2027-01-02. Status: accepted, with #69 (part of #64).

## Context

Paired devices reach the app through `tailscale serve` (ADR 0130). Somebody has to turn that on. The issue proposed that the app only shows the command, because a wrong one can replace another service or stand on a port that is on the public internet.

## Decision

1. **The app runs `tailscale serve` itself** when the developer turns Phone access on, and takes it away when they turn it off (decided by the maintainer, 2027-01-02). It runs nothing as root.
2. **It touches only what it put there.** That is a port with one path, `/`, that leads to the port of the app on `127.0.0.1` which its settings name. It reads the state right before each change. A port is refused when Tailscale has anything on it, or when a program of this computer answers there, which Tailscale would take it from.
3. **A port with Funnel is never used.** The app does not turn Funnel off, because something of the developer may need it. When Funnel comes on later for the port of the app, there is no code, and the sheet says why. The server refuses requests of Funnel anyway.
4. **Without being asked it offers 8444 and the next ones**, because 443 and 8443 often have something. On `127.0.0.1` it takes 28444 and the next ones: no system gives these to a program that asks for any port. So while the app does not run, hardly anything else answers at the address.
5. **Tailscale keeps the address while the app is closed**, and after a restart of the computer. At its start the app says it again when it is gone, or when its own port had to change, but only under the name that the devices know. With another name of the computer all devices have to be paired again, so the developer does that.
6. **Turned off, the connections end first**, before Tailscale is asked anything. If Tailscale then refuses to take the address away, nobody gets in, and the sheet says what is left.
7. **Devices cannot do any of this**, nor see the list of devices. Who gets in is decided at the computer.
8. **The sheet asks every 3 s while it is open.** Tailscale tells nobody when something changes, and an event of the app would go to the devices too.

## Considered options

- **Only showing the command.** The developer makes each mistake that the app can avoid, and turning it off needs a terminal too.
- **Asking for root with a dialog of the system.** On Linux only root may change what is served, until the developer allows their user once with `tailscale set --operator`. The app shows that command: a program that works with agents should not ask for root.

## Consequences

- Between reading the state and the change another program can take the port. Tailscale has no way to say "only when it is free".
- Once the settings of the app are lost, what it served stands there as something foreign, and the app takes the next port.
- The QR code is made by `qrcode-generator`, which has no dependencies. The link stays in the window.
