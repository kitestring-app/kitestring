import { useEffect, useRef, type MouseEvent, type PointerEvent } from "react";
import { boundaryAlert } from "../audio/boundaryAlert";
import { timerActions } from "../state/timer";

/** Asks Clear mode to bring the controls back. Keys pressed inside a reader never reach its own listeners. */
export const WAKE_EVENT = "kitestring:wake";

const FOCUSABLE = 'button:not(:disabled), a[href], input:not(:disabled), select:not(:disabled), textarea:not(:disabled), iframe, [tabindex]:not([tabindex="-1"])';

/** ⌘. silences a ringing alarm from anywhere, a reader included. */
export function stopAlarmKey(event: KeyboardEvent): boolean {
  if (!event.metaKey || event.key !== "." || !boundaryAlert.get().ringing) return false;
  event.preventDefault();
  void timerActions.stopSound();
  return true;
}

/** Focus the opener. In Clear mode it can still be hidden and inert, so wake the controls and wait for it. */
function returnFocus(opener: HTMLElement | null) {
  if (!opener?.isConnected) return;
  opener.focus();
  const hidden = opener.closest("[inert]");
  if (!hidden) return;
  const observer = new MutationObserver(() => {
    if (opener.closest("[inert]")) return;
    done();
    // Leave focus alone if the person has already moved on.
    if (document.activeElement === document.body) opener.focus();
  });
  const giveUp = setTimeout(() => observer.disconnect(), 1000);
  const done = () => { clearTimeout(giveUp); observer.disconnect(); };
  observer.observe(document.body, { subtree: true, attributes: true, attributeFilter: ["inert"] });
  window.dispatchEvent(new Event(WAKE_EVENT));
}

/** Opens a <dialog> in the top layer, keeps its keys away from the app and Settings, and returns focus to the opener. */
export function useModalReader(close: () => void, opener: HTMLElement | null) {
  const dialog = useRef<HTMLDialogElement>(null);
  const pressedBackdrop = useRef(false);
  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    const onKey = (event: KeyboardEvent) => {
      // A dialog opened on top (the end-of-block reminder, End session) handles its own keys.
      if ([...document.querySelectorAll("dialog[open]")].some(other => other !== el)) return;
      // Everything else is ours, even when focus has fallen back to <body>: the page behind is inert.
      event.stopPropagation();
      if (stopAlarmKey(event)) return;
      if (event.key === "Escape") { event.preventDefault(); close(); return; }
      if (event.key !== "Tab") return;
      const items = [...el.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(item => item.getClientRects().length > 0);
      const index = items.indexOf(document.activeElement as HTMLElement);
      if (index !== -1 && index !== (event.shiftKey ? 0 : items.length - 1)) return;
      event.preventDefault();
      items[event.shiftKey ? items.length - 1 : 0]?.focus();
    };
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      el.close();
      returnFocus(opener);
    };
  }, [close, opener]);
  /** Closes on a backdrop click, but only if the press began there too, so dragging a text selection outside keeps the page open. */
  const backdrop = {
    onPointerDown: (event: PointerEvent) => { pressedBackdrop.current = event.target === event.currentTarget; },
    onClick: (event: MouseEvent) => { if (pressedBackdrop.current && event.target === event.currentTarget) close(); },
  };
  return { dialog, backdrop };
}
