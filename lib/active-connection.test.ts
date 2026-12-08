import test, { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  classifyConnectionPin, decideDiscoveryPin, getConnectionEpoch, setActiveConnectionIdGlobal, settleDiscoveryPin, startDiscoveryPin,
  type DiscoveryPins,
} from "./active-connection.ts";

test("repeated owned pin keeps the pending reset marker without invalidating graph reads", () => {
  const owner = { id: "b", epoch: 0, switchTicket: 0 };
  assert.deepEqual(decideDiscoveryPin({
    currentId: "b", sessionId: "a", targetId: "b", epoch: 0, switchTicket: 0, owner,
  }), { invalidate: false, bootstrap: "preserve" });
});

test("changed bootstrap followed by a repeat keeps its required reset", () => {
  const first = decideDiscoveryPin({
    currentId: null, sessionId: "a", targetId: "b", epoch: 0, switchTicket: 0, owner: null,
  });
  assert.deepEqual(first, { invalidate: true, bootstrap: "clear" });
  const repeat = decideDiscoveryPin({
    currentId: "b", sessionId: "a", targetId: "b", epoch: 0, switchTicket: 0,
    owner: { id: "b", epoch: 0, switchTicket: 0 },
  });
  assert.deepEqual(repeat, { invalidate: false, bootstrap: "preserve" });
});

test("same-session bootstrap repeat preserves rather than recreates its marker", () => {
  const first = decideDiscoveryPin({
    currentId: null, sessionId: "a", targetId: "a", epoch: 0, switchTicket: 0, owner: null,
  });
  assert.deepEqual(first, { invalidate: false, bootstrap: "set" });
  const repeat = decideDiscoveryPin({
    currentId: "a", sessionId: "a", targetId: "a", epoch: 0, switchTicket: 0,
    owner: { id: "a", epoch: 0, switchTicket: 0 },
  });
  assert.deepEqual(repeat, { invalidate: false, bootstrap: "preserve" });
});

test("only the original same-session bootstrap can create a reset-skip marker", () => {
  const base = { epoch: 0, switchTicket: 0, owner: null };
  assert.deepEqual(decideDiscoveryPin({ ...base, currentId: null, sessionId: "a", targetId: "a" }),
    { invalidate: false, bootstrap: "set" });
  assert.deepEqual(decideDiscoveryPin({ ...base, currentId: null, sessionId: "a", targetId: "b" }),
    { invalidate: true, bootstrap: "clear" });
  assert.deepEqual(decideDiscoveryPin({ ...base, currentId: "b", sessionId: "b", targetId: "b" }),
    { invalidate: true, bootstrap: "clear" });
});

test("switch tickets, epoch changes and different targets invalidate old discovery ownership", () => {
  const owner = { id: "a", epoch: 4, switchTicket: 7 };
  const base = { currentId: "a", sessionId: "a", targetId: "a", epoch: 4, switchTicket: 7, owner };
  for (const change of [{ epoch: 6 }, { switchTicket: 8 }, { currentId: "b" }, { targetId: "b" }]) {
    assert.deepEqual(decideDiscoveryPin({ ...base, ...change }), { invalidate: true, bootstrap: "clear" });
  }
});

const fresh = (): DiscoveryPins => ({ owner: null, pending: 0, session: null });
const pinA = { id: "a", epoch: 3, switchTicket: 1 };
// After A, discovery pins B: A→B bumps the epoch.
const pinB = { id: "b", epoch: 4, switchTicket: 1 };

test("a repeat that fails first does not unpin an older pin that then succeeds", () => {
  const pins = fresh();
  startDiscoveryPin(pins, pinA);
  startDiscoveryPin(pins, pinA);
  assert.equal(settleDiscoveryPin(pins, pins, null, pinA), undefined);
  assert.equal(settleDiscoveryPin(pins, pins, "a", pinA), undefined);
  assert.deepEqual(decideDiscoveryPin({
    currentId: "a", sessionId: "a", targetId: "a", epoch: 3, switchTicket: 1, owner: pins.owner,
  }), { invalidate: false, bootstrap: "preserve" });
});

test("an older failure waits for a pending repeat; when every update fails it unpins for a fresh retry", () => {
  const pins = fresh();
  startDiscoveryPin(pins, pinA);
  startDiscoveryPin(pins, pinA);
  assert.equal(settleDiscoveryPin(pins, pins, null, pinA), undefined);
  assert.equal(settleDiscoveryPin(pins, pins, null, pinA), null);
  assert.equal(pins.owner, null);
  assert.deepEqual(decideDiscoveryPin({
    currentId: "a", sessionId: "a", targetId: "a", epoch: 3, switchTicket: 1, owner: pins.owner,
  }), { invalidate: true, bootstrap: "clear" });
});

test("a lone failed pin unpins, or follows the connection a declining session still names", () => {
  for (const [reported, target] of [[null, null], ["s", "s"]] as const) {
    const pins = fresh();
    startDiscoveryPin(pins, pinB);
    assert.equal(settleDiscoveryPin(pins, pins, reported, pinB), target);
  }
});

test("a different-target pin that fails first hands the id to an older pin that then succeeds", () => {
  const pins = fresh();
  startDiscoveryPin(pins, pinA);
  startDiscoveryPin(pins, pinB);
  assert.equal(settleDiscoveryPin(pins, pins, null, pinB), undefined);
  assert.equal(settleDiscoveryPin(pins, pins, "a", pinB), "a");
  assert.deepEqual(pins.owner, { id: "a", epoch: 5, switchTicket: 1 });
});

test("a different-target pin failing after an older pin succeeded keeps the adopted connection", () => {
  const pins = fresh();
  startDiscoveryPin(pins, pinA);
  startDiscoveryPin(pins, pinB);
  assert.equal(settleDiscoveryPin(pins, pins, "a", pinB), undefined);
  assert.equal(settleDiscoveryPin(pins, pins, null, pinB), "a");
});

test("an older success followed by a declined response follows the session the decline names", () => {
  const pins = fresh();
  startDiscoveryPin(pins, pinB);
  startDiscoveryPin(pins, pinB);
  assert.equal(settleDiscoveryPin(pins, pins, "b", pinB), undefined);
  assert.equal(settleDiscoveryPin(pins, pins, "a", pinB), "a");
  assert.deepEqual(pins.owner, { id: "a", epoch: 5, switchTicket: 1 });
});

test("an older success followed by an update that returned no session keeps the pin", () => {
  const pins = fresh();
  startDiscoveryPin(pins, pinB);
  startDiscoveryPin(pins, pinB);
  assert.equal(settleDiscoveryPin(pins, pins, "b", pinB), undefined);
  assert.equal(settleDiscoveryPin(pins, pins, null, pinB), undefined);
});

test("a manual switch during the update keeps the id the switch set", () => {
  for (const now of [{ id: "m", epoch: 5, switchTicket: 2 }, { id: "b", epoch: 4, switchTicket: 2 }]) {
    const pins = fresh();
    startDiscoveryPin(pins, pinB);
    assert.equal(settleDiscoveryPin(pins, pins, null, now), undefined);
  }
});

test("pins replaced by a sign-out ignore late settles", () => {
  const stale = fresh();
  startDiscoveryPin(stale, pinA);
  const current = fresh();
  startDiscoveryPin(current, pinA);
  assert.equal(settleDiscoveryPin(current, stale, null, pinA), undefined);
  assert.equal(stale.pending, 1);
  assert.equal(current.pending, 1);
});

test("a new batch forgets the session the previous one reported", () => {
  const pins = fresh();
  startDiscoveryPin(pins, pinA);
  assert.equal(settleDiscoveryPin(pins, pins, "a", pinA), undefined);
  startDiscoveryPin(pins, pinA);
  assert.equal(settleDiscoveryPin(pins, pins, null, pinA), null);
});

test("an unpin invalidates a surviving discovery owner by epoch before retry", () => {
  setActiveConnectionIdGlobal(null);
  setActiveConnectionIdGlobal("a");
  const pins = fresh();
  startDiscoveryPin(pins, { id: "a", epoch: getConnectionEpoch(), switchTicket: 0 });
  setActiveConnectionIdGlobal(null);
  setActiveConnectionIdGlobal("a");
  assert.deepEqual(decideDiscoveryPin({
    currentId: "a", sessionId: "a", targetId: "a", epoch: getConnectionEpoch(),
    switchTicket: 0, owner: pins.owner,
  }), { invalidate: true, bootstrap: "clear" });
  setActiveConnectionIdGlobal(null);
});

test("connection epochs invalidate a switch and a rollback to the original connection", () => {
  setActiveConnectionIdGlobal(null);
  setActiveConnectionIdGlobal("a");
  const original = getConnectionEpoch();
  setActiveConnectionIdGlobal("a");
  assert.equal(getConnectionEpoch(), original);
  setActiveConnectionIdGlobal("b");
  const switched = getConnectionEpoch();
  assert.equal(switched, original + 1);
  setActiveConnectionIdGlobal("a");
  assert.equal(getConnectionEpoch(), switched + 1);
  setActiveConnectionIdGlobal(null);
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
  ] as const) {
    it(`classifies ${String(current)} / ${String(session)} -> ${target} as ${expected}`, () => {
      assert.equal(classifyConnectionPin(current, session, target), expected);
    });
  }
});
