import test from "node:test";
import assert from "node:assert/strict";

import switchSessionConnection, { ConnectionSwitchRejectedError, shouldSupersedeBootstrapGraphLists } from "./connection-switch.ts";

test("bootstrap invalidates graph lists only when the effective connection changes", () => {
    const cases = [
        { pinned: null, session: "a", target: "a", expected: false },
        { pinned: "a", session: "a", target: "a", expected: false },
        { pinned: "a", session: "b", target: "a", expected: false },
        { pinned: null, session: "a", target: "b", expected: true },
        { pinned: null, session: null, target: "a", expected: true },
        { pinned: "a", session: "b", target: "b", expected: true },
    ];

    for (const { pinned, session, target, expected } of cases) {
        assert.equal(shouldSupersedeBootstrapGraphLists(pinned, session, target), expected);
    }
});

test("resolves when the session adopts the requested connection", async () => {
    let received: unknown;
    await switchSessionConnection(async (data) => {
        received = data;
        return { activeConnectionId: "b" };
    }, "b");

    assert.deepEqual(received, { activeConnectionId: "b" });
});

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
