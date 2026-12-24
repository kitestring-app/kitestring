import { useCallback, useRef, useState } from "react";
import { createPortal } from "react-dom";
import page from "../../public/research.html?raw";
import { AlarmToast } from "./AlarmToast";
import { stopAlarmKey, useModalReader } from "./useModalReader";
import "./EvidenceLink.css";

export function EvidenceLink() {
  const link = useRef<HTMLAnchorElement>(null);
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  return <>
    <a ref={link} href="./research.html" onClick={event => { event.preventDefault(); setOpen(true); }}>Why it works this way</a>
    {open && createPortal(<EvidenceReader close={close} opener={link.current} />, document.body)}
  </>;
}

function EvidenceReader({ close, opener }: { close: () => void; opener: HTMLElement | null }) {
  const { dialog } = useModalReader(close, opener);
  return <dialog ref={dialog} className="evidence-reader" aria-label="Why it works this way" onCancel={event => { event.preventDefault(); close(); }}>
    <header><button className="btn" autoFocus onClick={close}>Close evidence</button></header>
    <iframe title="Evidence and sources" srcDoc={page} sandbox="allow-same-origin allow-popups allow-popups-to-escape-sandbox" onLoad={event => {
      const doc = event.currentTarget.contentDocument;
      // srcDoc otherwise resolves fragment links against the dashboard URL.
      doc?.querySelectorAll<HTMLAnchorElement>('a[href^="#"]').forEach(link => {
        link.href = `about:srcdoc${link.getAttribute("href")}`;
      });
      doc?.querySelectorAll('a[href="./"]').forEach(link => link.addEventListener("click", event => { event.preventDefault(); close(); }));
      doc?.addEventListener("keydown", event => {
        if (stopAlarmKey(event)) return;
        if (event.key === "Escape") { event.preventDefault(); close(); }
      });
    }} />
    <AlarmToast />
  </dialog>;
}
