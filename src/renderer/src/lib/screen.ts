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

/** inBrowserOfApple is an iPhone or iPad that shows the page in its browser: an app on the home screen does not have its pairing, and only the app has notifications. */
export const inBrowserOfApple = () => (navigator as { standalone?: boolean }).standalone === false && navigator.maxTouchPoints > 1;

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
 * its height and place from here. Safari says more than a second late that the
 * keyboard is gone, so the page is whole again as soon as the field is left,
 * or goes with its form, of which Safari says nothing. A button of the form
 * leaves the field the focus, so that the page does not move under the finger;
 * the field is left when the form is sent. A form in a part that scrolls comes
 * above the keyboard whole, or at least its field. The result ends it.
 */
export function followKeyboard(): () => void {
  const view = window.visualViewport;
  const { style } = document.documentElement;
  if (!view) return () => {};
  const clear = () => ["--view-height", "--view-top", "--view-bottom"].forEach((name) => style.removeProperty(name));
  let field: Element | null = null; // that has the focus
  let leaving = false; // the keyboard goes, and the height of the view is still the old one
  const fit = () => {
    if (leaving) return;
    // Zoomed in by hand, less is seen but nothing is covered.
    const height = Math.round(view.height * view.scale);
    if (document.documentElement.clientHeight - height < 80) return clear();
    style.setProperty("--view-height", `${height}px`);
    style.setProperty("--view-top", `${view.scale > 1.01 ? 0 : Math.max(0, Math.round(view.offsetTop))}px`);
    style.setProperty("--view-bottom", "0px"); // the home bar is under the keyboard
  };
  const resized = () => {
    fit();
    if (leaving || !field || view.scale > 1.01 || !window.matchMedia?.(touch).matches) return;
    for (const part of [field.closest("form"), field]) part?.scrollIntoView?.({ block: "nearest" });
  };
  const isField = (target: EventTarget | null) => target instanceof Element && target.matches("input, textarea, select");
  const leave = () => {
    field = null;
    leaving = true;
    if (!style.getPropertyValue("--view-height")) return;
    clear();
    window.scrollTo(0, 0); // Safari moved the page up for the keyboard
  };
  const left = (e: FocusEvent) => {
    if (isField(e.target) && !isField(e.relatedTarget)) leave();
  };
  const entered = (e: FocusEvent) => {
    if (!isField(e.target)) return;
    field = e.target as Element;
    leaving = false;
    fit();
  };
  const gone = new MutationObserver(() => field && !field.isConnected && !isField(document.activeElement) && leave());
  /** writing is the field with the focus, when it is in form on a screen with a keyboard. */
  const writing = (form: Element | null | undefined) => {
    const at = document.activeElement;
    return form && isField(at) && form.contains(at) && window.matchMedia?.(touch).matches ? (at as HTMLElement) : null;
  };
  const pressed = (e: MouseEvent) => {
    if (e.target instanceof Element && writing(e.target.closest("button")?.closest("form"))) e.preventDefault();
  };
  const sent = (e: SubmitEvent) => writing(e.target as Element)?.blur();
  document.addEventListener("focusout", left);
  document.addEventListener("focusin", entered);
  document.addEventListener("mousedown", pressed);
  document.addEventListener("submit", sent);
  gone.observe(document.body, { childList: true, subtree: true });
  view.addEventListener("resize", resized);
  view.addEventListener("scroll", fit);
  fit();
  return () => {
    document.removeEventListener("focusout", left);
    document.removeEventListener("focusin", entered);
    document.removeEventListener("mousedown", pressed);
    document.removeEventListener("submit", sent);
    gone.disconnect();
    view.removeEventListener("resize", resized);
    view.removeEventListener("scroll", fit);
    clear();
  };
}
