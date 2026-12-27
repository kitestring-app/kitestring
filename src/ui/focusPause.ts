/** A start button that leaves when its block starts would drop the keyboard's place, so Pause takes it. */
export function focusPause() {
  requestAnimationFrame(() => {
    const at = document.activeElement;
    if (at && at !== document.body && !at.closest(".is-kept")) return;
    document.querySelector<HTMLElement>(".focus-center .controls .iconbtn.primary")?.focus({ preventScroll: true });
  });
}
