import test from "node:test";
import assert from "node:assert/strict";
import { claimDiscoveryPin, decideDiscoveryPin, getConnectionEpoch, setActiveConnectionIdGlobal, settleDiscoveryPin } from "./active-connection.ts";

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

const pin = { id: "a", epoch: 2, switchTicket: 1 };

test("a newer failed repeat pin waits for an older pending pin that then succeeds", () => {
  const older = claimDiscoveryPin(null, false, pin);
  const newer = claimDiscoveryPin(older, true, pin);
  assert.equal(newer, older);
  assert.deepEqual(settleDiscoveryPin(newer, newer, false), { owner: newer, rollback: false });
  assert.deepEqual(settleDiscoveryPin(newer, older, true), { owner: newer, rollback: false });
  assert.deepEqual(decideDiscoveryPin({
    currentId: "a", sessionId: "a", targetId: "a", epoch: 2, switchTicket: 1, owner: newer,
  }), { invalidate: false, bootstrap: "preserve" });
});

test("an older failed pin cannot undo a newer pending repeat; the last failure rolls back for a fresh retry", () => {
  const older = claimDiscoveryPin(null, false, pin);
  const newer = claimDiscoveryPin(older, true, pin);
  assert.deepEqual(settleDiscoveryPin(newer, older, false), { owner: newer, rollback: false });
  assert.deepEqual(settleDiscoveryPin(newer, newer, false), { owner: null, rollback: true });
  assert.deepEqual(decideDiscoveryPin({
    currentId: "a", sessionId: "a", targetId: "a", epoch: 2, switchTicket: 1, owner: null,
  }), { invalidate: true, bootstrap: "clear" });
});

test("a repeat failing after an adopted pin does not roll back", () => {
  const older = claimDiscoveryPin(null, false, pin);
  const newer = claimDiscoveryPin(older, true, pin);
  assert.deepEqual(settleDiscoveryPin(newer, older, true), { owner: newer, rollback: false });
  assert.deepEqual(settleDiscoveryPin(newer, newer, false), { owner: newer, rollback: false });
});

test("a superseded pin never rolls back or releases its successor", () => {
  const older = claimDiscoveryPin(null, false, pin);
  const successor = claimDiscoveryPin(older, false, { ...pin, id: "b" });
  assert.notEqual(successor, older);
  assert.deepEqual(successor, { ...pin, id: "b", pending: 1, adopted: false });
  assert.deepEqual(settleDiscoveryPin(successor, older, false), { owner: successor, rollback: false });
  assert.deepEqual(settleDiscoveryPin(null, claimDiscoveryPin(null, true, pin), false), { owner: null, rollback: false });
});

test("an unpin invalidates a surviving discovery owner by epoch before retry", () => {
  setActiveConnectionIdGlobal(null);
  setActiveConnectionIdGlobal("a");
  const owner = claimDiscoveryPin(null, false, { id: "a", epoch: getConnectionEpoch(), switchTicket: 0 });
  const survivingOwner = settleDiscoveryPin(owner, claimDiscoveryPin(owner, true, owner), false).owner;
  setActiveConnectionIdGlobal(null);
  setActiveConnectionIdGlobal("a");
  assert.deepEqual(decideDiscoveryPin({
    currentId: "a", sessionId: "a", targetId: "a", epoch: getConnectionEpoch(),
    switchTicket: 0, owner: survivingOwner,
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
