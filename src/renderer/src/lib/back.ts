import { useCallback, useEffect, useRef } from "react";

const depthOf = (state: unknown): number => (state as { depth?: number } | null)?.depth ?? 0;

/**
 * useBack lets the back of the system close what lies over the conversation
 * (ADR 0134). depth is how many things do, and each has one entry in the
 * history. onBack closes them until only so many are left. What is closed in
 * the page takes its entry away, so that no press of back does nothing.
 */
export function useBack(on: boolean, depth: number, onBack: (left: number) => void): void {
  const now = useRef({ depth, onBack });
  now.current = { depth, onBack };
  /** The entry of the history that is shown, and whether the page itself is on its way to it. */
  const at = useRef(0);
  const going = useRef(false);
  const before = useRef(0);

  /** match goes to the entry of depth. It makes new ones only when something opened: what back closes may take a moment. */
  const match = useCallback((opened: boolean) => {
    if (going.current) return; // it is called again there
    const { depth } = now.current;
    if (depth < at.current) {
      going.current = true;
      history.go(depth - at.current);
    }
    while (opened && at.current < depth) history.pushState({ depth: ++at.current }, "");
  }, []);

  useEffect(() => {
    if (!on) return;
    at.current = depthOf(history.state); // after a reload the entries are still there
    going.current = false;
    const moved = (e: PopStateEvent) => {
      const own = going.current;
      going.current = false;
      at.current = depthOf(e.state);
      if (!own && at.current < now.current.depth) now.current.onBack(at.current);
      else match(own);
    };
    window.addEventListener("popstate", moved);
    return () => window.removeEventListener("popstate", moved);
  }, [on, match]);
  useEffect(() => {
    const opened = depth > before.current;
    before.current = depth;
    if (on) match(opened);
  }, [on, depth, match]);
}
