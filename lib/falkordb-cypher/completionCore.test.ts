import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { collectCandidates } from "./completionCore.ts";
import type { FalkorSchema } from "./falkordbSpec.ts";

const schema: FalkorSchema = {
  labels: ["Person", "Person", "Book"],
  relationshipTypes: ["KNOWS"],
  propertyKeys: ["name"],
  procedures: ["db.labels", "algo.pageRank"],
  functions: ["my.fn", "my.fn"],
  parameters: ["p"],
};

describe("Cypher completion candidates", () => {
  it("offers deduplicated live labels while typing an incomplete node pattern", () => {
    const text = "MATCH (n:Per";
    const candidates = collectCandidates(text, { line: 1, column: 11 }, schema);

    assert.deepEqual(candidates.map(({ label, kind }) => [label, kind]), [
      ["Person", "label"],
      ["Book", "label"],
    ]);
  });

  it("offers live procedures, algorithms, built-ins, and UDFs in CALL context", () => {
    const candidates = collectCandidates("CALL db.", { line: 1, column: 8 }, schema);
    const byLabel = new Map(candidates.map((candidate) => [candidate.label, candidate]));

    assert.equal(byLabel.get("db.labels()")?.kind, "procedure");
    assert.equal(byLabel.get("algo.pageRank()")?.kind, "algorithm");
    assert.equal(byLabel.get("count()")?.kind, "function");
    assert.equal(byLabel.get("my.fn()")?.kind, "function");
    assert.equal(byLabel.get("db.labels()")?.isSnippet, true);
    assert.equal(byLabel.has("db.idx.fulltext.createNodeIndex()"), false);
    assert.equal(candidates.filter(({ label }) => label === "my.fn()").length, 1);
  });

  it("offers live relationship types while typing a relationship pattern", () => {
    const query = "MATCH ()-[r:K";
    const candidates = collectCandidates(query, { line: 1, column: query.length }, schema);

    assert.ok(candidates.some(({ label, kind }) => label === "KNOWS" && kind === "relationshipType"));
  });

  it("offers live property keys while typing a property lookup", () => {
    const query = "MATCH (n) RETURN n.na";
    const candidates = collectCandidates(query, { line: 1, column: query.length }, schema);

    assert.ok(candidates.some(({ label, kind }) => label === "name" && kind === "propertyKey"));
  });

  it("returns grammar-valid keywords without unrelated schema candidates", () => {
    const candidates = collectCandidates("MATCH (n) ", { line: 1, column: 10 }, schema);

    assert.ok(candidates.some(({ label, kind }) => label === "WHERE" && kind === "keyword"));
    assert.ok(candidates.every(({ kind }) => kind === "keyword"));
  });

  it("resolves completion context using the caret line and 0-based column", () => {
    // Line 1 ends with a space so its end-of-line caret (column 10) follows a complete pattern.
    const text = "MATCH (n) \nRETURN n";
    const returnCandidates = collectCandidates(text, { line: 2, column: 8 }, schema);
    assert.ok(returnCandidates.some(({ label, kind }) => label === "my.fn()" && kind === "function"));
    assert.ok(returnCandidates.some(({ label, kind }) => label === "DISTINCT" && kind === "keyword"));

    const patternCandidates = collectCandidates(text, { line: 1, column: 10 }, schema);
    assert.ok(patternCandidates.some(({ label, kind }) => label === "WHERE" && kind === "keyword"));
    assert.ok(patternCandidates.every(({ kind }) => kind === "keyword"));
  });

  it("uses the previous token's context when the caret is before a same-line token", () => {
    const text = "MATCH (n)  RETURN n";
    const candidates = collectCandidates(text, { line: 1, column: 10 }, schema);

    assert.ok(candidates.some(({ label, kind }) => label === "WHERE" && kind === "keyword"));
  });

  it("offers top-level keywords in an empty document", () => {
    const candidates = collectCandidates("", { line: 1, column: 0 }, schema);

    assert.ok(candidates.some(({ label, kind }) => label === "MATCH" && kind === "keyword"));
    assert.ok(candidates.every(({ kind }) => kind === "keyword"));
  });
});
