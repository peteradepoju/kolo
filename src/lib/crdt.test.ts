import { describe, expect, it } from "vitest";
import { type DataSet, dominates, makeStamp, mergeData, mergeRec, setFields, slimTombstones, stampAt, stampMs } from "./crdt";

// Two devices, each holding sealed boxes, meeting in the middle.
//
// The tests use stampAt(ms, device) rather than makeStamp, because makeStamp carries a clock that
// only ever moves forwards — which is the point of it, but not something a test can wind back.

const stampAt_ = (device: string, ms: number) => stampAt(ms, device);

const rec = (id: string, fields: Record<string, unknown>, stamp: string) => setFields(undefined, id, fields, stamp);

describe("merging two devices", () => {
  it("keeps the newer value of each field", () => {
    const a = rec("1", { box: "old-box" }, stampAt_("aaaaa", 1000));
    const b = rec("1", { box: "new-box" }, stampAt_("bbbbb", 2000));
    expect(mergeRec(a, b).f.box).toBe("new-box");
    expect(mergeRec(b, a).f.box).toBe("new-box");
  });

  it("returns the record it was given when nothing new arrived, so callers can skip the write", () => {
    const a = rec("1", { box: "x" }, stampAt_("aaaaa", 2000));
    const older = rec("1", { box: "y" }, stampAt_("bbbbb", 1000));
    expect(mergeRec(a, older)).toBe(a);
  });

  it("never lets an older copy undo a delete", () => {
    const deleted = setFields(rec("1", { box: "x" }, stampAt_("aaaaa", 1000)), "1", { deleted: true }, stampAt_("aaaaa", 3000));
    const stale = rec("1", { box: "x" }, stampAt_("bbbbb", 2000));
    expect(mergeRec(deleted, stale).f.deleted).toBe(true);
  });

  it("merges whole collections and says what changed", () => {
    const mine: DataSet = { items: { a: rec("a", { box: "1" }, stampAt_("aaaaa", 1000)) } };
    const theirs: DataSet = {
      items: {
        a: rec("a", { box: "2" }, stampAt_("bbbbb", 5000)),
        b: rec("b", { box: "3" }, stampAt_("bbbbb", 5000)),
      },
    };
    const { data, changed } = mergeData(mine, theirs);
    expect(data.items.a.f.box).toBe("2");
    expect(data.items.b.f.box).toBe("3");
    expect(changed).toHaveLength(2);
    expect(mergeData(data, theirs).changed).toHaveLength(0);
  });

  it("knows when one copy already holds everything in the other", () => {
    const mine: DataSet = { items: { a: rec("a", { box: "2" }, stampAt_("aaaaa", 5000)) } };
    const theirs: DataSet = { items: { a: rec("a", { box: "1" }, stampAt_("bbbbb", 1000)) } };
    expect(dominates(mine, theirs)).toBe(true);
    expect(dominates(theirs, mine)).toBe(false);
  });

  it("slims an old tombstone down to the fact of the delete", () => {
    const now = Date.now();
    const deleted = setFields(rec("1", { box: "big ciphertext" }, stampAt_("aaaaa", now - 90 * 86400_000)), "1", { deleted: true }, stampAt_("aaaaa", now - 90 * 86400_000));
    const slim = slimTombstones({ items: { "1": deleted } }, 30 * 86400_000, now);
    expect(Object.keys(slim.items["1"].f)).toEqual(["deleted"]);
    // And it still wins against a copy that never heard about the delete.
    const stale = rec("1", { box: "big ciphertext" }, stampAt_("bbbbb", now - 80 * 86400_000));
    expect(mergeRec(slim.items["1"], stale).f.deleted).toBe(true);
  });

  it("writes a stamp that sorts by time", () => {
    const early = stampAt_("aaaaa", 1000), late = stampAt_("aaaaa", 2000);
    expect(early < late).toBe(true);
    expect(stampMs(late)).toBe(2000);
  });

  it("only ever moves its own clock forwards, even if the computer's goes back", () => {
    const first = makeStamp("aaaaa", 5_000_000_000_000);
    const second = makeStamp("aaaaa", 1_000);
    expect(second > first).toBe(true);
  });
});
