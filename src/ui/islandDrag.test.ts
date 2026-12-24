import { expect, it } from "vitest";
import { createIslandDrag } from "./islandDrag";

const el = { setPointerCapture() {}, releasePointerCapture() {} };
const at = (screenX: number, screenY: number, button = 0) => ({ pointerId: 1, button, screenX, screenY, target: null, currentTarget: el });
const click = () => { const c = { stopped: false, stopPropagation() { c.stopped = true; }, preventDefault() {} }; return c; };

it("a press that stays put is a click, not a drag", () => {
  const sent: unknown[] = [], drag = createIslandDrag((...a) => sent.push(a));
  drag.onPointerDown(at(100, 40)); drag.onPointerMove(at(102, 41)); drag.onPointerUp(at(102, 41));
  const c = click(); drag.onClickCapture(c);
  expect(sent).toEqual([]);
  expect(c.stopped).toBe(false);
});

it("a press that travels drags the pill and does not press the button under it", () => {
  const sent: unknown[] = [], drag = createIslandDrag((...a) => sent.push(a));
  drag.onPointerDown(at(100, 40)); drag.onPointerMove(at(130, 60)); drag.onPointerMove(at(300, 200)); drag.onPointerUp(at(300, 200));
  expect(sent).toEqual([["start", 100, 40], ["move", 130, 60], ["move", 300, 200], ["end", 300, 200]]);
  const first = click(), second = click();
  drag.onClickCapture(first); drag.onClickCapture(second);
  expect(first.stopped).toBe(true);
  expect(second.stopped).toBe(false);
});

it("ignores other buttons and other pointers", () => {
  const sent: unknown[] = [], drag = createIslandDrag((...a) => sent.push(a));
  drag.onPointerDown(at(0, 0, 2)); drag.onPointerMove(at(90, 90));
  drag.onPointerDown(at(0, 0)); drag.onPointerMove({ ...at(90, 90), pointerId: 7 });
  expect(sent).toEqual([]);
});

it("does not follow the pointer when the button was let go outside the pill", () => {
  const sent: unknown[] = [], drag = createIslandDrag((...a) => sent.push(a));
  drag.onPointerDown({ ...at(100, 40), buttons: 1 }); drag.onPointerMove({ ...at(102, 40), buttons: 1 });
  drag.onPointerMove({ ...at(160, 60), buttons: 0 }); drag.onPointerMove({ ...at(200, 90), buttons: 0 });
  expect(sent).toEqual([]);
  drag.onPointerDown({ ...at(100, 40), buttons: 1 }); drag.onPointerMove({ ...at(140, 40), buttons: 1 });
  expect(sent).toEqual([["start", 100, 40], ["move", 140, 40]]);
});
