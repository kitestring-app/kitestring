/** Prax's public profiles, in display order. Add only links Prax has confirmed. */
export const MAKER_LINKS: readonly { href: string; label: string; handle: string }[] = [
  { href: "https://github.com/praxstack", label: "GitHub", handle: "@praxstack" },
  { href: "https://x.com/0xPraxLannister", label: "X (Twitter)", handle: "@0xPraxLannister" },
  { href: "https://www.linkedin.com/in/prakharshekhar/", label: "LinkedIn", handle: "prakharshekhar" },
  { href: "https://prax-portfolio-one.vercel.app/", label: "Portfolio", handle: "prax-portfolio-one.vercel.app" },
];

const REPO = "https://github.com/kitestring-app/kitestring";

/** Ways to reach Prax about the app. Both open a new, public GitHub issue. */
export const CONTACT_LINKS: readonly { href: string; label: string; icon: "bug" | "lightbulb" }[] = [
  { href: `${REPO}/issues/new`, label: "Report a problem", icon: "bug" },
  { href: `${REPO}/issues/new?labels=enhancement`, label: "Suggest an idea", icon: "lightbulb" },
];

/** Same support links as praxstack/markdown-viewer-app's README. */
export const SUPPORT_LINKS: readonly { href: string; label: string }[] = [
  { href: REPO, label: "GitHub" },
  { href: "https://github.com/sponsors/PrakharMNNIT", label: "Sponsor" },
  { href: "https://ko-fi.com/praxlannister", label: "Buy me a coffee" },
  { href: "https://razorpay.me/@prakharshekharparthasarthi", label: "UPI" },
];
