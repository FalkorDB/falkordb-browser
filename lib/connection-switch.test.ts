import test from "node:test";
import assert from "node:assert/strict";

import switchSessionConnection, { ConnectionSwitchRejectedError } from "./connection-switch.ts";
import * as connectionSwitch from "./connection-switch.ts";
import { createConnectionGraphReadGate } from "./active-connection.ts";

test("resolves when the session adopts the requested connection", async () => {
    let received: unknown;
    await switchSessionConnection(async (data) => {
        received = data;
        return { activeConnectionId: "b", connectionUpdateAccepted: true };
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
            assert.equal((error as ConnectionSwitchRejectedError).adopted, "a");
            return true;
        }
    );
});

test("rejects when the session names no connection at all", async () => {
    await assert.rejects(
        () => switchSessionConnection(async () => null, "b"),
        (error: unknown) => error instanceof ConnectionSwitchRejectedError && error.adopted === null
    );
});

test("propagates a failed update untouched", async () => {
    const boom = new Error("network down");
    await assert.rejects(
        () => switchSessionConnection(async () => { throw boom; }, "b"),
        (error: unknown) => error === boom
    );
});

test("rejects a same-ID response without an accepted update result", async () => {
    for (const result of [false, undefined, null, "true"]) {
        await assert.rejects(
            () => switchSessionConnection(async () => ({
                activeConnectionId: "a",
                connectionUpdateAccepted: result,
            }), "a"),
            (error: unknown) => {
                assert.ok(error instanceof ConnectionSwitchRejectedError);
                assert.match(error.message, /did not confirm/);
                return true;
            }
        );
    }
});

test("a contradictory acceptance is not an authoritative rejection", async () => {
    await assert.rejects(
        () => switchSessionConnection(async () => ({
            activeConnectionId: "a",
            connectionUpdateAccepted: true,
        }), "b"),
        (error: unknown) => {
            assert.ok(error instanceof ConnectionSwitchRejectedError);
            assert.equal(error.authoritative, false);
            return true;
        }
    );
});

test("overlapping same-owner selections share one session update and retry after failure", async () => {
    assert.equal(typeof connectionSwitch.createConnectionUpdateCoordinator, "function");
    const coordinator = connectionSwitch.createConnectionUpdateCoordinator();
    const scope = { authCycle: 1, switchTicket: 2, epoch: 3 };
    const firstResponse = Promise.withResolvers<unknown>();
    let updates = 0;
    const update = () => {
        updates += 1;
        return firstResponse.promise;
    };
    const first = coordinator.select("a", scope, update);
    const second = coordinator.select("a", scope, update);
    assert.strictEqual(first, second);
    assert.equal(updates, 1);
    const firstFailure = assert.rejects(first, ConnectionSwitchRejectedError);
    const secondFailure = assert.rejects(second, ConnectionSwitchRejectedError);
    firstResponse.resolve({ activeConnectionId: "a", connectionUpdateAccepted: false });
    await Promise.all([firstFailure, secondFailure]);
    await coordinator.select("a", scope, async () => {
        updates += 1;
        return { activeConnectionId: "a", connectionUpdateAccepted: true };
    });
    assert.equal(updates, 2);
});

test("a distinct session update cannot start while another update is in flight", async () => {
    const coordinator = connectionSwitch.createConnectionUpdateCoordinator();
    const response = Promise.withResolvers<unknown>();
    const scope = { authCycle: 1, switchTicket: 1, epoch: 1 };
    let updates = 0;
    const first = coordinator.select("a", scope, () => {
        updates += 1;
        return response.promise;
    });
    const second = coordinator.select("b", { ...scope, switchTicket: 2 }, async () => {
        updates += 1;
        return { activeConnectionId: "b", connectionUpdateAccepted: true };
    });
    const rejected = assert.rejects(second, /already in progress/);
    response.resolve({ activeConnectionId: "a", connectionUpdateAccepted: true });
    await Promise.all([first, rejected]);
    assert.equal(updates, 1);
});

test("a rejected overlapping update cannot disturb the existing operation", async () => {
    const coordinator = connectionSwitch.createConnectionUpdateCoordinator();
    const oldResponse = Promise.withResolvers<unknown>();
    const newResponse = Promise.withResolvers<unknown>();
    const oldScope = { authCycle: 1, switchTicket: 1, epoch: 1 };
    const newScope = { authCycle: 1, switchTicket: 2, epoch: 2 };
    let updates = 0;
    const old = coordinator.select("a", oldScope, () => oldResponse.promise);
    const conflicting = coordinator.select("b", newScope, () => {
        updates += 1;
        return newResponse.promise;
    });
    await assert.rejects(conflicting, /already in progress/);
    assert.strictEqual(coordinator.select("a", oldScope, () => oldResponse.promise), old);
    oldResponse.resolve({ activeConnectionId: "a", connectionUpdateAccepted: true });
    await old;
    const current = coordinator.select("b", newScope, () => {
        updates += 1;
        return newResponse.promise;
    });
    assert.equal(updates, 1);
    newResponse.resolve({ activeConnectionId: "b", connectionUpdateAccepted: true });
    await current;
});

test("invalidation or a new authentication cycle prevents reuse of an old update", async () => {
    const coordinator = connectionSwitch.createConnectionUpdateCoordinator();
    const pending = Promise.withResolvers<unknown>();
    const scope = { authCycle: 1, switchTicket: 1, epoch: 1 };
    const old = coordinator.select("a", scope, () => pending.promise);
    coordinator.invalidate();
    await assert.rejects(coordinator.select("a", scope, () => pending.promise), /already in progress/);
    await assert.rejects(coordinator.select("a", { ...scope, authCycle: 2 }, () => pending.promise), /already in progress/);
    pending.resolve({ activeConnectionId: "a", connectionUpdateAccepted: true });
    await old;
    await coordinator.select("a", { ...scope, authCycle: 2 }, async () => ({
        activeConnectionId: "a", connectionUpdateAccepted: true,
    }));
});

test("a new authentication cycle can wait for an invalidated update before selecting", async () => {
    const coordinator = connectionSwitch.createConnectionUpdateCoordinator();
    assert.equal(typeof coordinator.waitForIdle, "function");
    assert.equal(coordinator.pending, false);
    const previousResponse = Promise.withResolvers<unknown>();
    const oldScope = { authCycle: 1, switchTicket: 1, epoch: 1 };
    const old = coordinator.select("a", oldScope, () => previousResponse.promise);
    assert.equal(coordinator.pending, true);
    coordinator.invalidate();
    let started = false;
    const current = (async () => {
        await coordinator.waitForIdle();
        return coordinator.select("b", { ...oldScope, authCycle: 2 }, async () => {
            started = true;
            return { activeConnectionId: "b", connectionUpdateAccepted: true };
        });
    })();
    await Promise.resolve();
    assert.equal(started, false);
    previousResponse.resolve({ activeConnectionId: "a", connectionUpdateAccepted: true });
    await old;
    await current;
    assert.equal(started, true);
    assert.equal(coordinator.pending, false);
});

test("waiting for idle does not inherit an earlier update's failure", async () => {
    const coordinator = connectionSwitch.createConnectionUpdateCoordinator();
    await coordinator.waitForIdle();
    const response = Promise.withResolvers<unknown>();
    const old = coordinator.select("a", { authCycle: 1, switchTicket: 1, epoch: 1 }, () => response.promise);
    const rejected = assert.rejects(old, /network error/);
    coordinator.invalidate();
    const idle = coordinator.waitForIdle();
    response.reject(new Error("network error"));
    await rejected;
    await idle;
    await coordinator.select("b", { authCycle: 2, switchTicket: 1, epoch: 2 }, async () => ({
        activeConnectionId: "b", connectionUpdateAccepted: true,
    }));
});

test("a completed selection is not reused by a later request", async () => {
    const coordinator = connectionSwitch.createConnectionUpdateCoordinator();
    const scope = { authCycle: 1, switchTicket: 1, epoch: 1 };
    let updates = 0;
    const update = async () => {
        updates += 1;
        return { activeConnectionId: "a", connectionUpdateAccepted: true };
    };
    await coordinator.select("a", scope, update);
    await coordinator.select("a", scope, update);
    assert.equal(updates, 2);
});

test("an epoch or ticket change cannot reuse or overlap an old update", async () => {
    const coordinator = connectionSwitch.createConnectionUpdateCoordinator();
    const pending = Promise.withResolvers<unknown>();
    const scope = { authCycle: 1, switchTicket: 1, epoch: 1 };
    const initial = coordinator.select("a", scope, () => pending.promise);
    await assert.rejects(coordinator.select("a", { ...scope, epoch: 2 }, () => pending.promise), /already in progress/);
    await assert.rejects(coordinator.select("a", { ...scope, switchTicket: 2 }, () => pending.promise), /already in progress/);
    pending.resolve({ activeConnectionId: "a", connectionUpdateAccepted: true });
    await initial;
});

test("finishing an obsolete switch cannot release a newer switch's gate", () => {
    const gate = connectionSwitch.createConnectionSwitchGate();
    const old = gate.begin();
    assert.equal(gate.ticket, old);
    gate.invalidate();
    const current = gate.begin();
    assert.equal(gate.ticket, current);
    assert.equal(gate.isLatest(old), false);
    assert.equal(gate.isLatest(current), true);
    gate.finish(old);
    assert.equal(gate.pending, 1);
    gate.finish(current);
    assert.equal(gate.pending, 0);
});

test("resetting the switch gate preserves ticket ordering", () => {
    const gate = connectionSwitch.createConnectionSwitchGate();
    const old = gate.begin();
    gate.reset();
    const current = gate.begin();
    gate.finish(old);
    assert.equal(gate.pending, 1);
    assert.equal(gate.isLatest(old), false);
    assert.equal(gate.isLatest(current), true);
});

test("manual selections share a pending update and publish only after confirmation", async () => {
    const gate = connectionSwitch.createConnectionSwitchGate();
    const update = Promise.withResolvers<void>();
    let active: string | null = "a";
    let pinned: string | null = "a";
    let remembered: string | null = "a";
    let requests = 0;
    const selector = connectionSwitch.createConnectionSelector({
        getActive: () => active,
        begin: () => gate.begin(),
        finish: ticket => gate.finish(ticket),
        isLatest: ticket => gate.isLatest(ticket),
        pin: id => { pinned = id; },
        remember: id => { remembered = id; },
        publish: id => { active = id; },
        update: () => { requests += 1; return update.promise; },
    });
    const first = selector.select("b");
    const duplicate = selector.select("b");
    assert.strictEqual(first, duplicate);
    assert.equal(requests, 1);
    assert.equal(pinned, "b");
    assert.equal(active, "a");
    assert.equal(remembered, "a");
    update.resolve();
    assert.equal(await first, true);
    assert.equal(active, "b");
    assert.equal(remembered, "b");
});

test("an authoritative rejection rolls back without remembering the rejected target", async () => {
    const gate = connectionSwitch.createConnectionSwitchGate();
    const update = Promise.withResolvers<void>();
    let active: string | null = "a";
    let pinned: string | null = "a";
    let remembered: string | null = "a";
    const selector = connectionSwitch.createConnectionSelector({
        getActive: () => active,
        begin: () => gate.begin(),
        finish: ticket => gate.finish(ticket),
        isLatest: ticket => gate.isLatest(ticket),
        pin: id => { pinned = id; },
        remember: id => { remembered = id; },
        publish: id => { active = id; },
        update: () => update.promise,
    });
    const result = selector.select("b");
    const rejected = assert.rejects(result, ConnectionSwitchRejectedError);
    update.reject(new ConnectionSwitchRejectedError("b", "a", true));
    await rejected;
    assert.equal(active, "a");
    assert.equal(pinned, "a");
    assert.equal(remembered, "a");
    assert.equal(gate.pending, 0);
});

for (const { failure, retryId } of [
    { failure: "missing acknowledgement", retryId: "a" },
    { failure: "missing acknowledgement", retryId: "b" },
    { failure: "network failure", retryId: "a" },
    { failure: "network failure", retryId: "b" },
] as const) {
    test(`a switch with ${failure} blocks graph reads until a confirmed retry to ${retryId}`, async () => {
        const switchGate = connectionSwitch.createConnectionSwitchGate();
        const graphReads = createConnectionGraphReadGate();
        let active: string | null = "a";
        let pinned: string | null = "a";
        let updates = 0;
        const environment = {
            getActive: () => active,
            begin: () => switchGate.begin(),
            finish: (ticket: number) => switchGate.finish(ticket),
            isLatest: (ticket: number) => switchGate.isLatest(ticket),
            pin: (id: string | null) => { pinned = id; },
            remember: () => {},
            publish: (id: string | null) => {
                active = id;
                if (id !== null) graphReads.release();
            },
            isUnconfirmed: () => graphReads.capture() === null,
            holdUnconfirmed: () => { graphReads.block(); },
            update: (id: string) => switchSessionConnection(async () => {
                updates += 1;
                if (updates === 1) {
                    if (failure === "network failure") throw new Error("network down");
                    return { activeConnectionId: id };
                }
                return { activeConnectionId: id, connectionUpdateAccepted: true };
            }, id),
        };
        const selector = connectionSwitch.createConnectionSelector(environment);

        await assert.rejects(selector.select("b"), failure === "network failure" ? /network down/ : ConnectionSwitchRejectedError);
        assert.equal(pinned, null);
        assert.equal(graphReads.capture(), null);
        assert.equal(active, "a");

        assert.equal(await selector.select(retryId), true);
        assert.equal(pinned, retryId);
        assert.equal(active, retryId);
        assert.notEqual(graphReads.capture(), null);
        assert.equal(updates, 2);
    });
}

test("a different selection is rejected while a switch is in progress", async () => {
    const gate = connectionSwitch.createConnectionSwitchGate();
    const firstUpdate = Promise.withResolvers<void>();
    const nextUpdate = Promise.withResolvers<void>();
    let active: string | null = "a";
    let pinned: string | null = "a";
    let remembered: string | null = "a";
    const selector = connectionSwitch.createConnectionSelector({
        getActive: () => active,
        begin: () => gate.begin(),
        finish: ticket => gate.finish(ticket),
        isLatest: ticket => gate.isLatest(ticket),
        pin: id => { pinned = id; },
        remember: id => { remembered = id; },
        publish: id => { active = id; },
        update: id => id === "b" ? firstUpdate.promise : nextUpdate.promise,
    });
    const first = selector.select("b");
    const overlapping = selector.select("c");
    nextUpdate.resolve();
    await assert.rejects(overlapping, /already in progress/);
    assert.equal(gate.pending, 1);
    assert.equal(active, "a");
    assert.equal(pinned, "b");
    firstUpdate.resolve();
    assert.equal(await first, true);
    assert.equal(active, "b");
    gate.reset();
    const next = selector.select("c");
    nextUpdate.resolve();
    assert.equal(await next, true);
    assert.equal(active, "c");
    assert.equal(remembered, "c");
});

test("removing the signed-session connection unpins it before a replacement settles", async () => {
    let active: string | null = null;
    let pinned: string | null = null;
    let remembered: string | null = "a";
    let resetRemovedGraph = false;
    const update = Promise.withResolvers<void>();
    const selector = connectionSwitch.createConnectionSelector({
        getActive: () => active,
        begin: () => 1,
        finish: () => {},
        isLatest: () => true,
        pin: id => { pinned = id; },
        remember: id => { remembered = id; },
        publish: (id, removed) => { active = id; resetRemovedGraph = removed === true; },
        update: () => update.promise,
    });
    assert.equal(typeof selector.remove, "function");
    assert.equal(selector.remove("b", "a"), false);
    assert.equal(remembered, "a");
    assert.equal(selector.remove("a", "a"), true);
    assert.equal(resetRemovedGraph, true);
    assert.equal(active, null);
    assert.equal(pinned, null);
    assert.equal(remembered, null);
    const replacement = selector.select("b", null);
    assert.equal(active, null);
    assert.equal(pinned, "b");
    update.resolve();
    assert.equal(await replacement, true);
    assert.equal(active, "b");
});

test("confirmed removal blocks graph reads before unpin until a replacement is accepted", async () => {
    const graphReads = createConnectionGraphReadGate();
    const switchGate = connectionSwitch.createConnectionSwitchGate();
    const oldResponse = Promise.withResolvers<string[]>();
    const responses: Array<ReturnType<typeof Promise.withResolvers<unknown>>> = [];
    const requests: Array<string | null> = [];
    const published: string[] = [];
    let active: string | null = "a";
    let pinned: string | null = "a";
    const read = async (response: Promise<string[]>) => {
        const token = graphReads.capture();
        if (token === null) return;
        requests.push(pinned);
        const names = await response;
        if (graphReads.isCurrent(token)) published.push(...names);
    };
    const selector = connectionSwitch.createConnectionSelector({
        getActive: () => active,
        begin: () => switchGate.begin(),
        finish: ticket => switchGate.finish(ticket),
        isLatest: ticket => switchGate.isLatest(ticket),
        pin: id => {
            pinned = id;
            if (id === null) void read(Promise.resolve(["unexpected"]));
        },
        remember: () => {},
        publish: (id, removed) => {
            if (removed) graphReads.block();
            if (id !== null) graphReads.release();
            active = id;
        },
        update: id => switchSessionConnection(() => {
            const response = Promise.withResolvers<unknown>();
            responses.push(response);
            return response.promise;
        }, id),
    });

    const oldRead = read(oldResponse.promise);
    assert.equal(selector.remove("a", "a"), true);
    assert.deepEqual(requests, ["a"]);
    const first = selector.select("b", null);
    await read(Promise.resolve(["unexpected"]));
    oldResponse.resolve(["old"]);
    await oldRead;
    assert.deepEqual(published, []);
    assert.deepEqual(requests, ["a"]);
    const rejection = assert.rejects(first, ConnectionSwitchRejectedError);
    responses[0].resolve({ activeConnectionId: "b", connectionUpdateAccepted: false });
    await rejection;
    await read(Promise.resolve(["unexpected"]));
    assert.deepEqual(requests, ["a"]);
    const retry = selector.select("b", null);
    await read(Promise.resolve(["unexpected"]));
    responses[1].resolve({ activeConnectionId: "b", connectionUpdateAccepted: true });
    assert.equal(await retry, true);
    await read(Promise.resolve(["replacement"]));
    assert.deepEqual(requests, ["a", "b"]);
    assert.deepEqual(published, ["replacement"]);
});

test("a stale replacement acknowledgement cannot unblock a later removal", async () => {
    const graphReads = createConnectionGraphReadGate();
    const gate = connectionSwitch.createConnectionSwitchGate();
    const response = Promise.withResolvers<unknown>();
    let active: string | null = "a";
    const selector = connectionSwitch.createConnectionSelector({
        getActive: () => active,
        begin: () => gate.begin(),
        finish: ticket => gate.finish(ticket),
        isLatest: ticket => gate.isLatest(ticket),
        pin: () => {},
        remember: () => {},
        publish: (id, removed) => {
            if (removed) graphReads.block();
            if (id !== null) graphReads.release();
            active = id;
        },
        update: id => switchSessionConnection(() => response.promise, id),
    });
    assert.equal(selector.remove("a", "a"), true);
    const stale = selector.select("b", null);
    gate.invalidate();
    selector.invalidate();
    graphReads.release();
    active = "c";
    assert.equal(selector.remove("c", "c"), true);
    response.resolve({ activeConnectionId: "b", connectionUpdateAccepted: true });
    assert.equal(await stale, false);
    assert.equal(graphReads.capture(), null);
    assert.equal(active, null);
});

test("a selected connection takes precedence over a stale signed-session connection during removal", () => {
    let active: string | null = "b";
    let pinned: string | null = "b";
    let remembered: string | null = "b";
    const selector = connectionSwitch.createConnectionSelector({
        getActive: () => active,
        begin: () => 1,
        finish: () => {},
        isLatest: () => true,
        pin: id => { pinned = id; },
        remember: id => { remembered = id; },
        publish: id => { active = id; },
        update: async () => {},
    });
    assert.equal(selector.remove("a", "a"), false);
    assert.equal(active, "b");
    assert.equal(pinned, "b");
    assert.equal(remembered, "b");
    assert.equal(selector.remove("b", "a"), true);
    assert.equal(active, null);
    assert.equal(pinned, null);
    assert.equal(remembered, null);
});

test("a removed active connection is not restored after its replacement is rejected", async () => {
    const gate = connectionSwitch.createConnectionSwitchGate();
    let active: string | null = "a";
    let pinned: string | null = "a";
    let remembered: string | null = "a";
    const selector = connectionSwitch.createConnectionSelector({
        getActive: () => active,
        begin: () => gate.begin(),
        finish: ticket => gate.finish(ticket),
        isLatest: ticket => gate.isLatest(ticket),
        pin: id => { pinned = id; },
        remember: id => { remembered = id; },
        publish: id => { active = id; },
        update: async () => { throw new Error("denied"); },
    });
    await assert.rejects(selector.select("b", null), /denied/);
    assert.equal(active, null);
    assert.equal(pinned, null);
    assert.equal(remembered, null);
    assert.equal(gate.pending, 0);
});

test("a failed selection from an unpinned session does not claim the connection was removed", async () => {
    let active: string | null = null;
    let removed: boolean | undefined;
    const selector = connectionSwitch.createConnectionSelector({
        getActive: () => active,
        begin: () => 1,
        finish: () => {},
        isLatest: () => true,
        pin: () => {},
        remember: () => {},
        publish: (id, wasRemoved) => { active = id; removed = wasRemoved; },
        update: async () => { throw new Error("denied"); },
    });
    await assert.rejects(selector.select("a"), /denied/);
    assert.equal(active, null);
    assert.equal(removed, undefined);
});

test("sign-out invalidates an old selection without affecting a new one", async () => {
    const gate = connectionSwitch.createConnectionSwitchGate();
    const oldUpdate = Promise.withResolvers<void>();
    const newUpdate = Promise.withResolvers<void>();
    let active: string | null = "a";
    let pinned: string | null = "a";
    const selector = connectionSwitch.createConnectionSelector({
        getActive: () => active,
        begin: () => gate.begin(),
        finish: ticket => gate.finish(ticket),
        isLatest: ticket => gate.isLatest(ticket),
        pin: id => { pinned = id; },
        remember: () => {},
        publish: id => { active = id; },
        update: id => id === "b" ? oldUpdate.promise : newUpdate.promise,
    });
    const old = selector.select("b");
    const rejected = assert.rejects(old, /denied/);
    gate.invalidate();
    selector.invalidate();
    active = null;
    pinned = null;
    const current = selector.select("c");
    oldUpdate.reject(new Error("denied"));
    await rejected;
    assert.equal(gate.pending, 1);
    assert.equal(pinned, "c");
    newUpdate.resolve();
    assert.equal(await current, true);
    assert.equal(active, "c");
});

test("a successful selection after sign-out cannot publish into the new session", async () => {
    const gate = connectionSwitch.createConnectionSwitchGate();
    const update = Promise.withResolvers<void>();
    let active: string | null = "a";
    let pinned: string | null = "a";
    const selector = connectionSwitch.createConnectionSelector({
        getActive: () => active,
        begin: () => gate.begin(),
        finish: ticket => gate.finish(ticket),
        isLatest: ticket => gate.isLatest(ticket),
        pin: id => { pinned = id; },
        remember: () => {},
        publish: id => { active = id; },
        update: () => update.promise,
    });
    const old = selector.select("b");
    gate.invalidate();
    selector.invalidate();
    active = null;
    pinned = null;
    update.resolve();
    assert.equal(await old, false);
    assert.equal(active, null);
    assert.equal(pinned, null);
    assert.equal(gate.pending, 0);
});

test("reselecting the original connection cannot overlap a pending switch", async () => {
    const gate = connectionSwitch.createConnectionSwitchGate();
    const oldUpdate = Promise.withResolvers<void>();
    let active: string | null = "a";
    let pinned: string | null = "a";
    const selector = connectionSwitch.createConnectionSelector({
        getActive: () => active,
        begin: () => gate.begin(),
        finish: ticket => gate.finish(ticket),
        isLatest: ticket => gate.isLatest(ticket),
        pin: id => { pinned = id; },
        remember: () => {},
        publish: id => { active = id; },
        update: id => id === "b" ? oldUpdate.promise : Promise.resolve(),
    });
    assert.equal(await selector.select("a"), false);
    const old = selector.select("b");
    await assert.rejects(selector.select("a"), /already in progress/);
    assert.equal(active, "a");
    assert.equal(pinned, "b");
    assert.equal(gate.pending, 1);
    oldUpdate.resolve();
    assert.equal(await old, true);
    assert.equal(active, "b");
});

test("a switch releases its gate if the selected connection was published meanwhile", async () => {
    const gate = connectionSwitch.createConnectionSwitchGate();
    const update = Promise.withResolvers<void>();
    let active: string | null = "a";
    const selector = connectionSwitch.createConnectionSelector({
        getActive: () => active,
        begin: () => gate.begin(),
        finish: ticket => gate.finish(ticket),
        isLatest: ticket => gate.isLatest(ticket),
        pin: () => {},
        remember: () => {},
        publish: id => { active = id; },
        update: () => update.promise,
    });
    const pending = selector.select("b");
    active = "b";
    update.resolve();
    assert.equal(await pending, true);
    assert.equal(gate.pending, 0);
});

test("connection-list mutations start before the coordinator returns", async () => {
    const coordinator = connectionSwitch.createConnectionMutationCoordinator();
    const events: string[] = [];
    const pending = coordinator.run(async isCurrent => {
        assert.equal(isCurrent(), true);
        events.push("mutation started");
    });
    events.push("coordinator returned");
    await pending;
    assert.deepEqual(events, ["mutation started", "coordinator returned"]);
});

test("connection-list mutations cannot overlap and release their slot on failure", async () => {
    const coordinator = connectionSwitch.createConnectionMutationCoordinator();
    const response = Promise.withResolvers<void>();
    let runs = 0;
    const first = coordinator.run(async isCurrent => {
        runs += 1;
        await response.promise;
        assert.equal(isCurrent(), true);
    });
    const rejected = assert.rejects(coordinator.run(async () => { runs += 1; }), /already in progress/);
    await rejected;
    response.resolve();
    await first;
    assert.equal(runs, 1);
    await assert.rejects(coordinator.run(async () => { throw new Error("failed"); }), /failed/);
    await coordinator.run(async () => { runs += 1; });
    assert.equal(runs, 2);
});

test("an invalidated mutation cannot publish or release a new session's mutation", async () => {
    const coordinator = connectionSwitch.createConnectionMutationCoordinator();
    const oldResponse = Promise.withResolvers<void>();
    const newResponse = Promise.withResolvers<void>();
    const published: string[] = [];
    const old = coordinator.run(async isCurrent => {
        await oldResponse.promise;
        if (isCurrent()) published.push("old");
    });
    coordinator.invalidate();
    const current = coordinator.run(async isCurrent => {
        await newResponse.promise;
        if (isCurrent()) published.push("current");
    });
    oldResponse.resolve();
    await old;
    assert.equal(coordinator.pending, true);
    newResponse.resolve();
    await current;
    assert.deepEqual(published, ["current"]);
    assert.equal(coordinator.pending, false);
});

test("incomplete connection lists cannot classify a removal as Logout All", () => {
    const published: Array<{ ids: string[]; complete: boolean }> = [];
    const list = connectionSwitch.createConnectionList<{ id: string }>((items, complete) => {
        published.push({ ids: items.map(item => item.id), complete });
    });
    list.add({ id: "new" });
    assert.equal(list.isComplete(), false);
    assert.equal(list.removalMode("new"), null);
    list.replace([{ id: "old" }, { id: "new" }]);
    assert.equal(list.isComplete(), true);
    assert.equal(list.removalMode("new"), "connection");
    assert.equal(list.removalMode("missing"), null);
    list.remove("old");
    assert.equal(list.removalMode("new"), "last");
    list.reset();
    list.add({ id: "new" });
    assert.equal(list.isComplete(), false);
    assert.equal(list.removalMode("new"), null);
    assert.deepEqual(published, [
        { ids: ["new"], complete: false },
        { ids: ["old", "new"], complete: true },
        { ids: ["new"], complete: true },
        { ids: [], complete: false },
        { ids: ["new"], complete: false },
    ]);
});

test("connection-list updates use the latest list rather than an old render snapshot", () => {
    const published: string[][] = [];
    const list = connectionSwitch.createConnectionList<{ id: string }>(items => {
        published.push(items.map(item => item.id));
    });
    list.replace([{ id: "a" }, { id: "b" }]);
    list.add({ id: "c" });
    assert.deepEqual(list.remove("a").map(item => item.id), ["b", "c"]);
    assert.deepEqual(published, [["a", "b"], ["a", "b", "c"], ["b", "c"]]);
});
