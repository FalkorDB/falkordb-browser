import { describe, it } from "node:test";
import assert from "node:assert/strict";
import keepSelectedGraphs from "./graphSelection.ts";

const rows = [
    { name: "a", checked: true },
    { name: "b", checked: false },
    { name: "c", checked: true },
];
const kept = (names: string[], from = rows) => [...keepSelectedGraphs(from, names)];

describe("keepSelectedGraphs", () => {
    it("keeps the selection when the list is unchanged", () => {
        assert.deepEqual(kept(["a", "b", "c"]), ["a", "c"]);
    });

    it("drops a selected graph that left the list and keeps the others", () => {
        assert.deepEqual(kept(["b", "c"]), ["c"]);
    });

    it("does not select a new graph", () => {
        assert.deepEqual(kept(["a", "b", "c", "d"]), ["a", "c"]);
    });

    it("follows the graph, not its position, when the list is reordered", () => {
        assert.deepEqual(kept(["c", "b", "a"]), ["c", "a"]);
    });

    it("selects nothing once the list has been emptied, as on a connection switch", () => {
        assert.deepEqual(kept([]), []);
        assert.deepEqual(kept(["a", "b", "c"], []), []);
    });
});
