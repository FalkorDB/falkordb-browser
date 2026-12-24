import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { hasLoadCsvKeywords } from "./readOnlyLoadCsv.ts";

const read = "LOAD CSV WITH HEADERS FROM 'file://probe.csv' AS row RETURN row.secret";

describe("hasLoadCsvKeywords", () => {
    it("finds the clause in any case and spacing, and inside CALL or UNION", () => {
        for (const query of [
            read,
            "load   csv FROM 'https://example.com/x.csv' AS r RETURN r",
            "LoAd\tCsV FROM 'file://x' AS r RETURN r",
            "LOAD\r\nCSV FROM 'file://x' AS r RETURN r",
            "CALL { LOAD CSV FROM 'file://x' AS r RETURN r } RETURN 1",
            "MATCH (n) RETURN 1 AS v UNION LOAD CSV FROM 'file://x' AS r RETURN 1 AS v",
            "(LOAD CSV FROM 'file://x' AS r RETURN r)",
        ]) assert.equal(hasLoadCsvKeywords(query), true, query);
    });

    it("finds it across comments between the words, as the servers accept", () => {
        assert.equal(hasLoadCsvKeywords(read.replace("LOAD CSV", "LOAD/* x */CSV")), true);
        assert.equal(hasLoadCsvKeywords(read.replace("LOAD CSV", "LOAD // x\nCSV")), true);
        assert.equal(hasLoadCsvKeywords(read.replace("LOAD CSV", "LOAD /* a */ /* b */ CSV")), true);
    });

    it("finds it after a `//` comment that holds a CR and a quote (a naive scanner hides it in a string)", () => {
        assert.equal(hasLoadCsvKeywords(`//\r'\n${read}`), true);
    });

    it("finds it after characters that grow when uppercased (ß → SS, ﬀ → FF)", () => {
        assert.equal(hasLoadCsvKeywords(`// ß\n${read}`), true);
        assert.equal(hasLoadCsvKeywords(`// ﬀﬀﬀ\n${read}`), true);
        assert.equal(hasLoadCsvKeywords(`RETURN 'ß' AS x UNION ${read}`), true);
        assert.equal(hasLoadCsvKeywords(`ßLOAD CSV FROM 'file://x' AS r RETURN r`), true);
        assert.equal(hasLoadCsvKeywords("RETURN 'ß' AS loadß"), false);
    });

    it("finds it glued to a CYPHER parameter, which FalkorDB 4.x reads as `p=1` then LOAD CSV", () => {
        for (const value of ["1", "true", "null", "1.5", "x"]) {
            assert.equal(hasLoadCsvKeywords(`CYPHER p=${value}${read}`), true, value);
        }
        assert.equal(hasLoadCsvKeywords("RETURN 'upLOAD csv' AS text"), true);
    });

    it("fails closed: a mention in a string or comment counts too", () => {
        assert.equal(hasLoadCsvKeywords("RETURN 'LOAD CSV' AS text"), true);
        assert.equal(hasLoadCsvKeywords("MATCH (n) // LOAD CSV\nRETURN n"), true);
    });

    it("needs LOAD and CSV as words of their own, with something between them", () => {
        for (const query of [
            "MATCH (n) RETURN n",
            "MATCH (n) RETURN n.loadCsv",
            "MATCH (n) RETURN n.LOADCSV",
            "RETURN 'uploadCsv' AS x",
            "MATCH (n:Download) RETURN n.csvFile",
            "MATCH (n) WHERE n.load > 1 RETURN n.csv2",
            "RETURN 1 AS LOAD",
            "MATCH (n) RETURN n.LOADX, n.CSV",
            "LOAD CSVX",
            "LOAD x CSV",
        ]) assert.equal(hasLoadCsvKeywords(query), false, query);
    });

    it("stops at an unclosed comment instead of reading past the end", () => {
        assert.equal(hasLoadCsvKeywords("LOAD /* never closed CSV"), false);
        assert.equal(hasLoadCsvKeywords("LOAD // to the end, CSV"), false);
        assert.equal(hasLoadCsvKeywords("LOAD /"), false);
    });

    it("stays linear on input built to make a scan backtrack or repeat itself", () => {
        for (const query of [
            `LOAD ${"//".repeat(160000)}`,
            "LOAD ".repeat(64000),
            // Every LOAD opens a comment that never closes, or a line comment.
            `RETURN '${"LOAD /* ".repeat(40000)}' AS t`,
            `RETURN '${"LOAD // ".repeat(40000)}' AS t`,
        ]) {
            const start = performance.now();
            assert.equal(hasLoadCsvKeywords(query), false);
            assert.ok(performance.now() - start < 1000, `${query.slice(0, 20)}… (${query.length} B)`);
        }
    });
});
