import { expect, it, vi } from "vitest";
import { createKeyHolder, silentClip } from "./keyHolder";

function fixture() {
  const players: { play: ReturnType<typeof vi.fn>; pause: ReturnType<typeof vi.fn>; loop: boolean; src: string }[] = [];
  const revoke = vi.fn();
  const holder = createKeyHolder({
    audio: () => { const p = { play: vi.fn(() => Promise.resolve()), pause: vi.fn(), loop: false, src: "" }; players.push(p); return p; },
    url: () => "blob:silence", revoke,
  });
  return { holder, players, revoke };
}

it("is a real, silent WAV longer than the five seconds Chromium needs", () => {
  const clip = silentClip(), view = new DataView(clip.buffer);
  expect(String.fromCharCode(...clip.slice(0, 4), ...clip.slice(8, 12))).toBe("RIFFWAVE");
  expect(view.getUint32(4, true)).toBe(clip.length - 8);
  expect(view.getUint32(40, true)).toBe(clip.length - 44);
  expect((clip.length - 44) / view.getUint32(28, true)).toBeGreaterThan(5);
  expect(clip.slice(44).every(sample => sample === 128)).toBe(true);
});
it("claims nothing for a sound that is only loaded", () => {
  const h = fixture();
  h.holder.sync(true, false);
  expect(h.players).toHaveLength(0);
});
it("pauses with the sound and stays loaded, so the next press resumes it", () => {
  const h = fixture();
  h.holder.sync(true, true); h.holder.sync(true, false);
  expect(h.players).toHaveLength(1);
  expect(h.players[0]).toMatchObject({ loop: true, src: "blob:silence" });
  expect(h.players[0].pause).toHaveBeenCalledOnce();
  expect(h.revoke).not.toHaveBeenCalled();
  h.holder.sync(true, true);
  expect(h.players).toHaveLength(1);
  expect(h.players[0].play).toHaveBeenCalledTimes(2);
});
it("lets go when the sound is unloaded or an embed takes over", () => {
  const h = fixture();
  h.holder.sync(true, true); h.holder.sync(false, true);
  expect(h.players[0].src).toBe("");
  expect(h.revoke).toHaveBeenCalledExactlyOnceWith("blob:silence");
  h.holder.sync(true, true);
  expect(h.players).toHaveLength(2);
});
it("survives a refused play", async () => {
  const holder = createKeyHolder({ audio: () => ({ play: () => Promise.reject(new Error("NotAllowed")), pause() {}, loop: false, src: "" }), url: () => "blob:x", revoke: () => {} });
  holder.sync(true, true);
  await Promise.resolve();
});
