import { expect, it } from "vitest";
import { installLiquidLens, lensField } from "./liquidLens";

const at = (data: Uint8ClampedArray, w: number, x: number, y: number) => [data[(y * w + x) * 4], data[(y * w + x) * 4 + 1]];

it("leaves the middle of the glass still and pushes outward along the rim", () => {
  const w = 120, h = 40, data = lensField(w, h, 20, 12);
  expect(at(data, w, 60, 20)).toEqual([128, 128]);
  const [topX, topY] = at(data, w, 60, 0), [bottomX, bottomY] = at(data, w, 60, 39);
  expect(topX).toBe(128); expect(topY).toBeLessThan(40);
  expect(bottomX).toBe(128); expect(bottomY).toBeGreaterThan(215);
  const [leftX, leftY] = at(data, w, 0, 20), [rightX] = at(data, w, 119, 20);
  expect(leftX).toBeLessThan(40); expect(Math.abs(leftY - 128)).toBeLessThanOrEqual(4); expect(rightX).toBeGreaterThan(215);
});

it("eases in: the push is weaker further from the edge and gone past the bezel", () => {
  const w = 120, h = 40, data = lensField(w, h, 20, 12);
  const pull = (y: number) => 128 - at(data, w, 60, y)[1];
  expect(pull(0)).toBeGreaterThan(pull(4)); expect(pull(4)).toBeGreaterThan(pull(9)); expect(pull(13)).toBe(0);
});

it("handles square corners and is fully opaque", () => {
  const w = 30, h = 30, data = lensField(w, h, 0, 6);
  expect(at(data, w, 15, 15)).toEqual([128, 128]);
  expect(at(data, w, 0, 15)[0]).toBeLessThan(60);
  for (let i = 3; i < data.length; i += 4) expect(data[i]).toBe(255);
});

it("installs nothing, and cleans up safely, where the engine cannot bend a backdrop", () => {
  expect(() => installLiquidLens()()).not.toThrow();
});
