import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { classifyConnectionPin, createConnectionDispatchGate, createDiscoveryCoordinator, selectDiscoveryConnection } from "./active-connection.ts";

describe("discovery connection selection", () => {
  const connections = [{ id: "a" }, { id: "b" }];

  it("uses the current session connection after discovery is superseded", () => {
    assert.equal(selectDiscoveryConnection(connections, "a", "b", true), "b");
  });

  it("does not fall back to another connection when the current session connection is missing", () => {
    assert.equal(selectDiscoveryConnection([{ id: "a" }], "a", "b", true), null);
    assert.equal(selectDiscoveryConnection(connections, "a", null, true), null);
  });

  it("restores the saved connection during initial discovery", () => {
    assert.equal(selectDiscoveryConnection(connections, "a", "b", false), "a");
    assert.equal(selectDiscoveryConnection(connections, "missing", "b", false), "a");
    assert.equal(selectDiscoveryConnection([], "a", "b", false), null);
  });

  it("does not restore a saved connection if the session connection is missing on reload", () => {
    assert.equal(selectDiscoveryConnection([{ id: "a" }], "a", "b", false), null);
  });
});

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

describe("connection dispatch gate", () => {
  it("only lets the current hold reopen connection-dependent dispatch", () => {
    const gate = createConnectionDispatchGate();
    assert.equal(gate.blocked, false);

    const first = gate.hold();
    assert.equal(gate.blocked, true);
    const second = gate.hold();
    assert.equal(gate.release(first), false);
    assert.equal(gate.blocked, true);
    assert.equal(gate.release(second), true);
    assert.equal(gate.blocked, false);
    assert.equal(gate.release(second), false);
  });

  describe("connection discovery coordination", () => {
    it("shares the same in-flight discovery across effect restarts", async () => {
      const coordinator = createDiscoveryCoordinator();
      const result = Promise.withResolvers<void>();
      let runs = 0;
      const discover = async (isCurrent: () => boolean) => {
        runs += 1;
        assert.equal(isCurrent(), true);
        await result.promise;
        assert.equal(isCurrent(), true);
      };
      const first = coordinator.run("session:a", discover);
      const second = coordinator.run("session:a", discover);
      assert.equal(first, second);
      await Promise.resolve();
      assert.equal(runs, 1);
      result.resolve();
      await first;
    });

    it("invalidates old work and does not let its completion clear its successor", async () => {
      const coordinator = createDiscoveryCoordinator();
      const old = Promise.withResolvers<void>();
      const next = Promise.withResolvers<void>();
      let ownsOld = () => true;
      let ownsNext = () => false;
      const first = coordinator.run("session:a", async isCurrent => {
        ownsOld = isCurrent;
        await old.promise;
      });
      await Promise.resolve();
      const second = coordinator.run("session:b", async isCurrent => {
        ownsNext = isCurrent;
        await next.promise;
      });
      await Promise.resolve();
      assert.equal(ownsOld(), false);
      assert.equal(ownsNext(), true);
      old.resolve();
      await first;
      assert.equal(ownsNext(), true);
      assert.equal(coordinator.run("session:b", async () => assert.fail("successor replaced")), second);
      next.resolve();
      await second;
    });

    it("invalidates the current discovery on sign-out", async () => {
      const coordinator = createDiscoveryCoordinator();
      const pending = Promise.withResolvers<void>();
      let isCurrent = () => true;
      const attempt = coordinator.run("session:a", async owns => {
        isCurrent = owns;
        await pending.promise;
      });
      await Promise.resolve();
      coordinator.invalidate();
      assert.equal(isCurrent(), false);
      pending.resolve();
      await attempt;
    });

    it("allows a new attempt after a discovery fails", async () => {
      const coordinator = createDiscoveryCoordinator();
      const failure = new Error("discovery failed");
      const first = coordinator.run("session:a", async () => { throw failure; });
      await assert.rejects(first, error => error === failure);
      let runs = 0;
      await coordinator.run("session:a", async () => { runs += 1; });
      assert.equal(runs, 1);
    });

    it("does not start an operation superseded before its first microtask", async () => {
      const coordinator = createDiscoveryCoordinator();
      let staleStarted = false;
      let successorStarted = false;
      const first = coordinator.run("session:a", async () => { staleStarted = true; });
      const second = coordinator.run("session:b", async () => { successorStarted = true; });
      await Promise.all([first, second]);
      assert.equal(staleStarted, false);
      assert.equal(successorStarted, true);
    });
  });

  it("permanently invalidates in-flight work when a later hold is released", () => {
    const gate = createConnectionDispatchGate();
    assert.equal(typeof gate.capture, "function");
    const before = gate.capture();
    assert.ok(before);
    assert.equal(before(), true);
    const hold = gate.hold();
    assert.equal(before(), false);
    assert.equal(gate.capture(), null);
    assert.equal(gate.release(hold), true);
    assert.equal(before(), false);
    const after = gate.capture();
    assert.ok(after);
    assert.equal(after(), true);
  });

  it("keeps independent holds separate and invalidates earlier captures", () => {
    const gate = createConnectionDispatchGate();
    const before = gate.capture();
    assert.ok(before);
    const first = gate.holdIndependent();
    const second = gate.holdIndependent();
    assert.equal(before(), false);
    assert.equal(gate.capture(), null);
    assert.equal(gate.release(first), true);
    assert.equal(gate.blocked, true);
    assert.equal(gate.release(first), false);
    assert.equal(gate.release(second), true);
    assert.equal(gate.blocked, false);
    assert.equal(before(), false);
    const after = gate.capture();
    assert.ok(after);
    assert.equal(after(), true);
  });
});
