// Smoke test for the tutorial demo graph lock against a REAL FalkorDB server. The unit tests fake
// the lock connection, so they cannot see that a server answers nothing else on a connection while
// a graph query runs on it, or that a cluster only accepts a key on the node that owns its slot.
//   * FALKORDB_SMOKE unset            → skipped.
//   * FALKORDB_SMOKE=1, cannot connect → FAIL.
//
//   FALKORDB_SMOKE=1 npm run test:smoke   (FALKORDB_URL selects another server, cluster included)

import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { FalkorDB } from "falkordb";
import { withTutorialDemoGraphLocks } from "../app/api/graph/tutorial-demo-graph-coordinator.ts";
import { tutorialDemoGraphLockKey } from "../app/api/graph/tutorial-demo-graph-lock.ts";

const ENABLED = process.env.FALKORDB_SMOKE === "1";
const URL_UNDER_TEST = process.env.FALKORDB_URL ?? "redis://localhost:6379";
const skip = ENABLED ? false : "set FALKORDB_SMOKE=1 (and run a FalkorDB) to enable";
const { hostname, port } = new URL(URL_UNDER_TEST);
const endpoint = { host: hostname, port: Number(port), tls: false };

async function connect(): Promise<FalkorDB> {
    return FalkorDB.connect({ url: URL_UNDER_TEST }).catch((error: Error) =>
        assert.fail(`FALKORDB_SMOKE=1 but could not connect to the FalkorDB server: ${error.message}`));
}

test("locks every tutorial graph, whichever cluster node owns its key", { skip }, async () => {
    const db = await connect();
    const names = Array.from({ length: 12 }, () => `tutorial-social-demo-${randomUUID()}`);
    try {
        for (const name of names) {
            assert.equal(await withTutorialDemoGraphLocks(db, endpoint, [name], async () => "ran"), "ran");
        }
        // A rename locks two keys, which can live on different nodes.
        assert.equal(await withTutorialDemoGraphLocks(db, endpoint, names, async () => "ran"), "ran");
    } finally {
        await db.close();
    }
});

test("a lock does not wait for a graph query running on the user's connection", { skip }, async () => {
    const db = await connect();
    const name = `tutorial-social-demo-${randomUUID()}`;
    const order: string[] = [];
    try {
        const slow = db.selectGraph(name)
            .query("UNWIND range(1, 20000000) AS i WITH i WHERE i % 7 = 8 RETURN count(i)", { TIMEOUT: 60_000 })
            .then(() => order.push("query"));
        await withTutorialDemoGraphLocks(db, endpoint, [name], async () => { order.push("lock"); });
        await slow;
        assert.deepEqual(order, ["lock", "query"]);
        const connection = await db.connection;
        assert.equal(await connection.exists(tutorialDemoGraphLockKey(name)).catch(() => 0), 0);
    } finally {
        await db.selectGraph(name).delete().catch(() => undefined);
        await db.close();
    }
});
