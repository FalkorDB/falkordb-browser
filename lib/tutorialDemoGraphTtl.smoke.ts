// Smoke test for the tutorial demo graph expiry (#2387) against a REAL FalkorDB server.
// The unit tests fake PEXPIRE; this checks that a graph key really takes an expiry and keeps it
// across queries. Gated like the other smoke tests:
//   * FALKORDB_SMOKE unset            → skipped.
//   * FALKORDB_SMOKE=1, cannot connect → FAIL.
//
//   docker run -d -p 6379:6379 falkordb/falkordb
//   FALKORDB_SMOKE=1 npm run test:smoke   (FALKORDB_URL selects another server)

import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { FalkorDB } from "falkordb";
import { expireTutorialDemoGraph, renewTutorialDemoGraph, tutorialDemoGraphExpiry } from "../app/api/graph/tutorial-ttl.ts";

const ENABLED = process.env.FALKORDB_SMOKE === "1";
const URL = process.env.FALKORDB_URL ?? "redis://localhost:6379";

test(
    "a tutorial demo graph takes an expiry and keeps it across queries; other graphs are untouched",
    { skip: ENABLED ? false : "set FALKORDB_SMOKE=1 (and run a FalkorDB) to enable" },
    async () => {
        let db!: FalkorDB;
        try {
            db = await FalkorDB.connect({ url: URL });
        } catch (error) {
            assert.fail(`FALKORDB_SMOKE=1 but could not connect to the FalkorDB server: ${(error as Error).message}`);
        }

        const suffix = randomUUID();
        const demo = `tutorial-social-demo-${suffix}`;
        const userGraph = `smoke-ttl-user-${suffix}`;
        const missing = `tutorial-social-test-${suffix}`;
        const persistentDemo = `tutorial-social-demo-persistent-${suffix}`;
        const foreignKey = `tutorial-social-test-string-${suffix}`;
        const connection = await db.connection;
        try {
            await db.selectGraph(demo).query("CREATE (:Person {name: 'a'})");
            await db.selectGraph(userGraph).query("CREATE (:Person {name: 'b'})");

            assert.equal(await expireTutorialDemoGraph(db, demo, 1800), true);
            const ttl = Number(await connection.pTTL(demo));
            assert.ok(ttl > 0 && ttl <= 1_800_000, `expected a live expiry, got ${ttl}`);

            await db.selectGraph(demo).query("CREATE (:Person {name: 'c'})");
            await db.selectGraph(demo).roQuery("MATCH (n) RETURN count(n)");
            assert.ok(Number(await connection.pTTL(demo)) > 0, "queries must not clear the expiry");

            assert.equal(await tutorialDemoGraphExpiry(db, demo), "expiring");
            assert.equal(await tutorialDemoGraphExpiry(db, userGraph), "persistent");
            assert.equal(await tutorialDemoGraphExpiry(db, missing), "missing");

            // The route only renews a graph whose expiry is running, so a persistent one is told apart first.
            await db.selectGraph(persistentDemo).query("CREATE (:Person {name: 'd'})");
            assert.equal(await tutorialDemoGraphExpiry(db, persistentDemo), "persistent");
            // Renewal must not add an expiry to a persistent graph, even on older servers.
            const supportsXX = await connection.pExpire(persistentDemo, 1800_000, "XX").then(() => true, (error: unknown) => {
                if (error instanceof Error && /syntax/i.test(error.message)) return false;
                throw error;
            });
            if (supportsXX) {
                assert.equal(await renewTutorialDemoGraph(db, persistentDemo, 1800), false);
                assert.equal(Number(await connection.pTTL(persistentDemo)), -1, "renewal must not give a persistent graph an expiry");
                assert.equal(await renewTutorialDemoGraph(db, demo, 900), true);
                assert.ok(Number(await connection.pTTL(demo)) <= 900_000, "renewal sets the new lifetime");
            } else {
                await assert.rejects(renewTutorialDemoGraph(db, demo, 900), /syntax/i);
                assert.equal(Number(await connection.pTTL(persistentDemo)), -1);
            }

            // A key that is not a graph is left alone even though it has an expiry.
            await connection.set(foreignKey, "x");
            await connection.pExpire(foreignKey, 600_000);
            assert.equal(await tutorialDemoGraphExpiry(db, foreignKey), "not-graph");
            assert.equal(await connection.get(foreignKey), "x");
            assert.ok(Number(await connection.pTTL(foreignKey)) > 0);

            assert.equal(await expireTutorialDemoGraph(db, missing, 1800), false);
            assert.equal(await expireTutorialDemoGraph(db, userGraph, 1800), false);
            assert.equal(Number(await connection.pTTL(userGraph)), -1, "a user's graph must never get an expiry");
        } finally {
            for (const name of [demo, userGraph, persistentDemo]) await db.selectGraph(name).delete().catch(() => undefined);
            await connection.del(foreignKey);
            await db.close();
        }
    }
);
