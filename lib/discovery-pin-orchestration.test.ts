import test from "node:test";
import assert from "node:assert/strict";
import {
  getActiveConnectionIdGlobal,
  getConnectionEpoch,
  invalidateConnectionEpoch,
  pinDiscoveryConnection,
  setActiveConnectionIdGlobal,
  type DiscoveryPinOwner,
  type DiscoveryPinRecovery,
} from "./active-connection.ts";
import switchSessionConnection, { ConnectionSwitchRejectedError, createConnectionUpdateCoordinator } from "./connection-switch.ts";

function harness() {
  setActiveConnectionIdGlobal(null);
  const updates: Array<ReturnType<typeof Promise.withResolvers<void>>> = [];
  let state: string | null = null;
  let ticket = 0;
  let status: "authenticated" | "loading" | "unauthenticated" = "authenticated";
  let invalidations = 0;
  let unconfirmed = 0;
  let held = false;
  const env = {
    owner: { current: null as DiscoveryPinOwner | null },
    pending: { current: new Set<DiscoveryPinOwner>() },
    recovery: { current: null as DiscoveryPinRecovery | null },
    bootstrap: { current: null as { id: string; epoch: number } | null },
    getSessionId: () => "a",
    getSwitchTicket: () => ticket,
    getStatus: () => status,
    setActive: (id: string | null) => { state = id; },
    invalidate: () => { invalidations += 1; },
    holdUnconfirmed: () => { unconfirmed += 1; held = true; },
    releaseUnconfirmed: () => { held = false; },
    update: async () => {
      const update = Promise.withResolvers<void>();
      updates.push(update);
      return update.promise;
    },
  };
  return {
    env, updates,
    state: () => state,
    invalidations: () => invalidations,
    unconfirmed: () => unconfirmed,
    held: () => held,
    switchTo: (id: string) => {
      ticket += 1;
      state = id;
      setActiveConnectionIdGlobal(id);
    },
    signOut: () => {
      status = "unauthenticated";
      state = null;
      setActiveConnectionIdGlobal(null);
      env.owner.current = null;
      env.pending.current.clear();
      env.recovery.current = null;
    },
  };
}

async function updateAlreadyInProgressError(): Promise<Error> {
  const coordinator = createConnectionUpdateCoordinator();
  const update = Promise.withResolvers<unknown>();
  const scope = { authCycle: 1, switchTicket: 1, epoch: 1 };
  const pending = coordinator.select("a", scope, () => update.promise);
  const error = await coordinator.select("a", { ...scope, epoch: 2 }, () => update.promise)
    .then(() => null, (failure: unknown) => failure);
  update.resolve({ activeConnectionId: "a", connectionUpdateAccepted: true });
  await pending;
  assert.ok(error instanceof Error);
  return error;
}

for (const failure of [
  new Error("network failure"),
  new ConnectionSwitchRejectedError("a", "a"),
  new ConnectionSwitchRejectedError("a", "b"),
  new ConnectionSwitchRejectedError("a", "b", true),
  new ConnectionSwitchRejectedError("a", null, true),
]) {
  test(`an ambiguous bootstrap failure holds connection work: ${failure.message}`, async () => {
    const h = harness();
    const pin = pinDiscoveryConnection("a", h.env);
    const rejected = assert.rejects(pin);
    h.updates[0].reject(failure);
    await rejected;
    assert.equal(h.state(), null);
    assert.equal(getActiveConnectionIdGlobal(), null);
    assert.equal(h.unconfirmed(), 1);
  });
}

test("an explicit bootstrap rejection does not report an unconfirmed update", async () => {
  const h = harness();
  const pin = pinDiscoveryConnection("a", h.env);
  const rejected = assert.rejects(pin);
  h.updates[0].reject(new ConnectionSwitchRejectedError("a", "a", true));
  await rejected;
  assert.equal(h.unconfirmed(), 0);
});

test("an explicit bootstrap rejection cannot confirm an unknown prior connection", async () => {
  const h = harness();
  const env = { ...h.env, getSessionId: () => null };
  const pin = pinDiscoveryConnection("a", env);
  const rejected = assert.rejects(pin);
  h.updates[0].reject(new ConnectionSwitchRejectedError("a", null, true));
  await rejected;
  assert.equal(h.unconfirmed(), 1);
});

test("an explicit rejection cannot confirm a session that changed during bootstrap", async () => {
  const h = harness();
  let sessionId = "a";
  const env = { ...h.env, getSessionId: () => sessionId };
  const pin = pinDiscoveryConnection("a", env);
  const rejected = assert.rejects(pin);
  sessionId = "b";
  h.updates[0].reject(new ConnectionSwitchRejectedError("a", "a", true));
  await rejected;
  assert.equal(h.unconfirmed(), 1);
});

test("a superseded bootstrap failure does not hold a newer connection", async () => {
  const h = harness();
  const pin = pinDiscoveryConnection("a", h.env);
  const rejected = assert.rejects(pin);
  h.switchTo("b");
  h.updates[0].reject(new Error("network failure"));
  await rejected;
  assert.equal(h.state(), "b");
  assert.equal(h.unconfirmed(), 0);
});

test("an earlier successful update cannot clear a later ambiguous failure", async () => {
  const h = harness();
  const first = pinDiscoveryConnection("a", h.env);
  const second = pinDiscoveryConnection("a", h.env);
  const rejected = assert.rejects(second);
  h.updates[1].reject(new Error("network failure"));
  await rejected;
  h.updates[0].resolve();
  assert.equal(await first, false);
  assert.equal(h.held(), true);
  assert.equal(h.state(), null);
  assert.equal(getActiveConnectionIdGlobal(), null);
});

test("an undispatched newer pin waits for an older successful update", async () => {
  const h = harness();
  const first = pinDiscoveryConnection("a", h.env);
  const second = pinDiscoveryConnection("a", h.env);
  const rejection = assert.rejects(second, /already in progress/);
  h.updates[1].reject(await updateAlreadyInProgressError());
  await rejection;
  assert.equal(h.state(), null);
  assert.equal(getActiveConnectionIdGlobal(), null);
  assert.equal(h.held(), true);
  const epoch = getConnectionEpoch();
  h.updates[0].resolve();
  assert.equal(await first, true);
  assert.equal(h.state(), "a");
  assert.equal(getActiveConnectionIdGlobal(), "a");
  assert.equal(h.held(), false);
  assert.equal(getConnectionEpoch(), epoch + 1);
  assert.equal(h.invalidations(), 1);
  assert.equal(h.env.pending.current.size, 0);
  assert.equal(h.env.recovery.current, null);
});

test("an older update cannot release a hold after the session connection changes", async () => {
  const h = harness();
  let sessionId = "a";
  const env = { ...h.env, getSessionId: () => sessionId };
  const first = pinDiscoveryConnection("a", env);
  const second = pinDiscoveryConnection("a", env);
  const rejected = assert.rejects(second, /already in progress/);
  h.updates[1].reject(await updateAlreadyInProgressError());
  await rejected;
  sessionId = "b";
  h.updates[0].resolve();
  assert.equal(await first, false);
  assert.equal(h.held(), true);
  assert.equal(h.state(), null);
});

test("repeated undispatched retries retain the oldest pending owner's recovery lineage", async () => {
  const h = harness();
  const first = pinDiscoveryConnection("a", h.env);
  for (let i = 1; i <= 2; i += 1) {
    const retry = pinDiscoveryConnection("a", h.env);
    const rejection = assert.rejects(retry, /already in progress/);
    h.updates[i].reject(await updateAlreadyInProgressError());
    await rejection;
    assert.equal(h.state(), null);
  }
  h.updates[0].resolve();
  await first;
  assert.equal(h.state(), "a");
  assert.equal(h.env.pending.current.size, 0);
  assert.equal(h.env.recovery.current, null);
});

test("an older success cannot restore a pin after a user switch", async () => {
  const h = harness();
  const first = pinDiscoveryConnection("a", h.env);
  const second = pinDiscoveryConnection("a", h.env);
  const rejection = assert.rejects(second, /rejected/);
  h.updates[1].reject(new Error("rejected"));
  await rejection;
  h.switchTo("b");
  h.updates[0].resolve();
  await first;
  assert.equal(h.state(), "b");
  assert.equal(getActiveConnectionIdGlobal(), "b");
  assert.equal(h.env.pending.current.size, 0);
  assert.equal(h.env.recovery.current, null);
});

test("switching away and back does not revive an older pin", async () => {
  const h = harness();
  const first = pinDiscoveryConnection("a", h.env);
  const second = pinDiscoveryConnection("a", h.env);
  const rejection = assert.rejects(second, /rejected/);
  h.updates[1].reject(new Error("rejected"));
  await rejection;
  h.switchTo("b");
  h.switchTo("a");
  const epoch = getConnectionEpoch();
  h.updates[0].resolve();
  await first;
  assert.equal(h.state(), "a");
  assert.equal(getConnectionEpoch(), epoch);
  assert.equal(h.invalidations(), 0);
  assert.equal(h.env.recovery.current, null);
});

test("an older success cannot restore a pin after sign-out", async () => {
  const h = harness();
  const first = pinDiscoveryConnection("a", h.env);
  const second = pinDiscoveryConnection("a", h.env);
  const rejection = assert.rejects(second, /rejected/);
  h.updates[1].reject(new Error("rejected"));
  await rejection;
  h.signOut();
  h.updates[0].resolve();
  await first;
  assert.equal(h.state(), null);
  assert.equal(getActiveConnectionIdGlobal(), null);
  assert.equal(h.env.pending.current.size, 0);
  assert.equal(h.env.recovery.current, null);
});

test("a different bootstrap target invalidates existing work and does not skip reset", async () => {
  const h = harness();
  const pin = pinDiscoveryConnection("b", h.env);
  assert.equal(h.state(), "b");
  assert.equal(h.invalidations(), 1);
  assert.equal(h.env.bootstrap.current, null);
  h.updates[0].resolve();
  await pin;
  assert.equal(h.env.pending.current.size, 0);
});

test("an older failed update cannot roll back a newer pending pin", async () => {
  const h = harness();
  const first = pinDiscoveryConnection("a", h.env);
  const second = pinDiscoveryConnection("a", h.env);
  const rejection = assert.rejects(first, /rejected/);
  h.updates[0].reject(new Error("rejected"));
  await rejection;
  assert.equal(h.state(), "a");
  assert.equal(getActiveConnectionIdGlobal(), "a");
  h.updates[1].resolve();
  await second;
  assert.equal(h.env.pending.current.size, 0);
});

test("a failed pending update cannot change state after sign-out", async () => {
  const h = harness();
  const pin = pinDiscoveryConnection("a", h.env);
  const rejection = assert.rejects(pin, /rejected/);
  h.signOut();
  h.updates[0].reject(new Error("rejected"));
  await rejection;
  assert.equal(h.state(), null);
  assert.equal(getActiveConnectionIdGlobal(), null);
  assert.equal(h.env.pending.current.size, 0);
  assert.equal(h.env.recovery.current, null);
});

for (const { name, response } of [
  { name: "explicit rejection", response: { activeConnectionId: "a", connectionUpdateAccepted: false } },
  { name: "conflicting accepted connection", response: { activeConnectionId: "b", connectionUpdateAccepted: true } },
]) {
  test(`an older accepted update cannot override a newer ${name}`, async () => {
    const h = harness();
    const sessions: Array<ReturnType<typeof Promise.withResolvers<unknown>>> = [];
    const env = {
      ...h.env,
      update: (id: string) => {
        const session = Promise.withResolvers<unknown>();
        sessions.push(session);
        return switchSessionConnection(() => session.promise, id);
      },
    };
    const first = pinDiscoveryConnection("a", env);
    const second = pinDiscoveryConnection("a", env);
    const rejected = assert.rejects(second, ConnectionSwitchRejectedError);

    sessions[1].resolve(response);
    await rejected;
    assert.equal(h.state(), null);
    sessions[0].resolve({ activeConnectionId: "a", connectionUpdateAccepted: true });
    assert.equal(await first, false);
    assert.equal(h.state(), null);
    assert.equal(getActiveConnectionIdGlobal(), null);
    assert.equal(env.recovery.current, null);
  });
}

test("only the current discovery owner can report its pin synchronized", async () => {
  const h = harness();
  const first = pinDiscoveryConnection("a", h.env);
  const second = pinDiscoveryConnection("a", h.env);
  h.updates[0].resolve();
  assert.equal(await first, false);
  h.updates[1].resolve();
  assert.equal(await second, true);
});

for (const accepted of [true, false]) {
  test(`duplicate discovery pins share one update when the server ${accepted ? "accepts" : "rejects"}`, async () => {
    const h = harness();
    const coordinator = createConnectionUpdateCoordinator();
    const response = Promise.withResolvers<unknown>();
    let updateCount = 0;
    const env = {
      ...h.env,
      update: (id: string) => coordinator.select(
        id,
        { authCycle: 1, switchTicket: h.env.getSwitchTicket(), epoch: getConnectionEpoch() },
        () => {
          updateCount += 1;
          return response.promise;
        },
      ),
    };
    const first = pinDiscoveryConnection("a", env);
    const second = pinDiscoveryConnection("a", env);
    const outcomes = Promise.allSettled([first, second]);
    assert.equal(updateCount, 1);
    response.resolve({ activeConnectionId: "a", connectionUpdateAccepted: accepted });
    const [older, newer] = await outcomes;
    if (accepted) {
      assert.deepEqual(older, { status: "fulfilled", value: false });
      assert.deepEqual(newer, { status: "fulfilled", value: true });
      assert.equal(h.state(), "a");
    } else {
      assert.equal(older.status, "rejected");
      assert.equal(newer.status, "rejected");
      assert.equal(h.state(), null);
      assert.equal(getActiveConnectionIdGlobal(), null);
    }
    assert.equal(env.pending.current.size, 0);
    assert.equal(env.recovery.current, null);
  });
}

for (const { name, supersede } of [
  { name: "the active pin changes", supersede: () => setActiveConnectionIdGlobal("b") },
  { name: "the connection epoch changes", supersede: () => invalidateConnectionEpoch() },
  { name: "the switch ticket changes", supersede: (h: ReturnType<typeof harness>) => h.switchTo("a") },
]) {
  test(`a discovery cannot report synchronization after ${name}`, async () => {
    const h = harness();
    const pin = pinDiscoveryConnection("a", h.env);
    supersede(h);
    h.updates[0].resolve();
    assert.equal(await pin, false);
  });
}

test("when every pending update fails the pin stays cleared without recovery state", async () => {
  const h = harness();
  const first = pinDiscoveryConnection("a", h.env);
  const second = pinDiscoveryConnection("a", h.env);
  const firstRejection = assert.rejects(first, /rejected/);
  h.updates[0].reject(new Error("rejected"));
  await firstRejection;
  const secondRejection = assert.rejects(second, /rejected/);
  h.updates[1].reject(new Error("rejected"));
  await secondRejection;
  assert.equal(h.state(), null);
  assert.equal(getActiveConnectionIdGlobal(), null);
  assert.equal(h.env.pending.current.size, 0);
  assert.equal(h.env.recovery.current, null);
});

for (const { name, olderResponse, expectError } of [
  { name: "a mismatched older session leaves the pin cleared", olderResponse: { activeConnectionId: "b" }, expectError: true },
  { name: "a rejected same-ID older session leaves the pin cleared", olderResponse: { activeConnectionId: "a", connectionUpdateAccepted: false }, expectError: true },
  { name: "an accepted older session cannot undo a later unconfirmed result", olderResponse: { activeConnectionId: "a", connectionUpdateAccepted: true }, expectError: false },
]) {
  test(name, async () => {
    const h = harness();
    const sessions: Array<ReturnType<typeof Promise.withResolvers<unknown>>> = [];
    const env = {
      ...h.env,
      update: (id: string) => {
        const session = Promise.withResolvers<unknown>();
        sessions.push(session);
        return switchSessionConnection(() => session.promise, id);
      },
    };
    const first = pinDiscoveryConnection("a", env);
    const firstOutcome = first.then(
      () => ({ error: null }),
      (error: unknown) => ({ error }),
    );
    const second = pinDiscoveryConnection("a", env);
    const secondOutcome = second.then(
      () => ({ error: null }),
      (error: unknown) => ({ error }),
    );

    sessions[1].resolve(null);
    assert.ok((await secondOutcome).error instanceof ConnectionSwitchRejectedError);
    assert.equal(h.state(), null);
    assert.equal(getActiveConnectionIdGlobal(), null);

    sessions[0].resolve(olderResponse);
    const firstResult = await firstOutcome;
    if (expectError) {
      assert.ok(firstResult.error instanceof ConnectionSwitchRejectedError);
    } else {
      assert.equal(firstResult.error, null);
    }
    assert.equal(h.state(), null);
    assert.equal(getActiveConnectionIdGlobal(), null);
    assert.equal(env.pending.current.size, 0);
    assert.equal(env.recovery.current, null);
  });
}
