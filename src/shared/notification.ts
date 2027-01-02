// What the app and the page of a device say to each other about notifications (ADR 0137).

/** Subscription is where a push service takes the notifications of a device, and the keys that only its browser can read them with. */
export interface Subscription {
  endpoint: string;
  p256dh: string;
  auth: string;
}

/** PushState is how it is for one device: key is that of the app, which a browser needs to subscribe. */
export interface PushState {
  key: string;
  on: boolean;
}

/** Notice is what the service worker shows. open is the part of the address behind the # that a tap leads to. */
export interface Notice {
  title: string;
  body: string;
  open: string;
  /** One with the same tag takes the place of the one before. */
  tag: string;
}

/** Target is what a notification is about: a repository by its name in the list, and with plan its plan, else its conversation. */
export interface Target {
  repository: string;
  plan: string;
}

export const linkOf = ({ repository, plan }: Target): string => `#${new URLSearchParams({ repository, ...(plan && { plan }) })}`;

/** targetOf reads the part of an address behind the #, null when it names no repository. */
export function targetOf(hash: string): Target | null {
  const said = new URLSearchParams(hash.replace(/^#/, ""));
  const repository = said.get("repository");
  return repository ? { repository, plan: said.get("plan") ?? "" } : null;
}
