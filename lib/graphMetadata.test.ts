import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { GRAPH_INFO_TYPES, isGraphInfoType, readGraphInfo } from "./graphMetadata.ts";

function fakeGraph() {
    const calls: Array<{ method: "query" | "roQuery"; query: string }> = [];
    const result = { data: [{ info: "x" }] };
    return {
        calls,
        result,
        graph: {
            query: async (query: string) => { calls.push({ method: "query", query }); return result; },
            roQuery: async (query: string) => { calls.push({ method: "roQuery", query }); return result; },
        },
    };
}

describe("readGraphInfo", () => {
    for (const [type, procedure] of [
        ["(function)", "dbms.procedures()"],
        ["(property key)", "db.propertyKeys()"],
        ["(label)", "db.labels()"],
        ["(relationship type)", "db.relationshipTypes()"],
    ] as const) {
        it(`reads ${type} with GRAPH.RO_QUERY so a deleted graph is never recreated`, async () => {
            const { graph, calls, result } = fakeGraph();
            assert.equal(await readGraphInfo(graph, type), result);
            assert.equal(calls.length, 1);
            assert.equal(calls[0].method, "roQuery");
            assert.match(calls[0].query, new RegExp(`^CALL ${procedure.replace(/[.()]/g, "\\$&")} YIELD \\w+ RETURN \\w+ AS info$`));
        });
    }
});

describe("isGraphInfoType", () => {
    it("accepts exactly the supported types", () => {
        for (const type of GRAPH_INFO_TYPES) assert.equal(isGraphInfoType(type), true);
        for (const type of [null, "", "label", "(index)"]) assert.equal(isGraphInfoType(type), false);
    });
});
