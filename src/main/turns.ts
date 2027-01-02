import type { Message, SoFar, TurnEvent } from "@shared/types";
import type { Emit } from "./emit";

/** Where to get Claude Code when it is missing. */
export const claudeInstallURL = "https://docs.anthropic.com/en/docs/claude-code/overview";

const turnRunning = "another Question on this plan is being answered by Claude; wait for it or stop it";

interface Turn {
  plan: string;
  question: string;
  stop: AbortController;
  done: Promise<void>;
}

/** Answer answers a Question to ai and returns the reply; line hears of the text of the agent as it comes. */
export type Answer = (dir: string, question: string, signal: AbortSignal, line: (text: string) => void) => Promise<Message>;

/** keyOf names a plan: two repositories may have the same Short ID. */
const keyOf = (clone: string, plan: string) => `${clone}\n${plan}`;

/** Turns runs the turns of Claude on Questions, at most one per plan. A clone is named by what its worktrees share. */
export class Turns {
  private readonly running = new Map<string, Turn>();
  private closed = false;
  /** Numbers the events of all plans. */
  private seq = 0;
  /** The events of the turn that runs on each plan, or of the last one when it failed. */
  private readonly told = new Map<string, TurnEvent[]>();

  /** answered is called after a reply was written, to share it. */
  constructor(
    private readonly emit: Emit,
    private readonly answered: (dir: string) => Promise<unknown>,
    private readonly answer: Answer,
  ) {}

  /** answering is the Question Claude is answering on the plan, or "". */
  answering(clone: string, plan: string): string {
    return this.running.get(keyOf(clone, plan))?.question ?? "";
  }

  /** soFar is for a client that did not hear the events of the plan in dir. */
  soFar(dir: string, clone: string, plan: string): SoFar<TurnEvent> {
    return { seq: this.seq, events: (this.told.get(keyOf(clone, plan)) ?? []).filter((event) => event.repository === dir) };
  }

  /** plans are the plans that a turn runs on. */
  plans(): string[] {
    return [...this.running.values()].map(({ plan }) => plan);
  }

  /** reopen starts turns again, after a close for a restart that did not come. */
  reopen(): void {
    this.closed = false;
  }

  /** checkFree throws while a turn runs on the plan, and when the app closes. */
  checkFree(clone: string, plan: string): void {
    if (this.running.has(keyOf(clone, plan))) throw new Error(turnRunning);
    if (this.closed) throw new Error("the app is closing; Claude answers no more Questions");
  }

  /**
   * start answers an open Question to ai of the plan in the background: it reports the agent's lines, then the reply or the error.
   */
  start(dir: string, plan: string, question: string, clone: string): void {
    this.checkFree(clone, plan);
    const key = keyOf(clone, plan);
    const stop = new AbortController();
    const send = (event: Partial<TurnEvent> & Pick<TurnEvent, "kind">) => {
      const told: TurnEvent = { seq: ++this.seq, repository: dir, plan, question, text: "", error: "", missingClaude: false, installURL: "", reply: null, ...event };
      if (told.kind === "started") this.told.set(key, [told]);
      else if (told.kind === "answered" || told.kind === "stopped") this.told.delete(key);
      else this.told.get(key)?.push(told);
      this.emit("turn", told);
    };
    const turn: Turn = { plan, question, stop, done: Promise.resolve() };
    this.running.set(key, turn);
    send({ kind: "started" });
    turn.done = this.run(dir, key, question, stop.signal, send);
  }

  private async run(dir: string, key: string, question: string, signal: AbortSignal, send: (event: Partial<TurnEvent> & Pick<TurnEvent, "kind">) => void): Promise<void> {
    let reply: Message | undefined;
    let failure: unknown;
    const line = (text: string) => send({ kind: "text", text });
    try {
      reply = await this.answer(dir, question, signal, line);
    } catch (e) {
      failure = e;
    }
    this.running.delete(key);
    if (signal.aborted) return send({ kind: "stopped" });
    if (!reply) {
      const error = failure instanceof Error ? failure.message : String(failure);
      const missingClaude = error.includes("not installed");
      return send({ kind: "failed", error, missingClaude, installURL: missingClaude ? claudeInstallURL : "" });
    }
    send({ kind: "answered", reply });
    await this.answered(dir);
  }

  /** stop stops the turn on the plan, if one runs, and waits for its end. */
  stop(clone: string, plan: string): Promise<void> {
    return this.end(this.running.get(keyOf(clone, plan)));
  }

  private async end(turn?: Turn): Promise<void> {
    turn?.stop.abort();
    await turn?.done;
  }

  /** close stops every running turn and starts no more, for closing the window. */
  async close(): Promise<void> {
    this.closed = true;
    await Promise.all([...this.running.values()].map((turn) => this.end(turn)));
  }
}
