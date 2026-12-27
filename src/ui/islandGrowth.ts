import { useLayoutEffect, type RefObject } from "react";

const px = (value: string) => Number.parseFloat(value) || 0;
/** How much of the pill's width is there only because it is open: Skip and the task, at its growing end. */
export function extraWidth(pill: HTMLElement, more: HTMLElement | null) {
  if (!more) return 0;
  const width = more.getBoundingClientRect().width;
  if (!width && getComputedStyle(more).display === "none") return 0;
  return Math.max(0, width + px(getComputedStyle(more).marginLeft) + px(getComputedStyle(pill).columnGap));
}

/**
 * The in-window pill is centred, so growing would slide every button half the growth sideways, and a click aimed at
 * Pause could land on Skip. This shifts the pill by that same half while it grows: its resting buttons stay exactly
 * where they were and only the far end moves.
 */
export function useSteadyIsland(ref: RefObject<HTMLElement | null>) {
  useLayoutEffect(() => {
    const pill = ref.current;
    if (!pill || typeof ResizeObserver === "undefined") return;
    let shown = "";
    const place = () => {
      const shift = `${Math.round(extraWidth(pill, pill.querySelector<HTMLElement>(".island-more"))) / 2}px`;
      if (shift !== shown) { shown = shift; pill.style.setProperty("--grow", shift); }
    };
    const observer = new ResizeObserver(place);
    observer.observe(pill); place();
    return () => observer.disconnect();
  }, [ref]);
}
