import test, { beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import * as activeConnection from "./active-connection.ts";
import { classifyConnectionPin, decideDiscoveryPin, getActiveConnectionIdGlobal, getConnectionEpoch, isPinAwaitingCommit, releaseDiscoveryPinOwner, setActiveConnectionIdGlobal } from "./active-connection.ts";
import switchSessionConnection, { ConnectionSwitchRejectedError, createConnectionList, createConnectionUpdateCoordinator } from "./connection-switch.ts";

test("the connection menu does not mark a replacement active while removal blocks graph reads", () => {
  const resolve = Reflect.get(activeConnection, "displayedActiveConnection");
  assert.equal(typeof resolve, "function");
  const connections = [{ id: "a" }, { id: "b" }];
  assert.equal(resolve(connections, null, "removed", null), null);
  assert.equal(resolve(connections, "b", "b", 1), connections[1]);
  assert.equal(resolve(connections, null, "a", 1), connections[0]);
  assert.equal(resolve(connections, null, "missing", 1), connections[0]);
  assert.equal(resolve([], null, null, 1), null);
});

test("the connection menu does not mark a different connection when the active one is missing", () => {
  const connections = [{ id: "a" }, { id: "b" }];
  assert.equal(activeConnection.displayedActiveConnection(connections, "missing", "missing", 1), null);
  assert.equal(activeConnection.displayedActiveConnection(connections, null, "missing", 1), null);
  assert.equal(activeConnection.displayedActiveConnection(connections, null, null, 1), null);
});

test("a same-connection bootstrap reuses only its still-current pending graph list", () => {
  const reuse = Reflect.get(activeConnection, "shouldReuseBootstrapGraphList");
  assert.equal(typeof reuse, "function");
  let current = true;
  const isCurrent = () => current;
  const bootstrap = { id: "a", epoch: 1, isCurrent };
  assert.equal(reuse(null, "a", 1, isCurrent, true), false);
  assert.equal(reuse(bootstrap, "b", 1, isCurrent, true), false);
  assert.equal(reuse(bootstrap, "a", 2, isCurrent, true), false);
  assert.equal(reuse(bootstrap, "a", 1, null, true), false);
  assert.equal(reuse(bootstrap, "a", 1, isCurrent, false), false);
  assert.equal(reuse(bootstrap, "a", 1, isCurrent, true), true);
  current = false;
  assert.equal(reuse(bootstrap, "a", 1, isCurrent, true), false);
});

test("connection work belongs to the authenticated identity even while session status is loading", () => {
  assert.equal(activeConnection.isCurrentConnectionSession("a", "a", "authenticated"), true);
  assert.equal(activeConnection.isCurrentConnectionSession("a", "a", "loading"), true);
  assert.equal(activeConnection.isCurrentConnectionSession("a", "a", "unauthenticated"), false);
  assert.equal(activeConnection.isCurrentConnectionSession("a", "b", "authenticated"), false);
  assert.equal(activeConnection.isCurrentConnectionSession("a", undefined, "loading"), false);
});

test("reload guidance covers a held update during loading and disappears on settlement or sign-out", () => {
  assert.equal(typeof activeConnection.shouldShowConnectionUpdateWait, "function");
  assert.equal(activeConnection.shouldShowConnectionUpdateWait("loading", true, false, "a", "a"), true);
  assert.equal(activeConnection.shouldShowConnectionUpdateWait("authenticated", true, false, "a", "a"), true);
  assert.equal(activeConnection.shouldShowConnectionUpdateWait("loading", false, false, "a", "a"), false);
  assert.equal(activeConnection.shouldShowConnectionUpdateWait("unauthenticated", true, true, "a", "a"), false);
  assert.equal(activeConnection.shouldShowConnectionUpdateWait("authenticated", true, true, "a", "a"), true);
  assert.equal(activeConnection.shouldShowConnectionUpdateWait("authenticated", true, true, "a", "b"), false);
  assert.equal(activeConnection.shouldShowConnectionUpdateWait("loading", true, false, "a", "b"), false);
  assert.equal(activeConnection.shouldShowConnectionUpdateWait("loading", true, false, "a", undefined), false);
});

for (const loseOwner of [false, true]) {
  test(`held updates prevent discovery publication and ${loseOwner ? "do not resume a stale owner" : "resume the current owner"}`, async () => {
    assert.equal(typeof activeConnection.waitForCurrentConnectionUpdate, "function");
    const updates = createConnectionUpdateCoordinator();
    const discovery = activeConnection.createDiscoveryCoordinator();
    const response = Promise.withResolvers<unknown>();
    const scope = { authCycle: 1, switchTicket: 1, epoch: 1 };
    const first = updates.select("a", scope, () => response.promise);
    updates.invalidate();
    const notices: boolean[] = [];
    const published: string[] = [];
    let updateCount = 1;
    const attempt = discovery.run("session-b", async isCurrent => {
      if (!await activeConnection.waitForCurrentConnectionUpdate(
        () => updates.waitForIdle(),
        isCurrent,
        waiting => notices.push(waiting),
      )) return;
      published.push("session-b");
      await updates.select("b", { ...scope, authCycle: 2 }, async () => {
        updateCount += 1;
        return { activeConnectionId: "b", connectionUpdateAccepted: true };
      });
    });
    await Promise.resolve();
    assert.deepEqual(notices, [true]);
    assert.deepEqual(published, []);
    assert.equal(updateCount, 1);
    await assert.rejects(updates.select("b", { ...scope, authCycle: 2 }, async () => null), /already in progress/);
    if (loseOwner) {
      discovery.invalidate();
      assert.equal(activeConnection.shouldShowConnectionUpdateWait("authenticated", true, true, "session-b", "session-c"), false);
    }
    response.resolve({ activeConnectionId: "a", connectionUpdateAccepted: true });
    await Promise.all([first, attempt]);
    assert.deepEqual(published, loseOwner ? [] : ["session-b"]);
    assert.deepEqual(notices, loseOwner ? [true] : [true, false]);
    assert.equal(updateCount, loseOwner ? 1 : 2);
    assert.equal(updates.pending, false);
  });
}

test("a discovery that already lost ownership cannot show a wait notice", async () => {
  const notices: boolean[] = [];
  let waited = false;
  assert.equal(await activeConnection.waitForCurrentConnectionUpdate(
    async () => { waited = true; },
    () => false,
    waiting => notices.push(waiting),
  ), false);
  assert.equal(waited, false);
  assert.deepEqual(notices, []);
});

test("a failed wait clears the current owner's notice and surfaces its error", async () => {
  const notices: boolean[] = [];
  const failure = new Error("wait failed");
  await assert.rejects(activeConnection.waitForCurrentConnectionUpdate(
    async () => { throw failure; },
    () => true,
    waiting => notices.push(waiting),
  ), error => error === failure);
  assert.deepEqual(notices, [true, false]);
});

test("a completed failed discovery is not restarted by a loading/authenticated transition", () => {
  assert.equal(activeConnection.shouldStartDiscovery(false, false, false, false), true);
  assert.equal(activeConnection.shouldStartDiscovery(false, true, true, false), true);
  assert.equal(activeConnection.shouldStartDiscovery(false, false, true, false), false);
  assert.equal(activeConnection.shouldStartDiscovery(true, false, false, false), false);
  assert.equal(activeConnection.shouldStartDiscovery(false, false, false, true), false);
});

test("a failed discovery can be retried explicitly without overlapping another operation", () => {
  const attempted = { current: true };
  assert.equal(activeConnection.requestDiscoveryRetry(attempted, false, true, false), false);
  assert.equal(activeConnection.requestDiscoveryRetry(attempted, false, false, true), false);
  assert.equal(activeConnection.requestDiscoveryRetry(attempted, true, false, false), false);
  assert.equal(attempted.current, true);
  assert.equal(activeConnection.requestDiscoveryRetry(attempted, false, false, false), true);
  assert.equal(attempted.current, false);
  assert.equal(activeConnection.shouldStartDiscovery(false, false, attempted.current, false), true);
  assert.equal(activeConnection.requestDiscoveryRetry(attempted, false, false, false), false);
});

test("failed list discovery stays incomplete until an explicit, current-owner retry succeeds", async () => {
  const coordinator = activeConnection.createDiscoveryCoordinator();
  const attempted = { current: false };
  const list = createConnectionList<{ id: string }>(() => {});
  const retryResponse = Promise.withResolvers<Array<{ id: string }>>();
  let running = false;
  let loads = 0;
  const discover = async (load: () => Promise<Array<{ id: string }>>) => {
    if (!activeConnection.shouldStartDiscovery(false, running, attempted.current, false)) return;
    attempted.current = true;
    running = true;
    try {
      await coordinator.run("owner", async isCurrent => {
        loads += 1;
        const connections = await load();
        if (isCurrent()) list.replace(connections);
      });
    } finally {
      running = false;
    }
  };
  await assert.rejects(discover(async () => { throw new Error("offline"); }), /offline/);
  list.add({ id: "new" });
  assert.equal(list.removalMode("new"), null);
  await discover(async () => { throw new Error("must not retry automatically"); });
  assert.equal(loads, 1);
  assert.equal(activeConnection.requestDiscoveryRetry(attempted, false, running, false), true);
  const retry = discover(() => retryResponse.promise);
  await Promise.resolve();
  assert.equal(activeConnection.requestDiscoveryRetry(attempted, false, running, false), false);
  retryResponse.resolve([{ id: "old" }, { id: "new" }]);
  await retry;
  assert.equal(loads, 2);
  assert.equal(list.removalMode("new"), "connection");
});

test("a stale explicit discovery retry cannot make an incomplete list complete", async () => {
  const coordinator = activeConnection.createDiscoveryCoordinator();
  const list = createConnectionList<{ id: string }>(() => {});
  const response = Promise.withResolvers<Array<{ id: string }>>();
  const attempt = coordinator.run("owner", async isCurrent => {
    const connections = await response.promise;
    if (isCurrent()) list.replace(connections);
  });
  await Promise.resolve();
  coordinator.invalidate();
  response.resolve([{ id: "old" }]);
  await attempt;
  list.add({ id: "new" });
  assert.equal(list.removalMode("new"), null);
});

test("a removed connection clears its graph while a failed same-session bootstrap preserves it", () => {
  assert.equal(typeof activeConnection.shouldResetConnectionGraph, "function");
  assert.equal(activeConnection.shouldResetConnectionGraph(null, "a", false), false);
  assert.equal(activeConnection.shouldResetConnectionGraph("a", "a", false), false);
  assert.equal(activeConnection.shouldResetConnectionGraph("a", null, false), false);
  assert.equal(activeConnection.shouldResetConnectionGraph("a", null, true), true);
  assert.equal(activeConnection.shouldResetConnectionGraph("a", "b", false), true);
  assert.equal(activeConnection.shouldResetConnectionGraph("a", "a", true), true);
  assert.equal(activeConnection.shouldResetConnectionGraph(null, null, true), false);
});

test("clearing a removed graph cannot release a pending replacement switch", () => {
  assert.equal(typeof activeConnection.shouldReleaseConnectionSwitchAfterGraphReset, "function");
  assert.equal(activeConnection.shouldReleaseConnectionSwitchAfterGraphReset(null, 1), false);
  assert.equal(activeConnection.shouldReleaseConnectionSwitchAfterGraphReset(null, 0), true);
  assert.equal(activeConnection.shouldReleaseConnectionSwitchAfterGraphReset("b", 1), true);
});

test("removing the active connection blocks old graph reads until a replacement is confirmed", () => {
  assert.equal(typeof activeConnection.createConnectionGraphReadGate, "function");
  const gate = activeConnection.createConnectionGraphReadGate();
  const original = gate.capture();
  assert.notEqual(original, null);
  gate.release();
  assert.equal(gate.isCurrent(original), true);
  gate.block();
  assert.equal(gate.capture(), null);
  assert.equal(gate.isCurrent(null), false);
  assert.equal(gate.isCurrent(original), false);
  gate.release();
  const replacement = gate.capture();
  assert.notEqual(replacement, null);
  assert.equal(gate.isCurrent(replacement), true);
  assert.equal(gate.isCurrent(original), false);
});

test("tutorial tabs remain unavailable after active removal until a replacement is confirmed", () => {
  const gate = activeConnection.createConnectionGraphReadGate();
  const ready = () => activeConnection.areGraphTabsReady({
    tutorialOpen: true, graphNamesLoaded: false, timeoutLoaded: true,
    tutorialRecoveryReady: true, graphRead: gate.capture(),
  });
  assert.equal(ready(), true);
  gate.block();
  assert.equal(ready(), false);
  gate.release();
  assert.equal(ready(), true);
});

test("graph tabs require graph names outside tutorial and completed initialization", () => {
  const base = { tutorialOpen: false, graphNamesLoaded: true, timeoutLoaded: true, tutorialRecoveryReady: true, graphRead: 0 };
  assert.equal(activeConnection.areGraphTabsReady(base), true);
  for (const change of [
    { graphNamesLoaded: false }, { timeoutLoaded: false }, { tutorialRecoveryReady: false }, { graphRead: null },
  ]) {
    assert.equal(activeConnection.areGraphTabsReady({ ...base, ...change }), false);
  }
});

test("discovery invalidates old reads without opening a removal block", () => {
  const gate = activeConnection.createConnectionGraphReadGate();
  const read = gate.capture();
  gate.invalidate();
  assert.equal(gate.isCurrent(read), false);
  assert.notEqual(gate.capture(), null);
  gate.block();
  gate.invalidate();
  assert.equal(gate.capture(), null);
});

test("a captured graph session owner checks auth changes before effects run", () => {
  let state: { identity: string | undefined; status: "authenticated" | "loading" | "unauthenticated" } = {
    identity: "user-a", status: "authenticated",
  };
  const isCurrent = activeConnection.captureGraphSessionOwner(() => state);
  assert.equal(isCurrent(), true);
  state = { identity: "user-a", status: "loading" };
  assert.equal(isCurrent(), true);
  state = { identity: "user-b", status: "authenticated" };
  assert.equal(isCurrent(), false);
  state = { identity: "user-a", status: "unauthenticated" };
  assert.equal(isCurrent(), false);
  state = { identity: undefined, status: "loading" };
  assert.equal(activeConnection.captureGraphSessionOwner(() => state)(), false);
  state = { identity: "user-a", status: "unauthenticated" };
  const signedOutRead = activeConnection.captureGraphSessionOwner(() => state);
  state = { identity: "user-a", status: "authenticated" };
  assert.equal(signedOutRead(), false);
});

test("auth ownership reset invalidates reads even when the gate was already open", () => {
  const gate = activeConnection.createConnectionGraphReadGate();
  const read = gate.capture();
  gate.reset();
  assert.equal(gate.isCurrent(read), false);
  assert.notEqual(gate.capture(), null);
  gate.block();
  gate.reset();
  assert.notEqual(gate.capture(), null);
});

test("a late graph-list response cannot repopulate the view after removal", async () => {
  const gate = activeConnection.createConnectionGraphReadGate();
  const response = Promise.withResolvers<string[]>();
  const published: string[][] = [];
  const read = gate.capture();
  const pending = (async () => {
    const graphs = await response.promise;
    if (gate.isCurrent(read)) published.push(graphs);
  })();
  gate.block();
  response.resolve(["old-graph"]);
  await pending;
  assert.equal(published.length, 0);
  assert.equal(gate.capture(), null);
  gate.release();
  const next = gate.capture();
  if (gate.isCurrent(next)) published.push(["replacement-graph"]);
  assert.deepEqual(published, [["replacement-graph"]]);
});

test("a bootstrap rollback before render retains graph ownership for the next selection", () => {
  assert.equal(typeof activeConnection.createConnectionGraphOwner, "function");
  const graphOwner = activeConnection.createConnectionGraphOwner();
  assert.equal(graphOwner.current, null);
  graphOwner.bootstrap("active", "a");
  graphOwner.bootstrap(null, undefined);
  graphOwner.bootstrap(null, null);
  assert.equal(graphOwner.current, null);
  graphOwner.bootstrap(null, "a");
  graphOwner.bootstrap(null, "b");
  assert.equal(graphOwner.current, "a");
  assert.equal(graphOwner.transition(null, false), false);
  assert.equal(graphOwner.transition("b", false), true);
  assert.equal(graphOwner.transition(null, true), true);
  assert.equal(graphOwner.current, null);
  assert.equal(graphOwner.transition("c", false), false);
});

test("initial discovery clears restored state when it selects a different session connection", () => {
  const graphOwner = activeConnection.createConnectionGraphOwner();
  graphOwner.bootstrap(null, "a");
  assert.equal(graphOwner.transition("b", false), true);
});

test("repeated discovery for one authentication cycle shares the whole operation", async () => {
  const coordinator = activeConnection.createDiscoveryCoordinator();
  const response = Promise.withResolvers<string>();
  const published: string[] = [];
  let requests = 0;
  const discover = async (isCurrent: () => boolean) => {
    requests += 1;
    const result = await response.promise;
    if (isCurrent()) published.push(result);
  };
  const first = coordinator.run("session-a", discover);
  const repeated = coordinator.run("session-a", discover);
  assert.strictEqual(first, repeated);
  await Promise.resolve();
  assert.equal(requests, 1);
  response.resolve("connection-a");
  await Promise.all([first, repeated]);
  assert.deepEqual(published, ["connection-a"]);
});

test("sign-out or identity change prevents a pending discovery from publishing", async () => {
  const coordinator = activeConnection.createDiscoveryCoordinator();
  const oldResponse = Promise.withResolvers<string>();
  const published: string[] = [];
  const first = coordinator.run("session-a", async isCurrent => {
    const result = await oldResponse.promise;
    if (isCurrent()) published.push(result);
  });
  await Promise.resolve();
  coordinator.invalidate();
  const next = coordinator.run("session-b", async isCurrent => {
    if (isCurrent()) published.push("connection-b");
  });
  await next;
  oldResponse.resolve("connection-a");
  await first;
  assert.deepEqual(published, ["connection-b"]);
});

test("an invalidated discovery does not start after sign-out", async () => {
  const coordinator = activeConnection.createDiscoveryCoordinator();
  let started = false;
  const pending = coordinator.run("session-a", async () => { started = true; });
  coordinator.invalidate();
  await pending;
  assert.equal(started, false);
});

test("a new identity supersedes a pending discovery without sign-out", async () => {
  const coordinator = activeConnection.createDiscoveryCoordinator();
  const response = Promise.withResolvers<string>();
  const published: string[] = [];
  const old = coordinator.run("session-a", async isCurrent => {
    const result = await response.promise;
    if (isCurrent()) published.push(result);
  });
  await Promise.resolve();
  await coordinator.run("session-b", async isCurrent => {
    if (isCurrent()) published.push("connection-b");
  });
  response.resolve("connection-a");
  await old;
  assert.deepEqual(published, ["connection-b"]);
});

test("a failed discovery can be retried without its cleanup discarding a newer cycle", async () => {
  const coordinator = activeConnection.createDiscoveryCoordinator();
  const oldResponse = Promise.withResolvers<void>();
  const newResponse = Promise.withResolvers<void>();
  const old = coordinator.run("session-a", async () => oldResponse.promise);
  const failure = assert.rejects(old, /discovery failed/);
  await Promise.resolve();
  const next = coordinator.run("session-b", async () => newResponse.promise);
  await Promise.resolve();
  oldResponse.reject(new Error("discovery failed"));
  await failure;
  assert.strictEqual(coordinator.run("session-b", async () => {}), next);
  newResponse.resolve();
  await next;
  let retried = false;
  await coordinator.run("session-b", async () => { retried = true; });
  assert.equal(retried, true);
});

test("repeated owned pin keeps the pending reset marker without invalidating graph reads", () => {
  const owner = { id: "b", epoch: 0, switchTicket: 0, lineage: Symbol() };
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
    owner: { id: "b", epoch: 0, switchTicket: 0, lineage: Symbol() },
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
    owner: { id: "a", epoch: 0, switchTicket: 0, lineage: Symbol() },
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
  const owner = { id: "a", epoch: 4, switchTicket: 7, lineage: Symbol() };
  const base = { currentId: "a", sessionId: "a", targetId: "a", epoch: 4, switchTicket: 7, owner };
  for (const change of [{ epoch: 6 }, { switchTicket: 8 }, { currentId: "b" }, { targetId: "b" }]) {
    assert.deepEqual(decideDiscoveryPin({ ...base, ...change }), { invalidate: true, bootstrap: "clear" });
  }
});

test("an older failed pin cannot erase a newer owner; its own failure permits retry", () => {
  const older = { id: "a", epoch: 2, switchTicket: 1, lineage: Symbol() };
  const newer = { ...older };
  const active = { ...newer };
  assert.deepEqual(releaseDiscoveryPinOwner(newer, older, active), { owner: newer, rollback: false });
  assert.deepEqual(releaseDiscoveryPinOwner(newer, newer, active), { owner: null, rollback: true });
  assert.deepEqual(releaseDiscoveryPinOwner(null, older, active), { owner: null, rollback: false });
  assert.deepEqual(decideDiscoveryPin({
    currentId: "a", sessionId: "a", targetId: "a", epoch: 2, switchTicket: 1,
    owner: releaseDiscoveryPinOwner(newer, newer, active).owner,
  }), { invalidate: true, bootstrap: "clear" });
});

test("a newer failed discovery rolls back even while an older pin is pending", () => {
  const older = { id: "a", epoch: 2, switchTicket: 1, lineage: Symbol() };
  const newer = { ...older };
  const active = { id: "a", epoch: 2, switchTicket: 1 };

  assert.deepEqual(releaseDiscoveryPinOwner(newer, newer, active), { owner: null, rollback: true });
});

test("a declined newer session update can recover after an older response names the connection", async () => {
  const older = { id: "a", epoch: 2, switchTicket: 1, lineage: Symbol() };
  const newer = { ...older };
  const olderSession = Promise.withResolvers<unknown>();
  const olderUpdate = switchSessionConnection(() => olderSession.promise, "a");
  const olderOutcome = olderUpdate.then(() => null, (error: unknown) => error);

  await assert.rejects(
    switchSessionConnection(async () => ({ activeConnectionId: "b" }), "a"),
    ConnectionSwitchRejectedError,
  );
  const result = releaseDiscoveryPinOwner(newer, newer, older);
  assert.deepEqual(result, { owner: null, rollback: true });
  olderSession.resolve({ activeConnectionId: "a", connectionUpdateAccepted: true });
  assert.equal(await olderOutcome, null);
  assert.equal(activeConnection.canRestoreDiscoveryPin(
    { failed: newer, pending: [older], epoch: 3 },
    older,
    { id: null, epoch: 3, switchTicket: 1, status: "authenticated", owner: null },
  ), true);
});

test("failed adoption by every pending update rolls back the pin", async () => {
  const older = { id: "a", epoch: 2, switchTicket: 1, lineage: Symbol() };
  const newer = { ...older };
  await assert.rejects(switchSessionConnection(async () => null, "a"), ConnectionSwitchRejectedError);
  const afterNewer = releaseDiscoveryPinOwner(newer, newer, older);
  assert.deepEqual(afterNewer, { owner: null, rollback: true });
  await assert.rejects(switchSessionConnection(async () => ({ activeConnectionId: "b" }), "a"), ConnectionSwitchRejectedError);
  assert.deepEqual(releaseDiscoveryPinOwner(afterNewer.owner, older, older), { owner: null, rollback: false });
});

test("an older success restores only the same unowned, authenticated recovery scope", () => {
  const older = { id: "a", epoch: 2, switchTicket: 1, lineage: Symbol() };
  const failed = { ...older };
  const recovery = { failed, pending: [older], epoch: 3 };
  const active = { id: null, epoch: 3, switchTicket: 1, status: "authenticated", owner: null } as const;
  assert.equal(activeConnection.canRestoreDiscoveryPin(recovery, older, active), true);
  assert.equal(activeConnection.canRestoreDiscoveryPin(recovery, older, { ...active, status: "loading" }), true);
  for (const change of [
    { id: "b" }, { epoch: 4 }, { switchTicket: 2 }, { status: "unauthenticated" as const }, { owner: failed },
  ]) {
    assert.equal(activeConnection.canRestoreDiscoveryPin(recovery, older, { ...active, ...change }), false);
  }
  assert.equal(activeConnection.canRestoreDiscoveryPin(recovery, { ...older }, active), false);
  for (const change of [{ id: "b" }, { lineage: Symbol() }, { switchTicket: 2 }]) {
    const unrelated = { ...older, ...change };
    assert.equal(activeConnection.canRestoreDiscoveryPin({ ...recovery, pending: [unrelated] }, unrelated, active), false);
  }
});

test("an older pending update can recover after repeated rollbacks in the same lineage", () => {
  const lineage = Symbol("discovery");
  const older = { id: "a", epoch: 2, switchTicket: 1, lineage };
  const failed = { id: "a", epoch: 3, switchTicket: 1, lineage };
  const recovery = { failed, pending: [older], epoch: 4 };
  const active = { id: null, epoch: 4, switchTicket: 1, status: "authenticated", owner: null } as const;
  assert.equal(activeConnection.canRestoreDiscoveryPin(recovery, older, active), true);
  const unrelated = { ...older, lineage: Symbol("unrelated") };
  assert.equal(activeConnection.canRestoreDiscoveryPin({ ...recovery, pending: [unrelated] }, unrelated, active), false);
});

test("a retry can inherit a live recovery lineage but not a superseded one", () => {
  const lineage = Symbol("discovery");
  const owner = { id: "a", epoch: 2, switchTicket: 1, lineage };
  const recovery = { failed: owner, pending: [owner], epoch: 3 };
  const active = { id: null, epoch: 3, switchTicket: 1, status: "authenticated", owner: null } as const;
  assert.equal(activeConnection.selectDiscoveryPinLineage("a", active, recovery), lineage);
  assert.notEqual(activeConnection.selectDiscoveryPinLineage("b", active, recovery), lineage);
  assert.notEqual(activeConnection.selectDiscoveryPinLineage("a", { ...active, switchTicket: 2 }, recovery), lineage);
  assert.notEqual(activeConnection.selectDiscoveryPinLineage("a", { ...active, epoch: 4 }, recovery), lineage);
  assert.notEqual(activeConnection.selectDiscoveryPinLineage("a", active, { ...recovery, pending: [] }), lineage);
});

test("only a currently owned repeat reuses its discovery lineage", () => {
  const lineage = Symbol("discovery");
  const owner = { id: "a", epoch: 2, switchTicket: 1, lineage };
  const active = { id: "a", epoch: 2, switchTicket: 1, status: "authenticated", owner } as const;
  assert.equal(activeConnection.selectDiscoveryPinLineage("a", active, null), lineage);
  for (const change of [
    { status: "unauthenticated" as const },
    { id: "b" },
    { owner: { ...owner, id: "b" } },
    { epoch: 3 },
    { switchTicket: 2 },
    { owner: null },
  ]) {
    assert.notEqual(activeConnection.selectDiscoveryPinLineage("a", { ...active, ...change }, null), lineage);
  }
  assert.notEqual(activeConnection.selectDiscoveryPinLineage("b", active, null), lineage);
});

test("recovery invalidates requests issued during the unpinned interval", () => {
  setActiveConnectionIdGlobal(null);
  const before = getConnectionEpoch();
  activeConnection.invalidateConnectionEpoch();
  assert.equal(getConnectionEpoch(), before + 1);
});

test("a stale discovery cannot mark a later authenticated session synchronized", () => {
  assert.equal(activeConnection.isCurrentDiscoveryCycle(1, 1, "authenticated", 1, 1), true);
  assert.equal(activeConnection.isCurrentDiscoveryCycle(1, 1, "loading", 1, 1), true);
  assert.equal(activeConnection.isCurrentDiscoveryCycle(1, 2, "authenticated", 1, 1), false);
  assert.equal(activeConnection.isCurrentDiscoveryCycle(1, 1, "unauthenticated", 1, 1), false);
  assert.equal(activeConnection.isCurrentDiscoveryCycle(1, 1, "authenticated", 1, 2), false);
});

test("a failed pin does not retain or roll back ownership after a switch or sign-out", () => {
  const older = { id: "a", epoch: 2, switchTicket: 1, lineage: Symbol() };
  const newer = { ...older };
  for (const active of [
    { id: "b", epoch: 3, switchTicket: 2 },
    { id: "a", epoch: 2, switchTicket: 2 },
    { id: "a", epoch: 3, switchTicket: 1 },
    { id: null, epoch: 2, switchTicket: 1 },
  ]) {
    assert.deepEqual(releaseDiscoveryPinOwner(newer, newer, active), { owner: null, rollback: false });
  }
});

test("an unpin invalidates a surviving discovery owner by epoch before retry", () => {
  setActiveConnectionIdGlobal(null);
  setActiveConnectionIdGlobal("a");
  const epoch = getConnectionEpoch();
  const older = { id: "a", epoch, switchTicket: 0, lineage: Symbol() };
  const newer = { ...older };
  const survivingOwner = releaseDiscoveryPinOwner(newer, older, { id: "a", epoch, switchTicket: 0 }).owner;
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
  assert.equal(getActiveConnectionIdGlobal(), null);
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
