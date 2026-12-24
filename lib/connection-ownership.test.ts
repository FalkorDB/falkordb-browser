import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { setActiveConnectionIdGlobal } from "./active-connection.ts";
import captureActiveConnection, { captureClearedConnection } from "./connection-ownership.ts";

describe("captureActiveConnection", () => {
  it("stays current while the connection stays active", () => {
    setActiveConnectionIdGlobal("a");
    const isCurrent = captureActiveConnection();
    setActiveConnectionIdGlobal("a");
    assert.equal(isCurrent(), true);
  });

  it("ends on a switch, even one that returns to the same id", () => {
    setActiveConnectionIdGlobal("a");
    const isCurrent = captureActiveConnection();
    setActiveConnectionIdGlobal("b");
    assert.equal(isCurrent(), false);
    setActiveConnectionIdGlobal("a");
    assert.equal(isCurrent(), false);
  });

  it("ends when the connection is cleared", () => {
    setActiveConnectionIdGlobal("a");
    const isCurrent = captureActiveConnection();
    setActiveConnectionIdGlobal(null);
    assert.equal(isCurrent(), false);
  });
});

describe("captureClearedConnection", () => {
  it("recognizes the original connection being cleared once", () => {
    setActiveConnectionIdGlobal("a");
    const wasCleared = captureClearedConnection();
    assert.equal(wasCleared(), false);
    setActiveConnectionIdGlobal(null);
    assert.equal(wasCleared(), true);
  });

  it("rejects a connection switch, a restored session, and a later clear", () => {
    setActiveConnectionIdGlobal("a");
    const wasCleared = captureClearedConnection();
    setActiveConnectionIdGlobal("b");
    assert.equal(wasCleared(), false);
    setActiveConnectionIdGlobal(null);
    assert.equal(wasCleared(), false);
    setActiveConnectionIdGlobal("a");
    assert.equal(wasCleared(), false);
    setActiveConnectionIdGlobal(null);
    assert.equal(wasCleared(), false);
  });

  it("does not claim ownership when no connection was active initially", () => {
    setActiveConnectionIdGlobal(null);
    const wasCleared = captureClearedConnection();
    assert.equal(wasCleared(), false);
    setActiveConnectionIdGlobal("a");
    setActiveConnectionIdGlobal(null);
    assert.equal(wasCleared(), false);
  });
});
