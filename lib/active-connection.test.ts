import test from "node:test";
import assert from "node:assert/strict";
import { decideDiscoveryPin, getActiveConnectionIdGlobal, getConnectionEpoch, releaseDiscoveryPinOwner, setActiveConnectionIdGlobal } from "./active-connection.ts";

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

test("an older failed pin cannot erase a newer owner; its own failure permits retry", () => {
  const older = { id: "a", epoch: 2, switchTicket: 1 };
  const newer = { ...older };
  assert.equal(releaseDiscoveryPinOwner(newer, older), newer);
  assert.equal(releaseDiscoveryPinOwner(newer, newer), null);
  assert.equal(releaseDiscoveryPinOwner(null, older), null);
  assert.deepEqual(decideDiscoveryPin({
    currentId: "a", sessionId: "a", targetId: "a", epoch: 2, switchTicket: 1,
    owner: releaseDiscoveryPinOwner(newer, newer),
  }), { invalidate: true, bootstrap: "clear" });
});

test("an older failure that unpins invalidates the newer owner by epoch before retry", () => {
  setActiveConnectionIdGlobal(null);
  setActiveConnectionIdGlobal("a");
  const epoch = getConnectionEpoch();
  const older = { id: "a", epoch, switchTicket: 0 };
  const newer = { ...older };
  const survivingOwner = releaseDiscoveryPinOwner(newer, older);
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
  assert.equal(getActiveConnectionIdGlobal(), "a");
  const original = getConnectionEpoch();
  setActiveConnectionIdGlobal("a");
  assert.equal(getConnectionEpoch(), original);
  setActiveConnectionIdGlobal("b");
  const switched = getConnectionEpoch();
  assert.equal(switched, original + 1);
  setActiveConnectionIdGlobal("a");
  assert.equal(getConnectionEpoch(), switched + 1);
  setActiveConnectionIdGlobal(null);
  assert.equal(getActiveConnectionIdGlobal(), null);
});
