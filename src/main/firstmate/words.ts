// The developer's own words, which a Gate of the First mate needs (ADR 0049 of
// admSla99/BeforeCode). Code checks facts only: that they wrote the words, and
// that the plan has not changed since. What the words mean is the agent's to judge.
import type { PlanReader } from "../plans/reader";

/** The Events that a Gate writes. */
const gates = new Set(["submitted", "approved", "changes-requested", "withdrawn", "closed", "done"]);

/** How many messages of a clone count, the newest. */
const kept = 20;

/** Seen is what the developer could see of a plan when they wrote. */
interface Seen {
  planBlob: string;
  gates: string[];
}

interface Said {
  text: string;
  plans: Promise<Map<string, Seen> | null>;
}

const marks = /^[\s.!?…。！？"'“”„‚‘’«»`*>]+|[\s.!?…。！？"'“”„‚‘’«»`*>]+$/gu;

/**
 * sentences splits text at line breaks and at the ends of its sentences. A mark
 * ends one only before a blank, so that v0.9 stays whole. White space, and marks
 * and quotation marks around a sentence, do not count.
 */
export const sentences = (text: string): string[] =>
  text
    .split(/\n|[。！？]|[.!?…](?=["'”’“‘»)`*]*(?:\s|$))/u)
    .map((one) => one.replace(/\s+/gu, " ").replace(marks, ""))
    .filter(Boolean);

/** quotes says whether words are one or more whole sentences of message, one after the other. */
export function quotes(message: string, words: string): boolean {
  const [all, want] = [sentences(message), sentences(words)];
  return want.length > 0 && all.some((_, i) => want.every((sentence, j) => all[i + j] === sentence));
}

async function see(reader: PlanReader, dir: string): Promise<Map<string, Seen>> {
  const { plans } = await reader.read(dir);
  return new Map([...plans.values()].map(({ id, planBlob, events }) => [id, { planBlob, gates: events.filter((e) => gates.has(e.type)).map((e) => e.id) }]));
}

/** Words keeps the last messages of the developer, by clone, while the app runs. */
export class Words {
  private readonly said = new Map<string, Said[]>();

  constructor(private readonly reader: PlanReader) {}

  /** say records a message at the moment it is sent. */
  say(dir: string, text: string): void {
    const plans = see(this.reader, dir).catch(() => null);
    this.said.set(dir, [...(this.said.get(dir) ?? []), { text, plans }].slice(-kept));
  }

  /**
   * check fails unless the developer wrote the words, and the plan with this
   * ULID is what it was then.
   */
  async check(dir: string, words: string, plan: string): Promise<void> {
    const found = (this.said.get(dir) ?? []).findLast((one) => quotes(one.text, words));
    if (!found) throw new Error(`the developer did not write ${JSON.stringify(words)}: quote one or more whole sentences of one of their messages, word for word. When they did not ask for it, ask them`);
    const [then, now] = [(await found.plans)?.get(plan), (await see(this.reader, dir)).get(plan)];
    const again = "tell the developer what is there now and ask again";
    if (!then) throw new Error(`the plan was not there when the developer wrote that; ${again}`);
    if (then.planBlob !== now?.planBlob) throw new Error(`plan.md changed after the developer wrote that; ${again}`);
    if (now.gates.some((id) => !then.gates.includes(id))) throw new Error(`a Gate was taken on the plan after the developer wrote that; ${again}`);
  }
}
