import { createContext, useContext, useState } from "react";

/** errorText is the text of an error. */
export const errorText = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/** Offline is true while a browser has no connection to the app. The window always has one. */
export const Offline = createContext(false);

/**
 * useAction runs an action of a form or a button: busy while it runs, and
 * error with the text of its failure until the next one starts. Without a
 * connection it is busy too, so that what writes is disabled; running says
 * that the action itself runs.
 */
export function useAction() {
  const offline = useContext(Offline);
  const [running, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function run(action: () => Promise<void>): Promise<void> {
    setBusy(true);
    setError("");
    try {
      await action();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }
  return { busy: running || offline, running, error, run };
}
