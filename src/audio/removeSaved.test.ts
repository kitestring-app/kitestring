import { beforeEach, expect, it, vi } from "vitest";
import { MAX_FAVOURITES, mixerStore, removeSaved } from "./mixer";

const favourite = (id: string) => ({ id, name: id, emoji: "music", url: `https://example.com/${id}` });
const ids = () => mixerStore.get().favourites.map((f) => f.id);

beforeEach(async () => {
  await mixerStore.ready;
  mixerStore.set({ layers: [], mixes: [], favourites: ["a", "b", "c", "d", "e"].map(favourite) });
});

it("puts a removed favourite back in its place, once", () => {
  const undo = removeSaved("favourites", "b")!;
  expect(ids()).toEqual(["a", "c", "d", "e"]);
  undo(); undo();
  expect(ids()).toEqual(["a", "b", "c", "d", "e"]);
  expect(removeSaved("favourites", "missing")).toBeUndefined();
});

it("says so instead of saving one past the limit, which a reload would drop", () => {
  const onFull = vi.fn();
  const undo = removeSaved("favourites", "b", onFull)!;
  mixerStore.set((s) => ({ ...s, favourites: [...s.favourites, favourite("new")] }));
  undo();
  expect(ids()).toHaveLength(MAX_FAVOURITES);
  expect(ids()).toContain("new");
  expect(onFull).toHaveBeenCalledOnce();
});

it("does not save the same music twice", () => {
  const undo = removeSaved("favourites", "b")!;
  mixerStore.set((s) => ({ ...s, favourites: [...s.favourites, { ...favourite("again"), url: favourite("b").url }] }));
  undo();
  expect(ids()).toEqual(["a", "c", "d", "e", "again"]);
});
