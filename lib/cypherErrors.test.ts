import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  getCypherErrorHint,
  parseSyntaxError,
  enrichSyntaxMessage,
  SYNTAX_ERROR_HINT,
  CYPHER_ERROR_IDS,
  HINT_LINKS,
} from "./cypherErrors.ts";
import { DRIFT_CASES, NOT_DRIFT_TESTABLE } from "./cypherErrorDriftCases.ts";

// Frozen sample strings: the FalkorDB error templates from src/errors/error_msgs.h
// rendered with representative substitutions. These are NOT live server output, so
// the test never depends on a running server build.
const RECOGNIZED_SAMPLES: Array<{ message: string; id: string; needle: string }> = [
    { message: "'x' not defined", id: "undefined-variable", needle: "in scope" },
    { message: "Unknown function 'foo'", id: "unknown-function", needle: "function name" },
    { message: "Type mismatch: expected Integer but was String", id: "type-mismatch", needle: "toInteger" },
    { message: "Division by zero", id: "division-by-zero", needle: "denominator" },
    { message: "Can't use aggregate functions inside of aggregate functions.", id: "nested-aggregation", needle: "separate WITH" },
    { message: "WITH clause projections must be aliased", id: "with-missing-alias", needle: "AS" },
    { message: "RETURN * is not allowed when there are no variables in scope", id: "return-star-no-vars", needle: "at least one variable" },
    { message: "Variable length path, maximum number of hops must be greater or equal to minimum number of hops.", id: "var-length-range", needle: "[*1..3]" },
    { message: "Only directed relationships are supported in CREATE", id: "create-directed-relationship", needle: "(a)-[:REL]->(b)" },
    { message: "Error: query with more than one statement is not supported.", id: "multiple-statements", needle: "single statement" },
    { message: "unique constraint violation on node of type Person", id: "unique-constraint", needle: "MERGE" },
    { message: "mandatory constraint violation: node with label Person missing property name", id: "mandatory-constraint", needle: "existence" },
    { message: "Procedure `db.idx.fulltext.queryNodes` is not registered", id: "procedure-not-registered", needle: "spelling" },
    { message: "Query timed out", id: "query-timed-out", needle: "timeout" },
    { message: "Query's mem consumption exceeded capacity", id: "mem-consumption", needle: "LIMIT" },
    { message: "Write queue is full: cannot accept additional write queries at this time. Please retry later.", id: "write-queue-full", needle: "retry" },
    { message: "The bound variable 'n' can't be redeclared in a CREATE clause", id: "redeclared-variable", needle: "different name" },
    { message: "Error: Multiple result columns with the same name are not supported.", id: "duplicate-result-column", needle: "distinct alias" },
    { message: "The alias 'a' was specified for both a node and a relationship.", id: "same-alias-node-rel", needle: "Rename" },
    { message: "Cannot use the same relationship variable 'r' for multiple patterns.", id: "same-rel-var-multiple", needle: "own name" },
    { message: "All sub queries in a UNION must have the same column names.", id: "union-mismatched-returns", needle: "same column names" },
    { message: "Invalid combination of UNION and UNION ALL.", id: "union-combination", needle: "one or the other" },
    { message: "Query cannot conclude with MATCH (must be a RETURN clause, an update clause, a procedure call or a non-returning subquery)", id: "query-missing-return", needle: "must end with RETURN" },
    { message: "Unexpected clause following RETURN", id: "clause-after-return", needle: "Nothing can follow" },
    { message: "A WITH clause is required to introduce a MATCH clause after an OPTIONAL MATCH.", id: "missing-with-after-optional-match", needle: "OPTIONAL MATCH" },
    { message: "A WITH clause is required to introduce MATCH after an updating clause.", id: "missing-with-after-update", needle: "add a WITH" },
    { message: "DELETE can only be called on nodes, paths and relationships", id: "delete-invalid-target", needle: "REMOVE" },
    { message: "FalkorDB does not currently support non-alias references on the left-hand side of SET expressions", id: "set-non-alias-lhs", needle: "left side of SET" },
    { message: "Error: Only updating clauses may reside in FOREACH", id: "foreach-non-updating", needle: "updating clauses" },
    { message: "Property values can only be of primitive types or arrays of primitive types", id: "invalid-property-value", needle: "primitives" },
    { message: "WITH imports in CALL {} must consist of only simple references to outside variables", id: "call-import-simple-refs", needle: "plain variables" },
    { message: "Missing parameters", id: "missing-parameters", needle: "parameter" },
    { message: "Integer overflow '999999999999999999999999999999'", id: "integer-overflow", needle: "64-bit" },
    { message: "Exactly one relationship type must be specified for each relation in a CREATE pattern.", id: "create-one-rel-type", needle: "exactly one type" },
    { message: "URI to CSV must be a string", id: "csv-uri-not-string", needle: "evaluate to a string" },
    { message: "Unsupported URI", id: "csv-unsupported-uri", needle: "https://" },
    { message: "Error opening CSV URI: file://missing.csv", id: "csv-open-failed", needle: "import folder" },
    { message: "Failed reading CSV header row", id: "csv-header-read-failed", needle: "FIELDTERMINATOR" },
  ];

// Frozen live 6.2.1 messages (identical on 6.4.0) for every drift case with a 6.x-specific expectation
// (produced by the drift-case query, or by `query6` when set).
const SIX_X_SAMPLES: Array<{ message: string; id: string; query?: string }> = [
  { message: "Unknown function 'db.nope'", id: "procedure-not-registered", query: "CALL db.nope()" },
  { message: "Delete type mismatch, expecting either Node or Relationship.", id: "delete-invalid-target" },
  {
    message: "Invalid input 'RETURN': expected ')', errCtx: MATCH (n) FOREACH (x IN [1] | RETURN x), pos 29",
    id: "foreach-non-updating",
    query: "MATCH (n) FOREACH (x IN [1] | RETURN x)",
  },
  { message: "WITH imports in CALL {} must consist of only simple references to outside variables", id: "call-import-simple-refs" },
  { message: "Parameter p not found", id: "missing-parameters" },
  { message: "File path must be a string", id: "csv-uri-not-string" },
  { message: "File path must start with 'file://' prefix", id: "csv-unsupported-uri" },
  { message: "Failed to canonicalize import folder path '/var/lib/FalkorDB/import/': No such file or directory (os error 2)", id: "csv-open-failed" },
];

describe("getCypherErrorHint — recognized FalkorDB errors", () => {
  RECOGNIZED_SAMPLES.forEach(({ message, id, needle }) => {
    it(`recognizes ${id}`, () => {
      const result = getCypherErrorHint(message);
      assert.ok(result, `expected a hint for ${JSON.stringify(message)}`);
      assert.equal(result.id, id);
      assert.ok(
        result.hint.includes(needle),
        `hint for ${id} (${JSON.stringify(result.hint)}) should mention ${JSON.stringify(needle)}`
      );
    });
  });
});

describe("getCypherErrorHint — 6.x CSV DNS failures", () => {
  it("classifies DNS resolution failures and advises checking database-side reachability", () => {
    const result = getCypherErrorHint("DNS resolution failed for 'example.invalid'");

    assert.ok(result);
    assert.equal(result.id, "csv-open-failed");
    assert.match(result.hint, /reachable from the database/i);
  });
});

describe("getCypherErrorHint — unrecognized messages return undefined", () => {
  // The raw message is a mixed bucket: connection/auth/Redis/API/chat errors must
  // NOT false-positive into a Cypher hint.
  const negatives = [
    "",
    "Request failed",
    "Network or server error",
    "ECONNREFUSED 127.0.0.1:6379",
    "NOAUTH Authentication required.",
    "WRONGPASS invalid username-password pair",
    "READONLY You can't write against a read only replica.",
    "Graph my-graph already exists",
    "An unexpected error occurred. Please try again.",
    "Cannot connect to Ollama",
    "Invalid API key",
  ];

  negatives.forEach((message) => {
    it(`returns undefined for ${JSON.stringify(message)}`, () => {
      assert.equal(getCypherErrorHint(message), undefined);
    });
  });
});

describe("getCypherErrorHint — hints never echo the underlying message", () => {
  it("does not interpolate the variable name into the hint", () => {
    const result = getCypherErrorHint("'super_secret_var' not defined");
    assert.ok(result);
    assert.ok(!result.hint.includes("super_secret_var"));
  });
});

describe("getCypherErrorHint — disambiguates near-miss wordings", () => {
  it("does not mistake a namespaced function for a procedure", () => {
    assert.equal(
      getCypherErrorHint("Unknown function 'db.nope'", { query: "RETURN db.nope()" })?.id,
      "unknown-function",
    );
  });

  it("does not read CALL or FOREACH inside a backtick identifier as a clause", () => {
    assert.equal(
      getCypherErrorHint("Unknown function 'db.nope'", { query: "RETURN 1 AS `CALL db.nope(`, db.nope()" })?.id,
      "unknown-function",
    );
    assert.notEqual(
      getCypherErrorHint("Invalid input 'RETURN': expected ')'", { query: "RETURN `FOREACH (x | RETURN` AS y, foo(RETURN" })?.id,
      "foreach-non-updating",
    );
  });

  it("does not attribute an outer WITH alias error to an unrelated CALL", () => {
    const query = "WITH 1 + 1 CALL { RETURN 1 AS y } RETURN y";
    const message = `WITH clause projections must be aliased, errCtx: ${query}, pos 10`;
    assert.equal(getCypherErrorHint(message, { query })?.id, "with-missing-alias");
  });

  it("does not classify a generic parser error as a FOREACH error", () => {
    assert.notEqual(
      getCypherErrorHint("Invalid input 'RETURN': expected ')', errCtx: RETURN foo(RETURN, pos 11")?.id,
      "foreach-non-updating",
    );
  });
  it("reports the alias error before a CALL import can be validated", () => {
    const r = getCypherErrorHint(
      "WITH clause projections must be aliased, errCtx: WITH x + 1",
      { query: "WITH 1 AS x CALL { WITH x + 1 RETURN 1 AS y } RETURN y" }
    );
    assert.equal(r?.id, "with-missing-alias");
  });

  SIX_X_SAMPLES.forEach(({ message, id, query }) => {
    it(`recognizes 6.x wording for ${id}`, () => {
      assert.equal(getCypherErrorHint(message, { query })?.id, id);
    });
  });

  it("recognizes the 6.x file-path variant of a CSV open failure", () => {
    assert.equal(
      getCypherErrorHint("Failed to canonicalize file path '/var/lib/FalkorDB/import/missing.csv': No such file or directory (os error 2)")?.id,
      "csv-open-failed",
    );
  });

  // The two "WITH clause is required" variants differ only by their trailing phrase;
  // each must resolve to its own id (and never shadow the other) regardless of order.
  it("introduce-after-OPTIONAL-MATCH resolves to the optional-match id", () => {
    const r = getCypherErrorHint(
      "A WITH clause is required to introduce a MATCH clause after an OPTIONAL MATCH."
    );
    assert.equal(r?.id, "missing-with-after-optional-match");
  });

  it("introduce-after-updating-clause resolves to the update id", () => {
    const r = getCypherErrorHint(
      "A WITH clause is required to introduce MATCH after an updating clause."
    );
    assert.equal(r?.id, "missing-with-after-update");
  });

  it("a returning-subquery variant still resolves to query-missing-return", () => {
    const r = getCypherErrorHint(
      "Query cannot conclude with a returning subquery (must be a RETURN clause, an update clause, a procedure call or a non-returning subquery)"
    );
    assert.equal(r?.id, "query-missing-return");
  });
});

describe("parseSyntaxError", () => {
  it("parses message, position, and context from the FalkorDB parser format", () => {
    const raw =
      "errMsg: Invalid input 'X' line: 2, column: 5, offset: 9 errCtx: MATCH (X errCtxOffset: 7";
    const info = parseSyntaxError(raw);
    assert.ok(info);
    assert.equal(info.message, "Invalid input 'X'");
    assert.equal(info.line, 2);
    assert.equal(info.column, 5);
    assert.equal(info.context, "MATCH (X");
    assert.equal(info.contextOffset, 7);
  });

  it("tolerates a multiline message body", () => {
    const raw =
      "errMsg: line one\nline two line: 1, column: 1, offset: 0 errCtx: ctx errCtxOffset: 0";
    const info = parseSyntaxError(raw);
    assert.ok(info);
    assert.equal(info.message, "line one\nline two");
  });

  it("clamps zero line/column up to 1", () => {
    const raw = "errMsg: oops line: 0, column: 0, offset: 0 errCtx: c errCtxOffset: 0";
    const info = parseSyntaxError(raw);
    assert.ok(info);
    assert.equal(info.line, 1);
    assert.equal(info.column, 1);
  });

  it("converts 4.x byte columns and context offsets to UTF-16 offsets", () => {
    const query = 'RETURN "😀" + )';
    const raw = `errMsg: Invalid input ')' line: 1, column: 17, offset: 16 errCtx: ${query} errCtxOffset: 16`;
    assert.deepEqual(parseSyntaxError(raw, query), {
      message: "Invalid input ')'",
      line: 1,
      column: 15,
      context: query,
      contextOffset: 14,
    });

    it("preserves an invalid 4.x byte context offset when it cannot be converted", () => {
      const raw = "errMsg: Invalid input line: 1, column: 1, offset: 1 errCtx: 😀 errCtxOffset: 1";
      assert.equal(parseSyntaxError(raw)?.contextOffset, 1);
    });
  });

  it("locates a 6.x invalid token after preceding whitespace", () => {
    const query = "MATCH (n RETURN n";
    const raw = "Invalid input 'RETURN': expected ')', errCtx: MATCH (n RETURN n, pos 8";
    assert.deepEqual(parseSyntaxError(raw, query), {
      message: "Invalid input 'RETURN': expected ')'",
      line: 1,
      column: 10,
      context: query,
      contextOffset: 9,
    });
  });

  it("locates 6.x named punctuation tokens after preceding whitespace", () => {
    for (const [name, token] of [
      ["LParen", "("], ["LBrace", "["], ["LBracket", "{"],
      ["RBrace", "]"], ["RBracket", "}"], ["Comma", ","], ["Semicolon", ";"],
      ["Colon", ":"], ["Equal", "="], ["Star", "*"], ["Slash", "/"], ["Dot", "."],
      ["NotEqual", "<>"], ["Pipe", "|"],
    ]) {
      const query = `RETURN 1 +    ${token}`;
      const raw = `Invalid input ${name}, errCtx: ${query}, pos 10`;
      assert.equal(parseSyntaxError(raw, query)?.contextOffset, query.indexOf(token), name);
    }
  });

  it("preserves a 6.x error that explicitly identifies whitespace", () => {
    const query = "RET URN 1";
    const raw = "Invalid input ' ': expected RETURN, errCtx: RET URN 1, pos 3";
    assert.equal(parseSyntaxError(raw, query)?.contextOffset, 3);
  });

  it("does not advance a 6.x position when the reported token does not match", () => {
    const raw = "Invalid input 'RETURN': expected ')', errCtx: MATCH (n OTHER n, pos 8";
    assert.equal(parseSyntaxError(raw)?.contextOffset, 8);
    const unknown = "Invalid input UnknownToken, errCtx: RETURN 1 + ), pos 10";
    assert.equal(parseSyntaxError(unknown)?.contextOffset, 10);
  });

  it("parses FalkorDB 6 syntax errors and locates their byte position in the original query", () => {
    const query = "WITH 1 AS x\nRETURN x + )";
    const raw = "Invalid input RParen, errCtx: WITH 1 AS x RETURN x + ), pos 22";
    assert.deepEqual(parseSyntaxError(raw, query), {
      message: "Invalid input RParen",
      context: query,
      contextOffset: 23,
      line: 2,
      column: 12,
    });
  });

  it("converts a 6.x UTF-8 byte position to a JavaScript character offset", () => {
    const query = 'RETURN "😀" + )';
    const raw = 'Invalid input RParen, errCtx: RETURN "😀" + ), pos 15';
    assert.deepEqual(parseSyntaxError(raw, query), {
      message: "Invalid input RParen",
      context: query,
      contextOffset: 14,
      line: 1,
      column: 15,
    });

  });

  it("maps a truncated live 6.x context to its absolute query position", () => {
    const query = `RETURN ${"1+".repeat(100)} )`;
    const raw = `Invalid input RParen, errCtx: ...${"1+".repeat(40)} ), pos 207`;
    const parsed = parseSyntaxError(raw, query);
    assert.ok(parsed);
    assert.equal(parsed.context, query);
    assert.equal(parsed.contextOffset, query.length - 1);
    assert.equal(parsed.column, query.length);
  });

  it("maps a context truncated on both sides and rejects a different excerpt", () => {
    const query = `RETURN ${"a".repeat(100)} + ) ${"z".repeat(120)}`;
    const excerpt = `...${"a".repeat(78)} + ) ${"z".repeat(77)}...`;
    const raw = `Invalid input RParen, errCtx: ${excerpt}, pos 109`;
    assert.equal(parseSyntaxError(raw, query)?.contextOffset, query.indexOf(")"));
    assert.equal(parseSyntaxError(raw.replace("a".repeat(78), "b".repeat(78)), query), null);
  });

  it("rounds a truncated UTF-8 window start to a character boundary", () => {
    const query = `RETURN ${"😀".repeat(30)} + )`;
    const raw = `Invalid input RParen, errCtx: ...${"😀".repeat(20)} + ), pos 129`;
    assert.equal(parseSyntaxError(raw, query)?.contextOffset, query.indexOf(")"));
  });

  it("validates the whole executed-query excerpt and its truncation markers", () => {
    const query = `RETURN ${"a".repeat(100)} + ) ${"z".repeat(120)}`;
    const excerpt = `...${"a".repeat(78)} + ) ${"z".repeat(77)}...`;
    const raw = `Invalid input RParen, errCtx: ${excerpt}, pos 109`;
    assert.equal(parseSyntaxError(raw, query, { exactContext: true })?.contextOffset, query.indexOf(")"));
    assert.equal(parseSyntaxError(raw.replace("z".repeat(77), "x".repeat(77)), query, { exactContext: true }), null);
    assert.equal(parseSyntaxError(raw.replace("z".repeat(77) + "...", "z".repeat(77)), query, { exactContext: true }), null);
    assert.equal(parseSyntaxError(raw.replace("z".repeat(77), "x".repeat(77)), query), null);
  });

  it("validates an exact excerpt with UTF-8 characters at both window boundaries", () => {
    const query = `AAA😀${"b".repeat(77)})${"c".repeat(78)}😀z`;
    const excerpt = `...😀${"b".repeat(77)})${"c".repeat(78)}😀...`;
    const raw = `Invalid input RParen, errCtx: ${excerpt}, pos 84`;
    assert.equal(parseSyntaxError(raw, query, { exactContext: true })?.contextOffset, 82);
    assert.equal(parseSyntaxError(raw.replace("...😀", "😀"), query, { exactContext: true }), null);
  });

  it("accepts a full long context from a 6.x server without windowing", () => {
    const query = `RETURN ${"a".repeat(200)} + )`;
    const raw = `Invalid input RParen, errCtx: ${query}, pos 209`;
    assert.equal(parseSyntaxError(raw, query)?.contextOffset, query.indexOf(")"));
  });

  it("does not interpret a literal leading ellipsis as a truncation marker near the start", () => {
    const query = "... RETURN )";
    const raw = "Invalid input RParen, errCtx: ... RETURN ), pos 10";
    assert.equal(parseSyntaxError(raw, query)?.contextOffset, 11);
  });

  it("rejects a rewritten context whose byte position splits a UTF-8 character", () => {
    const raw = "Invalid input RParen, errCtx: 😀 ), pos 1";
    assert.equal(parseSyntaxError(raw, "abc )", { exactContext: false }), null);
  });

  it("rejects rewritten contexts that cannot map back to the editor", () => {
    assert.equal(parseSyntaxError("Invalid input RParen, errCtx: ...x, pos 200", "x", { exactContext: false }), null);
    assert.equal(parseSyntaxError("Invalid input RParen, errCtx: RETURN 2 + ), pos 10", "RETURN 1 + )", { exactContext: false }), null);
  });

  it("does not mistake a 6.x semantic error for a syntax error", () => {
    assert.equal(parseSyntaxError("WITH clause projections must be aliased, errCtx: WITH x + 1, pos 10"), null);
  });

  it("uses the reported context without a source query", () => {
    const raw = "Invalid input '.': expected ')', errCtx: RETURN x.y.z, pos 10";
    assert.deepEqual(parseSyntaxError(raw), {
      message: "Invalid input '.': expected ')'",
      context: "RETURN x.y.z",
      contextOffset: 10,
      line: 1,
      column: 11,
    });
  });

  it("maps a 6.x error onto the editor query when the executed text only differs after it", () => {
    // The browser appends LIMIT and strips a trailing `;` before sending the query.
    const query = "MATCH (n\nRETURN n;";
    const raw = "Invalid input 'RETURN': expected ')', errCtx: MATCH (n RETURN n LIMIT 300, pos 8";
    assert.deepEqual(parseSyntaxError(raw, query, { exactContext: false }), {
      message: "Invalid input 'RETURN': expected ')'",
      context: query,
      contextOffset: 9,
      line: 2,
      column: 1,
    });
  });

  it("clamps a 6.x error inside text appended after the editor query to its end", () => {
    const query = "RETURN 1 +";
    const raw = "Invalid input 'LIMIT': expected an expression, errCtx: RETURN 1 + LIMIT 300, pos 11";
    assert.deepEqual(parseSyntaxError(raw, query, { exactContext: false }), {
      message: "Invalid input 'LIMIT': expected an expression",
      context: query,
      contextOffset: 10,
      line: 1,
      column: 11,
    });
  });

  it("does not infer a position from mismatched context or invalid byte offsets", () => {
    const raw = "Invalid input RParen, errCtx: RETURN 1 + ), pos 10";
    assert.equal(parseSyntaxError(raw, "RETURN 2 + )"), null);
    assert.equal(parseSyntaxError("Invalid input RParen, errCtx: x, pos 2"), null);
    assert.equal(parseSyntaxError("Invalid input RParen, errCtx: 😀, pos 1"), null);
    assert.equal(parseSyntaxError("Invalid input RParen, errCtx: 😀, pos 1", "😀"), null);
    assert.equal(parseSyntaxError("Invalid input RParen, errCtx: ...x, pos 200", "x"), null);
    assert.equal(parseSyntaxError("Invalid input RParen, errCtx: RETURN 1 +, pos 11", "RETURN 1 +"), null);
  });

  it("returns null when the string is not a parser error", () => {
    assert.equal(parseSyntaxError("'x' not defined"), null);
    assert.equal(parseSyntaxError(""), null);
  });
});

describe("SYNTAX_ERROR_HINT", () => {
  it("is a non-empty, generic tip", () => {
    assert.equal(typeof SYNTAX_ERROR_HINT, "string");
    assert.ok(SYNTAX_ERROR_HINT.length > 0);
  });
});

// Completeness guard: every catalog id must be covered by the drift fixtures — either
// as a runnable DRIFT_CASE or as a documented NOT_DRIFT_TESTABLE exception. This keeps
// lib/cypherErrorDriftCases.ts (and therefore the live smoke test) in lockstep with the
// catalog, so a newly added error can't silently ship without drift coverage.
describe("drift-case completeness", () => {
  const driftIds = DRIFT_CASES.map((c) => c.id);
  const driftIdSet = new Set(driftIds);
  const notTestable = new Set(Object.keys(NOT_DRIFT_TESTABLE));
  const catalogIds = new Set(CYPHER_ERROR_IDS);

  it("every catalog id is either a drift case or marked not-testable", () => {
    const uncovered = CYPHER_ERROR_IDS.filter(
      (id) => !driftIdSet.has(id) && !notTestable.has(id)
    );
    assert.deepEqual(uncovered, [], `catalog ids missing drift coverage: ${uncovered.join(", ")}`);
  });

  it("no id is both a drift case and not-testable", () => {
    const overlap = [...driftIdSet].filter((id) => notTestable.has(id));
    assert.deepEqual(overlap, [], `ids in both lists: ${overlap.join(", ")}`);
  });

  it("drift cases and not-testable entries reference only real catalog ids", () => {
    const stray = [...driftIds, ...notTestable].filter((id) => !catalogIds.has(id));
    assert.deepEqual(stray, [], `unknown ids referenced: ${stray.join(", ")}`);
  });

  it("has no duplicate drift-case ids", () => {
    assert.equal(driftIds.length, driftIdSet.size);
  });

  it("every drift case agrees with the catalog on a frozen sample of its wording", () => {
    // Without a DB we can still verify the contract the smoke test checks live: for each
    // drift id, a frozen sample of that error must (a) match the drift's expectedMessage
    // and (b) resolve back to the same id via the catalog. This fails if the catalog regex
    // and the drift expectation ever disagree.
    const sampleById = new Map(RECOGNIZED_SAMPLES.map(({ id, message }) => [id, message]));
    DRIFT_CASES.forEach(({ id, expectedMessage }) => {
      const sample = sampleById.get(id);
      assert.ok(sample, `no frozen sample for drift id ${id}`);
      const fourXExpectation = expectedMessage instanceof RegExp
        ? expectedMessage
        : expectedMessage[4];
      assert.ok(fourXExpectation, `drift case ${id} has no 4.x expectation`);
      assert.match(sample, fourXExpectation, `drift expectedMessage for ${id} doesn't match its 4.x frozen sample`);
      assert.equal(getCypherErrorHint(sample)?.id, id, `catalog doesn't resolve the frozen sample for ${id}`);
    });
  });

  it("every 6.x drift expectation agrees with the catalog on a frozen 6.x sample", () => {
    const sixXById = new Map(SIX_X_SAMPLES.map((sample) => [sample.id, sample]));
    DRIFT_CASES.forEach(({ id, query, query6, expectedMessage }) => {
      const sixXExpectation = expectedMessage instanceof RegExp ? undefined : expectedMessage[6];
      if (!sixXExpectation) return;
      const sample = sixXById.get(id);
      assert.ok(sample, `no frozen 6.x sample for drift id ${id}`);
      assert.match(sample.message, sixXExpectation, `drift expectedMessage[6] for ${id} doesn't match its 6.x frozen sample`);
      assert.equal(
        getCypherErrorHint(sample.message, { query: query6 ?? query })?.id,
        id,
        `catalog doesn't resolve the 6.x frozen sample for ${id}`,
      );
    });
  });
});

describe("getCypherErrorHint — hint links", () => {
  it("attaches an external docs link to a recognized error", () => {
    const link = getCypherErrorHint("Unknown function 'foo'")?.link;
    assert.deepEqual(link, {
      href: "https://docs.falkordb.com/cypher/functions.html",
      label: "Learn more",
    });
  });

  it("attaches an internal Settings deep-link to the timeout error", () => {
    const link = getCypherErrorHint("Query timed out")?.link;
    assert.ok(link);
    assert.equal(link.href, "/settings?tab=Browser&focus=timeout");
    assert.ok(link.href.startsWith("/"), "timeout link should be an internal path");
  });

  it("leaves recognized errors without a curated link undefined", () => {
    assert.equal(getCypherErrorHint("Division by zero")?.link, undefined);
  });

  it("every HINT_LINKS key is a real catalog id", () => {
    const stray = Object.keys(HINT_LINKS).filter((id) => !CYPHER_ERROR_IDS.includes(id));
    assert.deepEqual(stray, [], `HINT_LINKS references unknown catalog ids: ${stray.join(", ")}`);
  });

  it("offers the CSV upload only for errors an upload can actually fix", () => {
    // A source the server could not reach is fixable by uploading one it can.
    assert.equal(getCypherErrorHint("Unsupported URI")?.action, "upload-csv");
    assert.equal(getCypherErrorHint("Error opening CSV URI: file://x.csv")?.action, "upload-csv");
    // These two are about the query text and the file's contents — a different
    // upload would not address either.
    assert.equal(getCypherErrorHint("URI to CSV must be a string")?.action, undefined);
    assert.equal(getCypherErrorHint("Failed reading CSV header row")?.action, undefined);
    assert.equal(getCypherErrorHint("Division by zero")?.action, undefined);
  });

  it("keeps hints free of remedies the UI may not be able to offer", () => {
    // Availability of the upload is decided at render time; a hint is a fixed
    // string, so it must not promise a button that may never appear.
    const promising = CYPHER_ERROR_IDS.filter((id) => {
      const sample = RECOGNIZED_SAMPLES.find((s) => s.id === id);
      return sample ? /\bupload/i.test(getCypherErrorHint(sample.message)?.hint ?? "") : false;
    });
    assert.deepEqual(promising, [], `hints must not mention uploading: ${promising.join(", ")}`);
  });

  it("links are either an internal path or an https docs URL", () => {
    Object.entries(HINT_LINKS).forEach(([id, link]) => {
      assert.ok(link.label.length > 0, `link for ${id} needs a label`);
      assert.ok(
        link.href.startsWith("/") || link.href.startsWith("https://"),
        `link href for ${id} must be an internal path or https URL: ${link.href}`
      );
    });
  });
});

describe("enrichSyntaxMessage", () => {
  it("leaves the message unchanged when the context is empty", () => {
    // covers: context.length > 0 → false, isWhitespace → true, errorWord.length ≤ 1
    const msg = "Invalid input ' ': expected RETURN";
    assert.equal(enrichSyntaxMessage(msg, "", 0), msg);
  });
  it("leaves the message unchanged when the error token is a single character", () => {
    // covers: IIFE while exits because context[end] is a space (right side of && → false)
    //         and errorWord.length > 1 → false
    const msg = "Invalid input 'x': expected ...";
    assert.equal(enrichSyntaxMessage(msg, "x y", 0), msg); // errorWord = "x", length 1 → unchanged
  });
  it("enriches the message when the error token is preceded by a space", () => {
    // covers: backwards while exits because context[wordStart-1] is a space (right side of && → false)
    const msg = "Invalid input 'X': expected ...";
    const enriched = enrichSyntaxMessage(msg, "abc def", 4);
    assert.ok(enriched.includes("def"), `expected enriched message to include 'def', got: ${enriched}`);
  });
});
