import test, { mock } from "node:test";
import assert from "node:assert/strict";
import type { Graph } from "falkordb";
import { executeCypherBatch } from "./upload-utils.ts";

function makeGraph(
  impl?: (query: string, options?: unknown) => Promise<unknown>
) {
  const querySpy = mock.fn(impl ?? (async () => ({ data: [] })));
  const graph = { query: querySpy } as unknown as Graph;
  return { graph, querySpy };
}

// ---------------------------------------------------------------------------
// executeCypherBatch
// ---------------------------------------------------------------------------

test("executeCypherBatch executes each statement and returns the count", async () => {
  const { graph, querySpy } = makeGraph();

  const count = await executeCypherBatch(
    graph,
    "CREATE (:A); CREATE (:B); MATCH (n) RETURN n;"
  );

  assert.equal(count, 3);
  assert.equal(querySpy.mock.callCount(), 3);
  assert.equal(querySpy.mock.calls[0].arguments[0], "CREATE (:A)");
  assert.equal(querySpy.mock.calls[2].arguments[0], "MATCH (n) RETURN n");
});

test("executeCypherBatch runs no query and returns 0 for a blank batch", async () => {
  const { graph, querySpy } = makeGraph();

  const count = await executeCypherBatch(graph, "  \n ; ; \n");

  assert.equal(count, 0);
  assert.equal(querySpy.mock.callCount(), 0);
});

test("executeCypherBatch stops before the next statement when its ownership check fails", async () => {
  const { graph, querySpy } = makeGraph();
  let checks = 0;
  const lostOwnership = new Error("lock ownership lost");
  await assert.rejects(
    executeCypherBatch(graph, "RETURN 1; RETURN 2;", {
      beforeStatement() {
        checks += 1;
        if (checks === 2) throw lostOwnership;
      },
    }),
    error => error === lostOwnership,
  );
  assert.equal(querySpy.mock.callCount(), 1);
});

test("executeCypherBatch annotates failures with the statement number and stops", async () => {
  let calls = 0;
  const { graph, querySpy } = makeGraph(async () => {
    calls += 1;
    if (calls === 2) throw new Error("syntax error");
    return { data: [] };
  });

  await assert.rejects(
    () => executeCypherBatch(graph, "CREATE (:A); BADSTATEMENT; CREATE (:C)"),
    /Failed to execute Cypher statement 2: syntax error/
  );
  assert.equal(querySpy.mock.callCount(), 2);
});

test("executeCypherBatch rejects a batch containing LOAD CSV without executing anything", async () => {
  const { graph, querySpy } = makeGraph();

  await assert.rejects(
    () =>
      executeCypherBatch(
        graph,
        "CREATE (:A); LOAD CSV FROM 'http://evil.example/x' AS row RETURN row"
      ),
    /Cypher statement 2 must not contain a LOAD CSV clause\./
  );
  assert.equal(querySpy.mock.callCount(), 0);
});

test("executeCypherBatch (.txt) ignores markdown fences, directives, and non-Cypher full-line comments", async () => {
  const { graph, querySpy } = makeGraph();

  const count = await executeCypherBatch(
    graph,
    `
\uFEFF
\`\`\`cypher
// comment line
-- another comment
# heading/comment
:begin
CREATE (:A);
MATCH (n) RETURN n;
\`\`\`
`,
    { sourceExtension: ".txt" }
  );

  assert.equal(count, 2);
  assert.equal(querySpy.mock.callCount(), 2);
  assert.equal(querySpy.mock.calls[0].arguments[0], "CREATE (:A)");
  assert.equal(querySpy.mock.calls[1].arguments[0], "MATCH (n) RETURN n");
});

test("executeCypherBatch (.txt) preserves comment-like lines inside multiline literals", async () => {
  const { graph, querySpy } = makeGraph();
  const query = "CREATE (:N {t:'line1\n#line2\n--line3\n//line4\n```line5\n:commit\nlast'})";

  const count = await executeCypherBatch(graph, `${query};`, { sourceExtension: ".txt" });

  assert.equal(count, 1);
  assert.equal(querySpy.mock.calls[0].arguments[0], query);
});

test("executeCypherBatch (.txt) preserves CRLF line endings inside literals", async () => {
  const { graph, querySpy } = makeGraph();

  await executeCypherBatch(graph, "RETURN 'first\r\n# second\r\nlast';", { sourceExtension: ".txt" });

  assert.equal(querySpy.mock.calls[0].arguments[0], "RETURN 'first\r\n# second\r\nlast'");
});

test("executeCypherBatch (.txt) tracks escaped quotes, backticks and comments across lines", async () => {
  const { graph, querySpy } = makeGraph();
  const batch = [
    "# discarded '",
    "CREATE (:N {t:\"first\\\"",
    "# kept",
    "last\"}); // ignored '",
    "MATCH (n:`first",
    "-- kept",
    "last`) RETURN n;",
    "/* comment with '",
    "# ignored inside block",
    "*/",
    "# discarded",
    "RETURN 1;",
  ].join("\n");

  const count = await executeCypherBatch(graph, batch, { sourceExtension: ".txt" });

  assert.equal(count, 3);
  assert.equal(querySpy.mock.calls[0].arguments[0], "CREATE (:N {t:\"first\\\"\n# kept\nlast\"})");
  assert.equal(querySpy.mock.calls[1].arguments[0], "MATCH (n:`first\n-- kept\nlast`) RETURN n");
  assert.equal(querySpy.mock.calls[2].arguments[0], "RETURN 1");
});

test("executeCypherBatch (.cypher) does not apply txt normalization", async () => {
  const { graph } = makeGraph(async (query) => {
    if (String(query).includes("# comment")) {
      throw new Error("syntax error at #");
    }
    return { data: [] };
  });

  await assert.rejects(
    () => executeCypherBatch(graph, "# comment\nCREATE (:A);", { sourceExtension: ".cypher" }),
    /Failed to execute Cypher statement 1: syntax error at #/
  );
});

test("executeCypherBatch (.txt) keeps unknown colon directives so they fail loudly", async () => {
  const { graph } = makeGraph(async (query) => {
    if (String(query).startsWith(":param")) {
      throw new Error("syntax error at :");
    }
    return { data: [] };
  });

  await assert.rejects(
    () => executeCypherBatch(graph, ":param x => 1\nCREATE (:A);", { sourceExtension: ".txt" }),
    /Failed to execute Cypher statement 1: syntax error at :/
  );
});
