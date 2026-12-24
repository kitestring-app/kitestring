import { useCallback, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { CONTACT_LINKS, MAKER_LINKS, SUPPORT_LINKS } from "../data/maker";
import { AlarmToast } from "./AlarmToast";
import { Glyph } from "./Glyph";
import { useModalReader } from "./useModalReader";
import "./AboutContact.css";

/** The credit line itself, shared by the footer, Settings and the page. */
export function MadeBy() {
  return <>Made with <span className="credits-heart"><Glyph name="heart" size={12} filled title="love" /></span> by Prax</>;
}

/** A button that opens the About and contact page over the dashboard, so the timer and audio keep running. */
export function AboutContactButton({ className, children }: { className?: string; children: ReactNode }) {
  const button = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  return <>
    <button ref={button} type="button" className={className} aria-haspopup="dialog" onClick={() => setOpen(true)}>{children}</button>
    {open && createPortal(<AboutContact close={close} opener={button.current} />, document.body)}
  </>;
}

const external = { target: "_blank", rel: "noopener noreferrer" } as const;

export function AboutContact({ close, opener }: { close: () => void; opener: HTMLElement | null }) {
  const { dialog, backdrop } = useModalReader(close, opener);
  return (
    <dialog ref={dialog} className="about-contact" aria-labelledby="about-contact-title"
      onCancel={event => { event.preventDefault(); close(); }} {...backdrop}>
      <div className="about-contact-page">
        <header>
          <h2 id="about-contact-title">About and contact</h2>
          {/* A text button: an icon button would show its tooltip on focus, and the first Escape would only dismiss that. */}
          <button type="button" className="btn" autoFocus onClick={close}>Close</button>
        </header>
        <p className="about-contact-made"><MadeBy /></p>
        <p>Kitestring is a free focus timer, and its source code is public. Your timer, tasks, notes and stats stay on this device unless you turn on account sync.</p>
        <section aria-labelledby="about-contact-find">
          <h3 id="about-contact-find">Find Prax</h3>
          <ul>
            {MAKER_LINKS.map(link => <li key={link.href}><a className="about-contact-profile" href={link.href} {...external}><span>{link.label}</span> <span>{link.handle}</span></a></li>)}
          </ul>
        </section>
        <section aria-labelledby="about-contact-reach">
          <h3 id="about-contact-reach">Contact</h3>
          <p className="help">Both open a GitHub issue. You need a GitHub account, and anyone can read what you post.</p>
          <div className="about-contact-actions">
            {CONTACT_LINKS.map(link => <a key={link.href} className="btn" href={link.href} {...external}><Glyph name={link.icon} size={18} /> {link.label}</a>)}
          </div>
        </section>
        <section aria-labelledby="about-contact-support">
          <h3 id="about-contact-support">Support Kitestring</h3>
          <p className="about-contact-support">
            {SUPPORT_LINKS.filter(link => link.label !== "GitHub").map(link => <a key={link.href} href={link.href} {...external}>{link.label}</a>)}
          </p>
        </section>
      </div>
      {/* The dashboard's own copy is inert behind this dialog. */}
      <AlarmToast />
    </dialog>
  );
}
