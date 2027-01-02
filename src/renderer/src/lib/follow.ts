// What the window folds from events, for a client that did not hear all of them:
// it joined later, or lost its connection for a while (ADR 0131).
import type { SoFar } from "@shared/types";

/**
 * Follow puts what was so far and the events that go on together. The answer
 * of a call and an event may arrive in any order, so their numbers say what
 * is in the answer already.
 */
export class Follow<Event extends { seq: number }> {
  /** The events up to this number were in the last answer. */
  private from = -Infinity;
  /** The events since the last read began, while it runs. */
  private heard: Event[] | null = null;
  private reads = 0;

  /** hear says whether an event is new. */
  hear(event: Event): boolean {
    if (event.seq <= this.from) return false;
    this.heard?.push(event);
    return true;
  }

  /** read is all events to fold in place of what is shown, or null when that failed or another read began since. */
  async read(ask: () => Promise<SoFar<Event>>): Promise<Event[] | null> {
    const mine = ++this.reads;
    // The app may have started again, and counts from the start then.
    this.from = -Infinity;
    const heard: Event[] = [];
    this.heard = heard;
    const soFar = await ask().catch(() => null);
    if (mine !== this.reads) return null;
    this.heard = null;
    if (!soFar) return null;
    this.from = soFar.seq;
    return [...soFar.events, ...heard.filter(({ seq }) => !(seq <= soFar.seq))];
  }
}
