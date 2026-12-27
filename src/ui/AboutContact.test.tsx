import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { CONTACT_LINKS, MAKER_LINKS, SUPPORT_LINKS } from "../data/maker";
import { AboutContact } from "./AboutContact";
import { Credits } from "./Credits";
import { AboutTab } from "./settings/AboutTab";

// The live timer has no server snapshot. AboutContact.browser.test.ts covers the alarm.
vi.mock("./AlarmToast", () => ({ AlarmToast: () => null }));

it("opens from the footer credit and Settings on web and Mac", () => {
  try {
    for (const desktop of [undefined, {}]) {
      vi.stubGlobal("window", { desktop });
      expect(renderToStaticMarkup(<Credits />)).toMatch(/<button[^>]*aria-haspopup="dialog"[^>]*>Made with .*by Prax<\/button>/);
      expect(renderToStaticMarkup(<AboutTab />)).toMatch(/<button[^>]*aria-haspopup="dialog"[^>]*>About and contact<\/button>/);
    }
  } finally { vi.unstubAllGlobals(); }
});

it("links every profile and contact route outside the app, over https, without an email address", () => {
  const html = renderToStaticMarkup(<AboutContact close={() => {}} opener={null} />);
  for (const { href } of [...MAKER_LINKS, ...CONTACT_LINKS, ...SUPPORT_LINKS.slice(1)]) expect(html).toContain(`href="${href}"`);
  for (const link of html.match(/<a [^>]*>/g)!) {
    expect(link).toContain('href="https://');
    expect(link).toContain('target="_blank" rel="noopener noreferrer"');
  }
  expect(html).not.toMatch(/mailto:|[\w.]+@[\w-]+\.\w+/);
});
