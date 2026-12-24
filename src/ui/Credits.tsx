import "./Credits.css";
import { SUPPORT_LINKS } from "../data/maker";
import { AboutContactButton, MadeBy } from "./AboutContact";
import { EvidenceLink } from "./EvidenceLink";

// The Mac app opens https links from target=_blank in the default browser.
export function Credits() {
  return (
    <p className="credits">
      <EvidenceLink />
      <AboutContactButton className="credits-made"><MadeBy /></AboutContactButton>
      <span className="credits-links">
        {SUPPORT_LINKS.map((l) => (
          <a key={l.label} href={l.href} target="_blank" rel="noopener noreferrer">{l.label}</a>
        ))}
      </span>
    </p>
  );
}
