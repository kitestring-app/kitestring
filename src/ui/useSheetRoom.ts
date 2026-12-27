import { useLayoutEffect } from "react";

/**
 * Phone sheets fill the space between the real top and bottom bars, on every dashboard. The top bar grows a row when a
 * panel brings the small timer back, so this measures before the first paint of each panel and whenever a bar resizes.
 */
export function useSheetRoom(panel: string | null, dash: string) {
  useLayoutEffect(() => {
    const top = document.querySelector<HTMLElement>(".app > .topbar"), bottom = document.querySelector<HTMLElement>(".app > .bottombar");
    if (!top || !bottom) return;
    const measure = () => {
      const from = Math.max(0, top.getBoundingClientRect().bottom);
      const to = bottom.offsetHeight ? bottom.getBoundingClientRect().top : innerHeight;
      const root = document.documentElement.style;
      root.setProperty("--dashboard-space", `${Math.max(0, to - from)}px`);
      root.setProperty("--dashboard-bottom", `${Math.max(0, innerHeight - to)}px`);
    };
    measure();
    const resize = new ResizeObserver(measure);
    resize.observe(top); resize.observe(bottom);
    window.addEventListener("resize", measure);
    return () => { resize.disconnect(); window.removeEventListener("resize", measure); };
  }, [panel, dash]);
}
