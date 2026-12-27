import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { ringProgress } from "./quickControls";

it("moves the island progress line in steps it can show, not on every tick", () => {
  // A 25 minute block ticks 6,000 times; the line takes 400 steps.
  const seen = new Set<string>();
  for (let tick = 0; tick <= 6000; tick++) seen.add(ringProgress(tick / 6000));
  expect(seen.size).toBe(401);
  expect(ringProgress(0)).toBe("0");
  expect(ringProgress(1)).toBe("1");
  expect(ringProgress(1.4)).toBe("1");
  expect(ringProgress(-1)).toBe("0");
});

it("does not ease the progress line, which would keep the compositor drawing for the whole block", () => {
  const css = readFileSync(new URL("./QuickIsland.css", import.meta.url), "utf8");
  const fill = css.split("\n").find(l => l.startsWith(".island-ring::after"))!;
  expect(fill).toContain("scaleX(var(--p, 0))");
  expect(fill).not.toContain("transition");
});
