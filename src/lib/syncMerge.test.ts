import { describe, expect, it } from "vitest";
import { mergeBase, mergeSynced, mergeText } from "./syncMerge";

const task = (id: string, extra: object = {}) => ({ id, title: id, done: false, createdAt: 1, ...extra });
const ids = (value: unknown) => (value as { id: string }[]).map(t => t.id);

describe("tasks", () => {
  const base = [task("a"), task("b"), task("c")];
  it.each([true, false])("keeps what each device added and honours what each deleted (local newer: %s)", newer => {
    const merged = mergeSynced("tasks", base, [task("a"), task("mine"), task("c")], [task("a"), task("b"), task("theirs")], newer);
    expect(ids(merged).sort()).toEqual(["a", "mine", "theirs"]);
  });
  it("combines different fields of one task, and the newer device wins the same field", () => {
    const local = [task("a", { done: true, title: "Local" })], remote = [task("a", { etaMin: 20, title: "Remote" })];
    expect(mergeSynced("tasks", [task("a")], local, remote, true)).toEqual([task("a", { done: true, etaMin: 20, title: "Local" })]);
    expect(mergeSynced("tasks", [task("a")], local, remote, false)).toEqual([task("a", { done: true, etaMin: 20, title: "Remote" })]);
  });
  it("keeps a task edited on one device and deleted on the other", () => {
    expect(ids(mergeSynced("tasks", [task("a")], [], [task("a", { title: "Edited" })], true))).toEqual(["a"]);
    expect(ids(mergeSynced("tasks", [task("a")], [task("a", { title: "Edited" })], [], false))).toEqual(["a"]);
  });
  it("lets a cleared field stay cleared", () => {
    expect(mergeSynced("tasks", [task("a", { emoji: "x" })], [task("a")], [task("a", { emoji: "x", done: true })], false)).toEqual([task("a", { done: true })]);
  });
  it("keeps the order of the device that moved things, even when it is the older one", () => {
    expect(ids(mergeSynced("tasks", base, [task("c"), task("a"), task("b")], [task("a"), task("b"), task("c"), task("d")], false))).toEqual(["c", "d", "a", "b"]);
  });
  it("matches the other copy exactly when this device changed nothing", () => {
    const remote = [task("c"), task("new"), task("a", { title: "x" })];
    expect(mergeSynced("tasks", base, base, remote, true)).toEqual(remote);
  });
  it("leaves the choice to the newer copy without a base", () => {
    expect(mergeSynced("tasks", undefined, base, [], true)).toBeUndefined();
  });
});

describe("history", () => {
  const chunk = (id: string) => ({ id, ms: 1 });
  const local = { chunks: [chunk("a"), chunk("mine")], tasksDone: [{ at: 1, taskId: "t" }] };
  const remote = { chunks: [chunk("a"), chunk("theirs")], tasksDone: [{ at: 2, taskId: "t" }] };
  it("adds both devices' sessions without a base, and never twice", () => {
    const merged = mergeSynced("stats", undefined, local, remote, true) as typeof local;
    expect(ids(merged.chunks).sort()).toEqual(["a", "mine", "theirs"]);
    expect(merged.tasksDone).toHaveLength(2);
    expect(mergeSynced("stats", undefined, merged, merged, true)).toEqual(merged);
  });
  it("honours a deleted session from either side", () => {
    const base = mergeBase("stats", { chunks: [chunk("a"), chunk("b")], tasksDone: [] });
    expect(ids((mergeSynced("stats", base, { chunks: [chunk("a")], tasksDone: [] }, { chunks: [chunk("b"), chunk("c")], tasksDone: [] }, true) as typeof local).chunks)).toEqual(["c"]);
  });
  it("combines very large histories quickly", () => {
    const many = Array.from({ length: 50_000 }, (_, i) => chunk(`c${i}`));
    const merged = mergeSynced("stats", mergeBase("stats", { chunks: many, tasksDone: [] }), { chunks: [...many, chunk("x")], tasksDone: [] }, { chunks: [...many, chunk("y")], tasksDone: [] }, true) as typeof local;
    expect(merged.chunks).toHaveLength(50_002);
  });
});

describe("notes", () => {
  const base = "one\ntwo\nthree";
  it("combines edits to different lines", () => {
    expect(mergeText(base, "ONE\ntwo\nthree", "one\ntwo\nthree\nfour", true)).toBe("ONE\ntwo\nthree\nfour");
    expect(mergeText(base, "one\ntwo\nTHREE", "zero\none\ntwo\nthree", false)).toBe("zero\none\ntwo\nTHREE");
  });
  it("keeps both versions of the same line, newer first", () => {
    expect(mergeText(base, "one\nmine\nthree", "one\ntheirs\nthree", true)).toBe("one\nmine\ntheirs\nthree");
    expect(mergeText(base, "one\nmine\nthree", "one\ntheirs\nthree", false)).toBe("one\ntheirs\nmine\nthree");
    expect(mergeText("", "mine", "theirs", true)).toBe("mine\ntheirs");
  });
  it("keeps a removed line removed while the other device adds one", () => {
    expect(mergeText(base, "one\nthree", "one\ntwo\nthree\nfour", true)).toBe("one\nthree\nfour");
  });
  it("takes the changed side when only one changed, including a full clear", () => {
    expect(mergeText(base, base, "", true)).toBe("");
    expect(mergeText(base, "", base, false)).toBe("");
  });
});
