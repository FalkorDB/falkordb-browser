import { beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { classifyConnectionPin, getConnectionEpoch, isPinAwaitingCommit, setActiveConnectionIdGlobal } from "./active-connection.ts";

describe("connection discovery pinning", () => {
  for (const [current, session, target, expected] of [
    ["a", "a", "a", "already-pinned"],
    ["a", "b", "a", "already-pinned"],
    [null, "a", "a", "same-session-bootstrap"],
    [null, "a", "b", "changed"],
    [null, null, "a", "changed"],
    [null, undefined, "a", "changed"],
    ["a", "a", "b", "changed"],
    ["a", "b", "b", "changed"],
  ] as const) {
    it(`classifies ${String(current)} / ${String(session)} -> ${target} as ${expected}`, () => {
      assert.equal(classifyConnectionPin(current, session, target), expected);
    });
  }
});

describe("a pin waiting for its React commit", () => {
  const pin = (id: string) => {
    setActiveConnectionIdGlobal(id);
    return { id, epoch: getConnectionEpoch() };
  };
  beforeEach(() => setActiveConnectionIdGlobal(null));

  it("is waiting while an older render still names no connection or another one", () => {
    const pinned = pin("a");
    assert.equal(isPinAwaitingCommit(pinned, null), true);
    assert.equal(isPinAwaitingCommit(pinned, "b"), true);
  });

  it("is settled once React commits the pinned id", () => {
    assert.equal(isPinAwaitingCommit(pin("a"), "a"), false);
  });

  it("is not waiting when nothing was pinned", () => {
    assert.equal(isPinAwaitingCommit(null, null), false);
  });

  it("is dropped by a rollback", () => {
    const pinned = pin("a");
    setActiveConnectionIdGlobal(null);
    assert.equal(isPinAwaitingCommit(pinned, null), false);
  });

  it("is dropped by a later switch, even one that returns to the same id", () => {
    const pinned = pin("a");
    pin("b");
    assert.equal(isPinAwaitingCommit(pinned, null), false);
    pin("a");
    assert.equal(isPinAwaitingCommit(pinned, null), false);
  });
});
