// What the window shows of Phone access (ADR 0133).

/** Device is what the developer sees of a paired device. */
export interface Device {
  id: string;
  name: string;
  /** The Tailscale login that paired it. Another one cannot use its secret. */
  login: string;
  /** When it was paired and last seen, in ms. */
  pairedAt: number;
  seenAt: number;
}

/**
 * Missing is the first thing that keeps devices out, "" for nothing:
 * "install" and "signin" are about Tailscale on this computer, "https" about
 * the tailnet, "permission" says that this user may not change what Tailscale
 * serves, "funnel" that the address is on the public internet, "taken" that
 * something else has it, "serve" that Tailscale does not serve it, and
 * "server" that the app has no port to answer on.
 */
export type Missing = "" | "install" | "signin" | "https" | "permission" | "funnel" | "taken" | "serve" | "server";

/** A code that pairs one device. */
export interface PairingCode {
  code: string;
  /** When it ends, in ms. */
  until: number;
  /** The address of the page with the code, for the QR code. */
  link: string;
}

export interface PhoneState {
  on: boolean;
  missing: Missing;
  /** What Tailscale said about it, "" for nothing. */
  reason: string;
  /** Where the developer can put it right, or "". */
  link: string;
  /** What has to run once in a terminal, or "". */
  command: string;
  /** The address of the page while it is on, else "". */
  origin: string;
  /** The port of the address: the one in use, or one that is free. */
  port: number;
  devices: Device[];
  /** The code that waits for a device. */
  code: PairingCode | null;
}
