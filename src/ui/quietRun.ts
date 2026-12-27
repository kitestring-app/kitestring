/** How long a running block waits without pointer or keyboard before the screen steps back to the time alone. */
export const QUIET_AFTER_MS = 4000;
const WAKE_EVENTS = ["pointermove", "pointerdown", "keydown", "focusin", "wheel", "touchmove"] as const;
const LIFT_EVENTS = ["pointerup", "pointercancel"] as const;

type Mark = "focusQuiet" | "startQuiet";
/** What each mark fades in Polish.css. Keep the two in step. The one visible button, Pause, is not in the list. */
export const FADED: Record<Mark, string> = {
  focusQuiet: ".topbar, .bottombar, .focus-center :is(.headline.prompt, .tabs, .controls-side, .next-action, .quote, .park-chip)",
  startQuiet: ".credits, .focus-center .quote",
};
/** Something is open or being filled in: a menu, a panel, a dialog, the next-action form. */
const OPEN = '.app [aria-expanded="true"], #root > .panel:not([hidden]):not(.alarm-toast), [role="dialog"], dialog[open], .next-action :is(input, select, textarea), .reflection-card :is(input, textarea)';

/** True while fading would take away something in use, so the screen stays as it is. */
export function chromeInUse(mark: Mark): boolean {
  if (document.activeElement?.closest(FADED[mark]) && document.activeElement.matches(":focus-visible")) return true;
  return mark === "focusQuiet" && !!document.querySelector(OPEN);
}

/** The mark alone does not say so: on a touch screen the start screen's footer and quote stay in view. */
const looksFaded = (el: Element | null | undefined) => !!el && Number(getComputedStyle(el).opacity) < 0.5;

/**
 * While installed, marks `root` once nothing has been touched for `delay` ms, and clears the mark on any pointer, key or
 * keyboard focus. `focusQuiet` is for a running block: Polish.css fades everything but the time, the task and the round
 * markers. `startQuiet` is for the screen before a block: only the quote and the footer links fade, every button stays.
 * It never fades while `inUse` says so. A finger or pen that lands on something faded only brings the screen back: its
 * click is dropped, because nobody can mean to press a button they cannot see.
 * Returns the cleanup, which also clears the mark.
 */
export function installQuietRun(root: { dataset: Record<string, string | undefined> }, target: Pick<EventTarget, "addEventListener" | "removeEventListener">, delay = QUIET_AFTER_MS, mark: Mark = "focusQuiet", inUse: (mark: Mark) => boolean = chromeInUse): () => void {
  let timer: ReturnType<typeof setTimeout>;
  let forget: ReturnType<typeof setTimeout>;
  let dropClick = false;
  const settle = () => {
    if (inUse(mark)) timer = setTimeout(settle, delay);
    else root.dataset[mark] = "true";
  };
  const wake = (event?: Event) => {
    if (event?.type === "pointerdown") {
      dropClick = !!root.dataset[mark] && (event as PointerEvent).pointerType !== "mouse" && looksFaded((event.target as Partial<Element> | null)?.closest?.(FADED[mark]));
    } else if (event?.type === "keydown") dropClick = false;
    delete root.dataset[mark];
    clearTimeout(timer);
    timer = setTimeout(settle, delay);
  };
  // A touch that turns into a scroll has no click of its own, so it must not take a later one.
  const lifted = (event: Event) => {
    clearTimeout(forget);
    if (event.type === "pointercancel") dropClick = false;
    else forget = setTimeout(() => { dropClick = false; }, 400);
  };
  const click = (event: Event) => {
    if (!dropClick) return;
    dropClick = false;
    event.preventDefault();
    event.stopPropagation();
  };
  wake();
  // Capture, so a pointer event that a control stops on its way up still counts, and a dropped click reaches nothing.
  WAKE_EVENTS.forEach((name) => target.addEventListener(name, wake, { passive: true, capture: true }));
  target.addEventListener("click", click, { capture: true });
  LIFT_EVENTS.forEach((name) => target.addEventListener(name, lifted, { passive: true, capture: true }));
  return () => {
    clearTimeout(timer);
    clearTimeout(forget);
    LIFT_EVENTS.forEach((name) => target.removeEventListener(name, lifted, { capture: true }));
    WAKE_EVENTS.forEach((name) => target.removeEventListener(name, wake, { capture: true }));
    target.removeEventListener("click", click, { capture: true });
    delete root.dataset[mark];
  };
}
