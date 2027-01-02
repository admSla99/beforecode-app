// What the page has to know of the screen beside what style.css does with it:
// how wide it is, whether it is touched, and what the keyboard leaves of it.
import { useSyncExternalStore } from "react";

/**
 * narrow is a screen that shows one thing at a time, the variant "phone" of
 * style.css. The window is at least 900 px wide, of which its frame takes some.
 */
export const narrow = "(width < 880px)";
/** touch is a screen that is used with a finger, and so has a keyboard on it. */
export const touch = "(pointer: coarse)";

/** useMedia says whether the screen is so now. */
export function useMedia(query: string): boolean {
  return useSyncExternalStore(
    (changed) => {
      const media = window.matchMedia?.(query);
      media?.addEventListener("change", changed);
      return () => media?.removeEventListener("change", changed);
    },
    () => !!window.matchMedia?.(query).matches,
  );
}

/**
 * followKeyboard keeps the page in the part of the screen that the keyboard
 * leaves free. Chrome makes the page lower by itself (index.html says so);
 * Safari puts the keyboard over the page and moves that up, so the page gets
 * its height and place from here. The result ends it.
 */
export function followKeyboard(): () => void {
  const view = window.visualViewport;
  const { style } = document.documentElement;
  if (!view) return () => {};
  const clear = () => ["--view-height", "--view-top", "--view-bottom"].forEach((name) => style.removeProperty(name));
  const fit = () => {
    // Zoomed in by hand, less is seen but nothing is covered.
    const height = Math.round(view.height * view.scale);
    if (document.documentElement.clientHeight - height < 80) return clear();
    style.setProperty("--view-height", `${height}px`);
    style.setProperty("--view-top", `${view.scale > 1.01 ? 0 : Math.max(0, Math.round(view.offsetTop))}px`);
    style.setProperty("--view-bottom", "0px"); // the home bar is under the keyboard
  };
  view.addEventListener("resize", fit);
  view.addEventListener("scroll", fit);
  fit();
  return () => {
    view.removeEventListener("resize", fit);
    view.removeEventListener("scroll", fit);
    clear();
  };
}
