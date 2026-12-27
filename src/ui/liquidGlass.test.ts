import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
const css = readFileSync(new URL("./LiquidGlass.css", import.meta.url), "utf8");
const lines = css.split("\n");
const rulesFor = (needle: string) => lines.filter(l => l.includes(needle));

it("never tints or reshapes the Mac top-of-screen pill, which has no wallpaper behind it", () => {
  // Every island rule in this sheet names the in-window island only. A bare `.island` selector would also match
  // `.island.top-island` and turn the pill see-through over the desktop.
  const bare = lines.filter(l => /\.island(?![-\w])/.test(l) && !/^\s*(\/\*|\*|[\w-]+:)/.test(l))
    .filter(l => !l.includes(".island:not(.top-island)") && !l.includes("reduce-transparency") && !l.includes("prefers-reduced-transparency"));
  expect(bare).toEqual([]);
});

it("reduced transparency gives the smoked sheets and Settings a real solid fill", () => {
  const solid = rulesFor(":is(.sounds-panel, .drawer, .drawer nav, .drawer main, .drawer .card)");
  // Once for the OS setting, once for the in-app switch.
  expect(solid).toHaveLength(2);
  for (const rule of solid) {
    expect(rule).toContain("background: var(--surface-solid)");
    expect(rule).toContain("backdrop-filter: none");
    // Outranks the look's own fills, which are written with up to four class-level parts.
    expect(rule).toMatch(/:root(\.reduce-transparency)?:root:root\[data-look="glass"\]/);
  }
  expect(css.slice(css.indexOf("@media (prefers-reduced-transparency: reduce) {"))).toContain("[data-lens] { -webkit-backdrop-filter: none; backdrop-filter: none; }");
});

it("reduced motion keeps the island player centred instead of collapsing it", () => {
  const rules = rulesFor("transition: none; transform: translate(-50%, 0);");
  expect(rules).toHaveLength(2);
  for (const rule of rules) expect(rule).toContain(".island:not(.top-island) .island-player.island-player");
});

it("hides the app behind Settings only while it is inert", () => {
  expect(css).toContain(':root[data-look="glass"] .app[inert] { opacity: 0;');
});
