import { useEffect, useRef } from "react";

/** Opens a <dialog> in the top layer, keeps its keys away from the app and Settings, and returns focus to the opener. */
export function useModalReader(close: () => void, opener: HTMLElement | null) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    // Settings has a document-level keyboard trap. This top-layer reader owns its keys.
    const onKey = (event: KeyboardEvent) => {
      // Clicking plain text moves focus to <body>, so its keys count as ours too. Otherwise Space would toggle the timer behind.
      if (event.target !== document.body && !el.contains(event.target as Node)) return;
      event.stopPropagation();
      if (event.key === "Escape") { event.preventDefault(); close(); }
    };
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      el.close();
      opener?.focus();
    };
  }, [close, opener]);
  return dialog;
}
