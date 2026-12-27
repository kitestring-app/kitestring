import { useEffect, useRef } from "react";
import "./DashboardFit.css";

/** Measure actual chrome, including optional pin/card content, rather than guessing its height. */
export function useDashboardFit() {
  const ref = useRef<HTMLElement>(null);
  useEffect(() => {
    const center = ref.current;
    if (!center) return;
    let frame = 0;
    // Where the time sat while the block ran, and the room it had then. A pause adds a card and a button below it.
    let ran: { top: number; width: number; height: number } | null = null;
    const measure = () => {
      const face = center.querySelector<HTMLElement>(":scope > .time-display .timer.big, :scope > .time-display .timer-face.is-big, :scope > .timer.big, :scope > .timer-face.is-big, .clock-row > .timer.big, .clock-row > .timer-face.is-big");
      const row = face?.closest<HTMLElement>(".clock-row, .time-display") ?? face ?? center.querySelector<HTMLElement>(".time-display");
      if (!row) return;
      const place = () => row.getBoundingClientRect().top - center.getBoundingClientRect().top + center.scrollTop;
      const room = { width: center.clientWidth, height: center.clientHeight };
      const running = center.classList.contains("is-running");
      if (!running && !center.querySelector(":scope > .controls:not(.idle)")) ran = null;
      const held = !running && ran?.width === room.width && ran.height === room.height;
      if (held !== (center.dataset.held !== undefined)) {
        if (held) { center.style.setProperty("--hold-top", "0px"); center.dataset.held = ""; }
        else { delete center.dataset.held; center.style.removeProperty("--hold-top"); }
      }
      // Before a start, an offer to recall the last block stands below Start and leaves with it. The same space above keeps the time level.
      const offer = running || held ? null : center.querySelector<HTMLElement>(":scope > .controls.idle ~ .recall-offer");
      if (!!offer !== (center.dataset.level !== undefined)) {
        if (offer) center.dataset.level = "";
        else { delete center.dataset.level; if (!held) center.style.removeProperty("--hold-top"); }
      }
      const style = getComputedStyle(center);
      const factor = face ? face.getBoundingClientRect().height / parseFloat(getComputedStyle(face).fontSize) : 0;
      let chrome = parseFloat(style.paddingTop) + parseFloat(style.paddingBottom);
      for (const child of center.children) {
        if (!(child instanceof HTMLElement) || child === row) continue;
        const childStyle = getComputedStyle(child);
        if (childStyle.display === "none" || childStyle.position === "absolute" || childStyle.position === "fixed") continue;
        chrome += child.getBoundingClientRect().height + parseFloat(childStyle.marginTop) + parseFloat(childStyle.marginBottom);
      }
      // The grid's middle row is the dvh left after the real top and bottom bars.
      // Keep a readable face when content needs the middle row's last-resort scroll.
      if (factor) {
        const available = Math.max(40, (center.clientHeight - chrome) / factor);
        const next = `${Math.floor(available * 100) / 100}px`;
        if (center.style.getPropertyValue("--fit-height") !== next) center.style.setProperty("--fit-height", next);
      }
      if (running) ran = { ...room, top: place() };
      if (held) {
        const now = parseFloat(center.style.getPropertyValue("--hold-top"));
        const spare = center.clientHeight - chrome - row.getBoundingClientRect().height;
        // With too little room for what a pause adds, the time gives way rather than pushing buttons out of view.
        const next = Math.round(Math.max(0, Math.min(ran!.top - (place() - now), spare)) * 100) / 100;
        if (next !== now) center.style.setProperty("--hold-top", `${next}px`);
      }
      if (offer) {
        const offerStyle = getComputedStyle(offer);
        const own = offer.getBoundingClientRect().height + parseFloat(offerStyle.marginTop) + parseFloat(offerStyle.marginBottom);
        const next = `${Math.round(Math.max(0, Math.min(own, center.clientHeight - chrome - row.getBoundingClientRect().height)) * 100) / 100}px`;
        if (center.style.getPropertyValue("--hold-top") !== next) center.style.setProperty("--hold-top", next);
      }
      // Written only on a change: this runs on every tick of the timer text.
      const scroll = String(chrome + row.getBoundingClientRect().height > center.clientHeight + .5);
      if (center.dataset.fitScroll !== scroll) center.dataset.fitScroll = scroll;
    };
    const schedule = () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(measure); };
    const resize = new ResizeObserver(schedule);
    const observe = () => {
      resize.disconnect(); resize.observe(center);
      for (const child of center.children) resize.observe(child);
      schedule();
    };
    const mutation = new MutationObserver(observe);
    mutation.observe(center, { childList: true, subtree: true, characterData: true });
    observe();
    return () => { cancelAnimationFrame(frame); resize.disconnect(); mutation.disconnect(); };
  }, []);
  return ref;
}
