// Smoke test for lib/graphMetadata.ts against a REAL FalkorDB server. GRAPH.QUERY
// on a missing key creates an empty graph, so a metadata read racing a delete
// used to resurrect the graph. Gated like the other smoke tests:
//   * FALKORDB_SMOKE unset            → skipped.
//   * FALKORDB_SMOKE=1, cannot connect → FAIL.
//
// Run locally:
//   docker run -d -p 6379:6379 falkordb/falkordb
//   FALKORDB_SMOKE=1 npm run test:smoke

import { test } from "node:test";
import assert from "node:assert/strict";
import { FalkorDB } from "falkordb";
import { GRAPH_INFO_TYPES, readGraphInfo } from "./graphMetadata.ts";

const ENABLED = process.env.FALKORDB_SMOKE === "1";
const URL = process.env.FALKORDB_URL ?? "redis://localhost:6379";

test(
    "reading graph metadata never recreates a deleted graph",
    { skip: ENABLED ? false : "set FALKORDB_SMOKE=1 (and run a FalkorDB) to enable" },
    async () => {
        let db!: FalkorDB;
        try {
            db = await FalkorDB.connect({ url: URL });
        } catch (error) {
            assert.fail(`FALKORDB_SMOKE=1 but could not connect: ${(error as Error).message}`);
        }

        const name = `smoke_metadata_${Date.now()}`;
        try {
            const connection = await db.connection;
            try {
                const graph = db.selectGraph(name);
                await graph.query("CREATE (:Person {name: 'a'})-[:KNOWS]->(:Person)");
                const keys = await readGraphInfo(graph, "(property key)");
                assert.deepEqual(keys.data, [{ info: "name" }]);

                await graph.delete();
                for (const type of GRAPH_INFO_TYPES) {
                    await assert.rejects(readGraphInfo(graph, type), /empty key/i, type);
                    assert.equal(await connection.exists(name), 0, `${type} recreated the graph`);
                }
            } finally {
                await connection.del(name);
            }
        } finally {
            await db.close();
        }
    },
);
