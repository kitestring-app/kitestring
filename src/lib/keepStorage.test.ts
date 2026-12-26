import { expect, it, vi } from "vitest";
import { keepStorage } from "./keepStorage";

const nav = (persisted: boolean, userAgent = "Chrome") => ({ userAgent, storage: { persisted: vi.fn(async () => persisted), persist: vi.fn(async () => true) } });
it("asks the browser to keep data once there is history, and only when it would not prompt", async () => {
  const fresh = nav(false);
  expect(await keepStorage(false, fresh as unknown as Navigator)).toBe(false);
  expect(fresh.storage.persist).not.toHaveBeenCalled();
  expect(await keepStorage(true, fresh as unknown as Navigator)).toBe(true);
  expect(fresh.storage.persist).toHaveBeenCalledOnce();
  const kept = nav(true);
  expect(await keepStorage(true, kept as unknown as Navigator)).toBe(true);
  expect(kept.storage.persist).not.toHaveBeenCalled();
  const firefox = nav(false, "Mozilla/5.0 Firefox/140.0");
  expect(await keepStorage(true, firefox as unknown as Navigator)).toBe(false);
  expect(firefox.storage.persist).not.toHaveBeenCalled();
  expect(await keepStorage(true, { userAgent: "Old" } as Navigator)).toBe(false);
});
