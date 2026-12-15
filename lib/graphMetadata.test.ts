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
    for (const [type, query] of [
        ["(function)", "CALL dbms.procedures() YIELD name RETURN name AS info"],
        ["(property key)", "CALL db.propertyKeys() YIELD propertyKey RETURN propertyKey AS info"],
        ["(label)", "CALL db.labels() YIELD label RETURN label AS info"],
        ["(relationship type)", "CALL db.relationshipTypes() YIELD relationshipType RETURN relationshipType AS info"],
    ] as const) {
        it(`reads ${type} with GRAPH.RO_QUERY so a deleted graph is never recreated`, async () => {
            const { graph, calls, result } = fakeGraph();
            assert.equal(await readGraphInfo(graph, type), result);
            assert.deepEqual(calls, [{ method: "roQuery", query }]);
        });
    }
});

describe("isGraphInfoType", () => {
    it("accepts exactly the supported types", () => {
        for (const type of GRAPH_INFO_TYPES) assert.equal(isGraphInfoType(type), true);
        for (const type of [null, "", "label", "(index)"]) assert.equal(isGraphInfoType(type), false);
    });
});
