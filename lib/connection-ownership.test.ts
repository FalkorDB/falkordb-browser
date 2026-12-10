import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { setActiveConnectionIdGlobal } from "./active-connection.ts";
import captureActiveConnection from "./connection-ownership.ts";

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

  it("stays current when the session's own connection is established after capture", () => {
    setActiveConnectionIdGlobal(null);
    const isCurrent = captureActiveConnection("a");
    assert.equal(isCurrent(), true);
    setActiveConnectionIdGlobal("a");
    assert.equal(isCurrent(), true);
  });

  it("ends when a different connection is established after capture", () => {
    setActiveConnectionIdGlobal(null);
    const isCurrent = captureActiveConnection("a");
    setActiveConnectionIdGlobal("b");
    assert.equal(isCurrent(), false);
  });

  it("ends when any connection is established after capture with no session connection", () => {
    setActiveConnectionIdGlobal(null);
    const isCurrent = captureActiveConnection(null);
    setActiveConnectionIdGlobal("a");
    assert.equal(isCurrent(), false);
  });

  it("prefers the established connection over a lagging session connection", () => {
    setActiveConnectionIdGlobal("b");
    const isCurrent = captureActiveConnection("a");
    assert.equal(isCurrent(), true);
  });
});
