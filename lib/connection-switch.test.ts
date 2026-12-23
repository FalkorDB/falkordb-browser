import test from "node:test";
import assert from "node:assert/strict";

import switchSessionConnection, { ConnectionSwitchRejectedError, createConnectionSwitchGate } from "./connection-switch.ts";
import { createConnectionDispatchGate } from "./active-connection.ts";

test("resolves when the session adopts the requested connection", async () => {
    let received: unknown;
    await switchSessionConnection(async (data) => {
        received = data;
        return { activeConnectionId: "b", connectionUpdateAccepted: true };
    }, "b");

    assert.deepEqual(received, { activeConnectionId: "b" });
});

for (const acknowledgement of [undefined, false] as const) {
    test(`rejects a matching connection without acknowledgement (${String(acknowledgement)})`, async () => {
        await assert.rejects(
            () => switchSessionConnection(
                async () => ({ activeConnectionId: "b", connectionUpdateAccepted: acknowledgement }),
                "b",
            ),
            ConnectionSwitchRejectedError,
        );
    });
}

test("rejects when the session still names the previous connection", async () => {
    // The JWT callback declines a switch it cannot resolve, leaving the session
    // — and the host/port/username the storage prefix is built from — on the
    // old connection. Publishing that as success is what crosses the two.
    await assert.rejects(
        () => switchSessionConnection(async () => ({ activeConnectionId: "a" }), "b"),
        (error: unknown) => {
            assert.ok(error instanceof ConnectionSwitchRejectedError);
            assert.match((error as Error).message, /still on a/);
            return true;
        }
    );
});

test("rejects when the session names no connection at all", async () => {
    await assert.rejects(
        () => switchSessionConnection(async () => null, "b"),
        ConnectionSwitchRejectedError
    );
});

test("propagates a failed update untouched", async () => {
    const boom = new Error("network down");
    await assert.rejects(
        () => switchSessionConnection(async () => { throw boom; }, "b"),
        (error: unknown) => error === boom
    );
});

test("an unconfirmed switch blocks dispatch until a confirmed retry commits", () => {
    const dispatch = createConnectionDispatchGate();
    const gate = createConnectionSwitchGate(dispatch);
    const first = gate.begin();
    assert.equal(dispatch.blocked, true);
    gate.finish(first);
    gate.reset(first);
    assert.equal(dispatch.blocked, true);
    const retry = gate.begin();
    gate.confirm(retry);
    gate.reset(retry);
    assert.equal(dispatch.blocked, false);
});

test("a stale completion cannot release a newer switch or another operation", () => {
    const dispatch = createConnectionDispatchGate();
    const gate = createConnectionSwitchGate(dispatch);
    const first = gate.begin();
    const second = gate.begin();
    const other = dispatch.hold();
    gate.confirm(first);
    gate.finish(first);
    gate.reset(first);
    assert.equal(dispatch.blocked, true);
    gate.confirm(second);
    gate.reset(second);
    assert.equal(dispatch.blocked, true);
    assert.equal(dispatch.release(other), true);
    assert.equal(dispatch.blocked, false);
});

test("a newer confirmation cannot reopen dispatch while an older switch can still change the session", () => {
    const dispatch = createConnectionDispatchGate();
    const gate = createConnectionSwitchGate(dispatch);
    const older = gate.begin();
    const newer = gate.begin();

    assert.equal(gate.confirm(newer), false);
    gate.reset(newer);
    assert.equal(dispatch.blocked, true);

    gate.finish(newer);
    gate.finish(older);
    gate.reset(newer);
    assert.equal(dispatch.blocked, true);

    const retry = gate.begin();
    gate.confirm(retry);
    gate.reset(retry);
    assert.equal(dispatch.blocked, false);
});

test("a same-connection bootstrap blocks reads and prevents a newer switch from confirming", () => {
    const dispatch = createConnectionDispatchGate();
    const gate = createConnectionSwitchGate(dispatch);
    const bootstrap = gate.begin();
    assert.equal(dispatch.blocked, true);
    const switchTicket = gate.begin();
    assert.equal(dispatch.blocked, true);
    assert.equal(gate.confirm(switchTicket), false);
    gate.finish(bootstrap);
    assert.equal(gate.confirm(switchTicket), true);
    gate.reset(switchTicket);
    assert.equal(dispatch.blocked, false);
});

test("a confirmed switch does not block a newer switch before its reset effect", () => {
    const dispatch = createConnectionDispatchGate();
    const gate = createConnectionSwitchGate(dispatch);
    const first = gate.begin();
    assert.equal(gate.confirm(first), true);

    const second = gate.begin();
    gate.reset(first);
    assert.equal(dispatch.blocked, true);
    assert.equal(gate.confirm(second), true);
    gate.reset(second);
    assert.equal(dispatch.blocked, false);
});

test("sign-out invalidation releases only the switch's hold", () => {
    const dispatch = createConnectionDispatchGate();
    const gate = createConnectionSwitchGate(dispatch);
    const first = gate.begin();
    const other = dispatch.hold();
    gate.invalidate();
    assert.equal(dispatch.blocked, true);
    const second = gate.begin();
    gate.confirm(first);
    gate.finish(first);
    assert.equal(gate.pending, 1);
    gate.confirm(second);
    gate.reset(second);
    assert.equal(dispatch.blocked, true);
    assert.equal(dispatch.release(other), true);
    assert.equal(dispatch.blocked, false);
});
