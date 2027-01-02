import { callChannel, callNames, calls, type Answer, type ArgKind, type CallName, type Calls } from "@shared/api";
import { updateCallNames, updateChannel, type UpdateCalls } from "@shared/update";

const is: Record<ArgKind, (value: unknown) => boolean> = {
  string: (v) => typeof v === "string",
  strings: (v) => Array.isArray(v) && v.every((x) => typeof x === "string"),
  boolean: (v) => typeof v === "boolean",
  number: (v) => Number.isSafeInteger(v),
  dollars: (v) => Number.isFinite(v) && (v as number) > 0,
};

/** handleUpdates answers the calls of window.updates, which take no argument. */
export function handleUpdates<Event>(
  handle: (channel: string, listener: (event: Event, ...args: unknown[]) => Promise<unknown>) => void,
  updates: UpdateCalls,
  trusted: (event: Event) => boolean,
): void {
  for (const name of updateCallNames) {
    handle(updateChannel(name), async (event, ...args) => {
      if (!trusted(event) || args.length) throw new Error("this page may not call the app");
      return updates[name]();
    });
  }
}

/**
 * answer runs a call of service with arguments from outside, after it checked
 * them. An error is a value.
 */
export async function answer(service: Partial<Calls>, name: CallName, args: unknown[]): Promise<Answer<unknown>> {
  try {
    const kinds = calls[name];
    if (args.length !== kinds.length || !kinds.every((kind, i) => is[kind](args[i]))) throw new Error(`${name} takes (${kinds.join(", ")})`);
    const call = service[name] as (...args: unknown[]) => Promise<unknown>;
    return { ok: true, value: await call.apply(service, args) };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

/**
 * handleCalls answers the calls of the window with those of service. trusted
 * says whether a sender is the app's own page. An error is a value, because
 * Electron puts its own words before the text of one that is thrown.
 */
export function handleCalls<Event>(
  handle: (channel: string, listener: (event: Event, ...args: unknown[]) => Promise<Answer<unknown>>) => void,
  service: Calls,
  trusted: (event: Event) => boolean,
): void {
  for (const name of callNames) {
    handle(callChannel(name), async (event, ...args) => (trusted(event) ? answer(service, name, args) : { ok: false, error: "this page may not call the app" }));
  }
}
