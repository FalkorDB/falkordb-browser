import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  captureActiveConnection,
  getActiveConnectionIdGlobal,
  getConnectionEpoch,
  setActiveConnectionIdGlobal,
} from "./active-connection.ts";

describe("active connection", () => {
  it("establishes the first connection without bumping the epoch", () => {
    const epoch = getConnectionEpoch();
    setActiveConnectionIdGlobal("a");
    assert.equal(getActiveConnectionIdGlobal(), "a");
    assert.equal(getConnectionEpoch(), epoch);
  });

  it("bumps the epoch only when the id actually changes", () => {
    setActiveConnectionIdGlobal("a");
    const epoch = getConnectionEpoch();
    setActiveConnectionIdGlobal("a");
    assert.equal(getConnectionEpoch(), epoch);
    setActiveConnectionIdGlobal("b");
    assert.equal(getConnectionEpoch(), epoch + 1);
  });

  it("keeps a capture current while the connection stays active", () => {
    setActiveConnectionIdGlobal("a");
    const isCurrent = captureActiveConnection();
    setActiveConnectionIdGlobal("a");
    assert.equal(isCurrent(), true);
  });

  it("ends a capture on a switch, even one that returns to the same id", () => {
    setActiveConnectionIdGlobal("a");
    const isCurrent = captureActiveConnection();
    setActiveConnectionIdGlobal("b");
    assert.equal(isCurrent(), false);
    setActiveConnectionIdGlobal("a");
    assert.equal(isCurrent(), false);
  });

  it("ends a capture when the connection is cleared", () => {
    setActiveConnectionIdGlobal("a");
    const isCurrent = captureActiveConnection();
    setActiveConnectionIdGlobal(null);
    assert.equal(isCurrent(), false);
  });
});
