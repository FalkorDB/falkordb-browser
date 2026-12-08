// Drift-guard smoke tests for the Cypher error catalog against a REAL FalkorDB.
//
// For every DriftCase we run its query on a live server and assert that the catalog
// still recognizes the resulting message — i.e. the server wording hasn't drifted away
// from our regexes. This is the early-warning system for a FalkorDB rewording: if a
// message changes, this fails loudly instead of users silently losing their hint.
//
// Gated like the other smoke tests:
//   * FALKORDB_SMOKE unset            → skipped (safe to run anywhere).
//   * FALKORDB_SMOKE=1, cannot connect → FAIL (a misconfigured CI job can't pass
//                                        vacuously).
//
// Run locally:
//   docker run -d -p 6379:6379 falkordb/falkordb
//   FALKORDB_SMOKE=1 npm run test:smoke

import { test } from "node:test";
import assert from "node:assert/strict";
import { FalkorDB } from "falkordb";
import { randomUUID } from "node:crypto";
import { runQuery } from "../app/api/run-query.ts";
import { computeEditorDiagnostics } from "./cypherDiagnostics.ts";
import { getCypherErrorHint, parseSyntaxError } from "./cypherErrors.ts";
import { DRIFT_CASES } from "./cypherErrorDriftCases.ts";

const ENABLED = process.env.FALKORDB_SMOKE === "1";
const URL = process.env.FALKORDB_URL ?? "redis://localhost:6379";
const REDACTED_URL = (() => {
  try {
    const parsed = new globalThis.URL(URL);
    if (parsed.username) parsed.username = "***";
    if (parsed.password) parsed.password = "***";
    return parsed.toString();
  } catch {
    return URL.replace(/\/\/[^@]+@/, "//***:***@");
  }
})();

test(
  "every DRIFT_CASE still matches live FalkorDB error wording",
  { skip: ENABLED ? false : "set FALKORDB_SMOKE=1 (and run a FalkorDB) to enable" },
  async () => {
    let db!: FalkorDB;
    try {
      db = await FalkorDB.connect({ url: URL });
    } catch (error) {
      assert.fail(`FALKORDB_SMOKE=1 but could not connect to ${REDACTED_URL}: ${(error as Error).message}`);
    }

    const graphName = `smoke_cypher_errors_${Date.now()}`;
    try {
      const connection = await db.connection;
      const modules = await connection.sendCommand(["MODULE", "LIST"]);
      assert.ok(Array.isArray(modules), "MODULE LIST did not return an array");
      const graphModule = modules.find((module) => {
        if (!Array.isArray(module)) return false;
        const index = module.indexOf("name");
        return index >= 0 && module[index + 1] === "graph";
      });
      assert.ok(Array.isArray(graphModule), "MODULE LIST did not contain a graph module");
      const versionIndex = graphModule.indexOf("ver");
      const version = graphModule[versionIndex + 1];
      assert.ok(versionIndex >= 0 && typeof version === "number",
        "MODULE LIST did not contain a graph module version");
      const line = Math.floor(version / 10000).toString();
      assert.ok(line === "4" || line === "6", `unsupported FalkorDB server line: ${line}`);
      if (process.env.FALKORDB_LINE !== undefined) {
        assert.equal(line, process.env.FALKORDB_LINE, "FALKORDB_LINE does not match the connected server");
      }

      const graph = db.selectGraph(graphName);
      // Seed a node so MATCH-based queries operate on real data rather than an empty graph.
      await graph.query("CREATE (:Person {name:'a'})");

      for (const { id, query: commonQuery, query6, expectedMessage } of DRIFT_CASES) {
        const query: string = line === "6" && query6 ? query6 : commonQuery;
        let message = "";
        let succeeded = false;
        try {
          await graph.query(query);
          succeeded = true;
        } catch (error) {
          message = (error as Error).message;
        }
        const expected = expectedMessage instanceof RegExp
          ? expectedMessage
          : line === "6" ? expectedMessage[6] : expectedMessage[4];
        if (!expected) {
          assert.ok(succeeded, `[${id}] expected query to succeed on FalkorDB ${line}.x: ${query}`);
          continue;
        }
        assert.ok(!succeeded, `expected query to error but it succeeded: ${query}`);

        assert.match(
          message,
          expected,
          `[${id}] live wording drifted for query ${JSON.stringify(query)}: ${JSON.stringify(message)}`
        );

        const hint = getCypherErrorHint(message, { query });
        assert.equal(
          hint?.id,
          id,
          `[${id}] catalog no longer recognizes live message ${JSON.stringify(message)} (got ${JSON.stringify(hint?.id)})`
        );
      }
    } finally {
      await db.selectGraph(graphName).delete().catch(() => {});
      await db.close().catch(() => {});
    }
  }
);

test(
  "syntax errors are parsed from the live server's response",
  { skip: ENABLED ? false : "set FALKORDB_SMOKE=1 (and run a FalkorDB) to enable" },
  async () => {
    const db = await FalkorDB.connect({ url: URL });
    const graph = db.selectGraph(`smoke_syntax_errors_${randomUUID()}`);
    const query = "CREATE INDEX FOR (p:Person) ON (p.m.n)";
    try {
      await graph.query("CREATE (:Person)");
      await assert.rejects(graph.query(query), (error: Error) => {
        const parsed = parseSyntaxError(error.message, query);
        assert.ok(parsed, `unrecognized live syntax error: ${error.message}`);
        assert.match(parsed.message, /Invalid input|Unexpected/i);
        assert.ok(parsed.context.length > 0);
        return true;
      });
    } finally {
      try {
        await graph.delete();
      } finally {
        await db.close();
      }
    }
  },
);

test(
  "syntax diagnostics identify the invalid token after whitespace and Unicode",
  { skip: ENABLED ? false : "set FALKORDB_SMOKE=1 (and run a FalkorDB) to enable" },
  async () => {
    const db = await FalkorDB.connect({ url: URL });
    const graph = db.selectGraph(`smoke_syntax_positions_${randomUUID()}`);
    const cases = [
      ["RETURN 1+)", ")"],
      ["RETURN 1 +    )", ")"],
      ['RETURN "é" + )', ")"],
      ['RETURN "😀" + )', ")"],
      ['RETURN "😀"\n + )', ")"],
      ["RETURN 1\r\n + )", ")"],
      ...["]", "}", ",", ":", "=", "*", "/", ".", "<>", "|"].map(
        (token) => [`RETURN 1 +    ${token}`, token],
      ),
    ];
    try {
      await graph.query("CREATE (:SyntaxProbe)");
      for (const [query, token] of cases) {
        await assert.rejects(graph.query(query), (error: Error) => {
          const parsed = parseSyntaxError(error.message, query);
          assert.ok(parsed, `unrecognized live syntax error: ${error.message}`);
          const beforeToken = query.slice(0, query.indexOf(token)).split("\n");
          assert.equal(parsed.line, beforeToken.length, query);
          assert.equal(parsed.column, beforeToken.at(-1)!.length + 1, query);
          assert.ok(parsed.context.slice(parsed.contextOffset).startsWith(token), query);
          const diagnostic = computeEditorDiagnostics(query, error.message).diagnostics[0];
          assert.ok(diagnostic, query);
          assert.deepEqual(
            [diagnostic.startLineNumber, diagnostic.startColumn, diagnostic.endColumn],
            [parsed.line, parsed.column, parsed.column + 1],
            query,
          );
          return true;
        });
      }
    } finally {
      try {
        await graph.delete();
      } finally {
        await db.close();
      }
    }
  },
);

test(
  "graph recreation does not reuse stale 6.x labels or properties",
  { skip: ENABLED ? false : "set FALKORDB_SMOKE=1 (and run FalkorDB 6.2.1+) to enable" },
  async () => {
    let db!: FalkorDB;
    try {
      db = await FalkorDB.connect({ url: URL });
    } catch (error) {
      assert.fail(`FALKORDB_SMOKE=1 but could not connect to ${REDACTED_URL}: ${(error as Error).message}`);
    }

    const graphName = `smoke_stale_labels_${randomUUID().replaceAll("-", "")}`;
    let otherDb: FalkorDB | undefined;
    let graphExists = false;
    try {
      const graph = db.selectGraph(graphName);
      await runQuery(graph, "CREATE (:Person {name:'Heat'})", false);
      graphExists = true;
      const before = await runQuery(graph, "MATCH (n) RETURN n", false);
      assert.deepEqual(before.data, [{
        n: { id: 0, labels: ["Person"], properties: { name: "Heat" } },
      }]);
      otherDb = await FalkorDB.connect({ url: URL });
      const otherGraph = otherDb.selectGraph(graphName);
      await otherGraph.delete();
      graphExists = false;
      await runQuery(otherGraph, "CREATE (:Movie {title:'Heat'})", false);
      graphExists = true;

      const result = await runQuery(graph, "MATCH (n) RETURN n", false);
      assert.equal(result.data?.length, 1);
      const row = result.data[0];
      assert.ok(row && typeof row === "object" && "n" in row);
      const node = row.n;
      assert.ok(node && typeof node === "object" && "labels" in node && "properties" in node);
      assert.deepEqual(node.labels, ["Movie"]);
      assert.deepEqual(node.properties, { title: "Heat" });
    } finally {
      try {
        if (graphExists) await db.selectGraph(graphName).delete();
      } finally {
        try {
          await otherDb?.close();
        } finally {
          await db.close();
        }
      }
    }
  }
);
