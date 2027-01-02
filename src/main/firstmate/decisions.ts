// The final Gates that the developer asked the First mate for. Each waits on a
// card for their press, and nothing is written before it. They last while the
// app runs: after a restart the developer asks again.
import type { Decision } from "@shared/types";
import type { Emit } from "../emit";

export class Decisions {
  private readonly waiting = new Map<string, Decision[]>();
  /** The IDs go on from the time of the start: a client that was away while the app started again must not press the button of another card. */
  private last = Date.now();

  constructor(private readonly emit: Emit) {}

  of(dir: string): Decision[] {
    return this.waiting.get(dir) ?? [];
  }

  /** add shows a card, in place of one for the same plan. */
  add(dir: string, decision: Omit<Decision, "id">): void {
    this.set(dir, [...this.of(dir).filter((other) => other.plan !== decision.plan), { ...decision, id: ++this.last }]);
  }

  remove(dir: string, id: number): void {
    this.set(dir, this.of(dir).filter((other) => other.id !== id));
  }

  private set(dir: string, decisions: Decision[]): void {
    this.waiting.set(dir, decisions);
    this.emit("decisions", { repository: dir, decisions });
  }
}
