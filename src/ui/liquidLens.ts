/**
 * Edge bending for the Glass look. Chromium (so the Mac app, Chrome and Edge) can run an SVG filter inside
 * backdrop-filter, which lets a control pull the wallpaper inward along its rim the way a thick piece of glass does.
 * Safari and Firefox cannot, so there this installs nothing and the layered material in LiquidGlass.css stands alone.
 *
 * Each lensed element gets `data-lens` and `--lg-lens: url(#…)`; the CSS adds that filter after the blur. One
 * displacement map is drawn per distinct size and shared by every control of that size.
 */

/** Controls that sit straight on the wallpaper. Anything inside a panel has no wallpaper behind it to bend. */
export const LENS_SELECTOR = ".topbar .seg, .island:not(.top-island), :is(.topbar, .bottombar) .iconbtn";
const MAX_FILTERS = 48;

/**
 * The displacement field of a rounded rectangle, as RGBA bytes: red is the horizontal push and green the vertical one,
 * 128 meaning none. The middle is neutral; within `bezel` pixels of the edge the push grows along the outward normal,
 * squared so it eases in.
 */
export function lensField(w: number, h: number, radius: number, bezel: number): Uint8ClampedArray {
  const data = new Uint8ClampedArray(w * h * 4), r = Math.min(radius, w / 2, h / 2);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const px = x + 0.5, py = y + 0.5;
    // Nearest point of the inner rectangle the corners are rounded around.
    const cx = Math.min(Math.max(px, r), w - r), cy = Math.min(Math.max(py, r), h - r);
    let dx = px - cx, dy = py - cy, edge: number;
    const dist = Math.hypot(dx, dy);
    if (dist > 0) { edge = r - dist; dx /= dist; dy /= dist; }
    else {
      // Straight sides: the nearest edge decides the direction.
      const left = px, right = w - px, top = py, bottom = h - py;
      edge = Math.min(left, right, top, bottom);
      dx = edge === left ? -1 : edge === right ? 1 : 0; dy = dx ? 0 : edge === top ? -1 : 1;
    }
    const k = edge < bezel ? (1 - Math.max(edge, 0) / bezel) ** 2 : 0, i = (y * w + x) * 4;
    data[i] = 128 + dx * k * 127; data[i + 1] = 128 + dy * k * 127; data[i + 2] = 128; data[i + 3] = 255;
  }
  return data;
}

const SVG = "http://www.w3.org/2000/svg";
const isChromium = () => typeof navigator !== "undefined" && /Chrome\/\d+/.test(navigator.userAgent);

/** Starts lensing the Glass controls. Returns a function that removes every trace of it. */
export function installLiquidLens(): () => void {
  if (typeof document === "undefined" || typeof ResizeObserver === "undefined" || typeof MutationObserver === "undefined" || !isChromium()) return () => {};
  if (typeof matchMedia === "function" && matchMedia("(prefers-reduced-transparency: reduce)").matches) return () => {};
  // The floating timer and the Mac island are their own windows with no wallpaper behind their controls.
  if (!document.querySelector(".app")) return () => {};
  const probe = document.createElement("canvas");
  if (!probe.getContext?.("2d")) return () => {};

  const host = document.createElementNS(SVG, "svg");
  host.setAttribute("width", "0"); host.setAttribute("height", "0"); host.setAttribute("aria-hidden", "true");
  host.style.position = "absolute";
  document.body.appendChild(host);
  const filters = new Map<string, string>(), lensed = new Set<HTMLElement>();
  let serial = 0, refit = 0;

  const filterFor = (w: number, h: number, r: number) => {
    const key = `${w}x${h}x${r}`, known = filters.get(key);
    if (known) return known;
    if (filters.size >= MAX_FILTERS) {
      // Start over rather than grow without end (the island changes width with every song title). Everything
      // else is refitted on the next tick; this call makes the first filter of the new set.
      filters.clear(); host.replaceChildren();
      clearTimeout(refit);
      refit = window.setTimeout(() => { for (const el of lensed) if (el.isConnected) fit(el); }, 0);
    }
    const bezel = Math.max(4, Math.min(14, h * 0.32)), id = `lg-lens-${++serial}`;
    probe.width = w; probe.height = h;
    const ctx = probe.getContext("2d")!;
    ctx.putImageData(new ImageData(lensField(w, h, r, bezel) as Uint8ClampedArray<ArrayBuffer>, w, h), 0, 0);
    const filter = document.createElementNS(SVG, "filter");
    filter.setAttribute("id", id); filter.setAttribute("x", "0"); filter.setAttribute("y", "0"); filter.setAttribute("width", "100%"); filter.setAttribute("height", "100%");
    filter.setAttribute("color-interpolation-filters", "sRGB");
    // A neutral flood under the map: while a control is mid-resize the stale map covers only part of it, and
    // anything the map misses must not move.
    filter.innerHTML = `<feFlood flood-color="rgb(128,128,128)" result="still"/><feImage href="${probe.toDataURL("image/png")}" x="0" y="0" width="${w}" height="${h}" preserveAspectRatio="none" result="edge"/>`
      + `<feMerge result="map"><feMergeNode in="still"/><feMergeNode in="edge"/></feMerge>`
      + `<feDisplacementMap in="SourceGraphic" in2="map" scale="${Math.round(bezel * 2.4)}" xChannelSelector="R" yChannelSelector="G"/>`;
    host.appendChild(filter);
    filters.set(key, id);
    return id;
  };

  const fit = (el: HTMLElement) => {
    const w = Math.round(el.offsetWidth), h = Math.round(el.offsetHeight);
    if (w < 8 || h < 8 || w * h > 400_000) { el.style.removeProperty("--lg-lens"); return; }
    const r = Math.round(Math.min(parseFloat(getComputedStyle(el).borderTopLeftRadius) || 0, w / 2, h / 2));
    el.style.setProperty("--lg-lens", `url(#${filterFor(w, h, r)})`);
  };

  const timers = new Map<Element, number>();
  const sizes = new ResizeObserver(entries => {
    for (const { target } of entries) {
      // Mid-resize the old map's rim would sit inside the control, so it goes back to plain blur until it settles.
      if (timers.has(target) || lensed.has(target as HTMLElement)) (target as HTMLElement).style.removeProperty("--lg-lens");
      clearTimeout(timers.get(target));
      timers.set(target, window.setTimeout(() => { timers.delete(target); if (target.isConnected) fit(target as HTMLElement); }, 140));
    }
  });
  const scan = () => {
    for (const el of lensed) if (!el.isConnected) { lensed.delete(el); sizes.unobserve(el); }
    for (const el of document.querySelectorAll<HTMLElement>(LENS_SELECTOR)) {
      if (lensed.has(el)) continue;
      lensed.add(el); el.setAttribute("data-lens", ""); fit(el); sizes.observe(el);
    }
  };
  let pending = 0;
  const tree = new MutationObserver(() => { if (!pending) pending = window.setTimeout(() => { pending = 0; scan(); }, 200); });
  tree.observe(document.body, { childList: true, subtree: true });
  scan();

  return () => {
    tree.disconnect(); sizes.disconnect(); clearTimeout(pending); clearTimeout(refit);
    for (const timer of timers.values()) clearTimeout(timer);
    for (const el of lensed) { el.removeAttribute("data-lens"); el.style.removeProperty("--lg-lens"); }
    host.remove();
  };
}
