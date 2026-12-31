import { afterEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { LoginError } from "./login-errors.ts";
import { execFileSync } from "node:child_process";
import { captureGraphSessionOwner, createConnectionGraphReadGate } from "./active-connection.ts";
import * as activeConnection from "./active-connection.ts";
import { renderToStaticMarkup } from "react-dom/server";
import type { GraphData, Link as GraphLink, MemoryValue, Node as GraphNode, ToastFn } from "./utils.ts";
import { consumePasswordChangeLogoutTarget, PASSWORD_CHANGE_LOGOUT_TARGET_KEY, writePasswordChangeLogoutTarget } from "./password-change-notice.ts";

type TestSignOutOptions = { callbackUrl?: string };
type DeferredSignOutAttempt = {
  options: TestSignOutOptions | undefined;
  completion: Promise<void>;
  reject: (error: Error) => void;
};

declare global {
  var __utilsTestSignOut: ((options?: TestSignOutOptions) => Promise<void>) | undefined;
}

// utils.ts imports signOut from next-auth/react; tests that install a fake sign-out
// observe it directly, and the rest reach the real one through the stubbed fetch.
const utilsUrl = new URL("./utils.ts", import.meta.url).href;
const realSignOutUrl = import.meta.resolve("next-auth/react");
const testSignOutModule = `data:text/javascript,${encodeURIComponent(
  `import { signOut as realSignOut } from ${JSON.stringify(realSignOutUrl)};
export function signOut(options) { return (globalThis.__utilsTestSignOut ?? realSignOut)(options); }`,
)}`;

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === utilsUrl && specifier === "next-auth/react") {
      return { url: testSignOutModule, shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
});

const {
  convertToCanvasData,
  createAbortError,
  createNestedObject,
  deferSessionInvalidationSignOut,
  fetchOptions,
  formatSyntaxError,
  getConnectionEpoch,
  getDefaultQuery,
  getGraphListGeneration,
  getMemoryUsage,
  getMetaStats,
  getPropertyKeys,
  getQueryWithLimit,
  getSchema,
  getSSEGraphResult,
  getTheme,
  isAbortError,
  isTwoNodes,
  normalizeErrorMessage,
  parsePanelSizePercent,
  prepareArg,
  rgbToHSL,
  securedFetch,
  setActiveConnectionIdGlobal,
  supersedeGraphLists,
  normalizeCaptionKeys,
  toUserFriendlyMessage,
} = await import("./utils.ts");

const noopToast = () => {};
const noopIndicator = () => {};

function installDeferredSignOut() {
  const original = globalThis.__utilsTestSignOut;
  let attempt: DeferredSignOutAttempt | undefined;
  let attempts = 0;

  globalThis.__utilsTestSignOut = (options) => {
    attempts += 1;
    let reject!: (error: Error) => void;
    const completion = new Promise<void>((_resolve, rejectPromise) => {
      reject = rejectPromise;
    });
    attempt = { options, completion, reject };
    return completion;
  };

  return {
    get attempt() { return attempt; },
    get attempts() { return attempts; },
    restore() { globalThis.__utilsTestSignOut = original; },
  };
}

describe("normalizeErrorMessage", () => {
  it("normalizes strings, errors, nullish values, and serializable objects", () => {
    assert.equal(normalizeErrorMessage("failure"), "failure");
    assert.equal(normalizeErrorMessage(new Error("broken")), "broken");
    assert.equal(normalizeErrorMessage(null), "");
    assert.equal(normalizeErrorMessage(undefined), "");
    assert.equal(normalizeErrorMessage({ code: "E_TEST" }), '{"code":"E_TEST"}');
  });

  it("falls back to string conversion when an error object cannot be serialized", () => {
    const circular: { self?: unknown } = {};
    circular.self = circular;
    assert.equal(normalizeErrorMessage(circular), "[object Object]");
  });
});

describe("formatSyntaxError", () => {
  it("highlights the offending character and escapes query text", () => {
    const markup = renderToStaticMarkup(formatSyntaxError("Invalid input", "RETURN <x", 7));
    assert.match(markup, /<span class="font-bold text-xl underline mx-1">&lt;<\/span>x/);
    assert.match(markup, /Invalid input/);
  });

  it("highlights the preceding word for a whitespace error", () => {
    const markup = renderToStaticMarkup(formatSyntaxError("Invalid input ' '", "RETURN LIM 5", 10));
    assert.match(markup, /<span class="font-bold text-xl underline mx-1">LIM<\/span> 5/);
  });

  it("clamps offsets and keeps empty context renderable", () => {
    const start = renderToStaticMarkup(formatSyntaxError("Invalid input", "ABC", -10));
    const end = renderToStaticMarkup(formatSyntaxError("Invalid input", "ABC", 100));
    const empty = renderToStaticMarkup(formatSyntaxError("Invalid input", "", 0));
    assert.match(start, /<span class="font-bold text-xl underline mx-1">A<\/span>BC/);
    assert.match(end, /AB<span class="font-bold text-xl underline mx-1">C<\/span>/);
    assert.match(empty, /<span class="font-bold text-xl underline mx-1"> <\/span>/);
  });
});

describe("getDefaultQuery", () => {
  it("uses the graph query fallback when no saved query is available", () => {
    const defaultQuery = "MATCH (n) OPTIONAL MATCH (n)-[e]-(m) RETURN * LIMIT 100";

    assert.equal(getDefaultQuery(), defaultQuery);
    assert.equal(getDefaultQuery(""), defaultQuery);
  });

  it("preserves a saved graph query", () => {
    assert.equal(getDefaultQuery("MATCH (n:Person) RETURN n"), "MATCH (n:Person) RETURN n");
  });
});

it("preserves predefined login messages through the toast error sanitizer", () => {
  for (const code of ["credentials_required", "invalid_credentials", "connection_failed"]) {
    const message = new LoginError(code).message;
    assert.equal(toUserFriendlyMessage(message, 400).description, message);
  }
});

it("shows the reason a same-password edit was rejected", () => {
  const message = "New password must be different from the current password";
  assert.equal(toUserFriendlyMessage(message, 400).description, message);
});

it("shows the warning when a password change cannot be confirmed", () => {
  const message = "Password change could not be confirmed. Your password may or may not have changed. If you need to sign in, try the new password, then the old password.";
  assert.equal(toUserFriendlyMessage(message, 400).description, message);
});

it("shows why a self-password edit could not be verified", () => {
  const message = "Unable to verify the current password. The user was not changed.";
  assert.equal(toUserFriendlyMessage(message, 502).description, message);
});

it("preserves the missing staged upload warning", () => {
  const message = "The staged upload was already submitted or has expired. Check the graph before uploading again.";
  assert.equal(toUserFriendlyMessage(message, 404).description, message);
});

describe("prepareArg (#2209)", () => {
  it("keeps leading and trailing whitespace so 'trail ' is not sent as 'trail'", () => {
    assert.equal(prepareArg("trail "), "trail%20");
    assert.equal(prepareArg(" trail"), "%20trail");
    assert.notEqual(prepareArg("trail "), prepareArg("trail"));
  });

  it("round-trips names with whitespace and reserved URL characters", () => {
    for (const name of ["trail ", "a#b/c%", " ?x& ", "\tname\n"]) {
      assert.equal(decodeURIComponent(prepareArg(name)), name);
    }
  });
});

describe("getQueryWithLimit UNION and semicolons (#2204)", () => {
  it("does not wrap a query whose string or comment mentions UNION", () => {
    for (const keyword of ["UNION", "CALL"]) {
      const write = `CREATE (:Book {title:'${keyword} station'})`;
      assert.deepEqual(getQueryWithLimit(write, 300), [write, 0]);
    }
    const writeWithTrailingComment = "CREATE (:Book {title:'The Return of the King'}) // UNION";
    assert.deepEqual(getQueryWithLimit(writeWithTrailingComment, 300), [writeWithTrailingComment, 0]);

    const unionString = "MATCH (n) WHERE n.name = 'European UNION' RETURN n";
    assert.deepEqual(getQueryWithLimit(unionString, 300), [`${unionString} LIMIT 300`, 300]);

    const trailingComment = "MATCH (n) RETURN n // UNION";
    assert.deepEqual(getQueryWithLimit(trailingComment, 300), ["MATCH (n) RETURN n LIMIT 300 // UNION", 300]);
  });

  it("removes trailing statement terminators before adding LIMIT", () => {
    assert.deepEqual(
      getQueryWithLimit("MATCH (n) RETURN n;", 300),
      ["MATCH (n) RETURN n LIMIT 300", 300],
    );
    assert.deepEqual(
      getQueryWithLimit("MATCH (n) RETURN n; // done", 300),
      ["MATCH (n) RETURN n LIMIT 300 // done", 300],
    );
    assert.deepEqual(getQueryWithLimit("RETURN n;;", 300), ["RETURN n LIMIT 300", 300]);
    assert.deepEqual(getQueryWithLimit("RETURN n; ; // done", 300), ["RETURN n LIMIT 300  // done", 300]);
    assert.deepEqual(getQueryWithLimit("RETURN ';';", 300), ["RETURN ';' LIMIT 300", 300]);
    assert.deepEqual(getQueryWithLimit("RETURN n LIMIT 5;", 300), ["RETURN n LIMIT 5", 5]);
    assert.deepEqual(getQueryWithLimit("RETURN n;", 0), ["RETURN n", 0]);
  });

  it("does not mistake UNION identifiers for clauses", () => {
    for (const identifier of ["n:Union", "n : Union", "n:UNION", "n:union"]) {
      const query = `MATCH (${identifier}) SET n.x = 1`;
      assert.deepEqual(getQueryWithLimit(query, 300), [query, 0]);
      const limited = `MATCH (${identifier}) RETURN n LIMIT 5`;
      assert.deepEqual(getQueryWithLimit(limited, 300), [limited, 5]);
    }
    const quotedLabel = "MATCH (n:`UNION`) RETURN n";
    assert.deepEqual(getQueryWithLimit(quotedLabel, 300), [`${quotedLabel} LIMIT 300`, 300]);

    for (const expression of ["n.union", "n . UNION", "{union: 1}", "$union", "union"]) {
      const query = `MATCH (n) RETURN ${expression}`;
      assert.deepEqual(getQueryWithLimit(query, 300), [`${query} LIMIT 300`, 300]);
    }
    for (const query of [
      "WITH 1 AS union RETURN union",
      "WITH 1 AS x, 2 AS union RETURN union",
      "WITH 1 AS union WITH 3 + union AS x RETURN x",
      "WITH 1 AS union WITH 3 * union AS total MATCH (n) RETURN n",
      "WITH true AS union MATCH (n) WHERE union RETURN n",
      "WITH true AS union MATCH (n) WHERE NOT union RETURN n",
    ]) {
      assert.deepEqual(getQueryWithLimit(query, 300), [`${query} LIMIT 300`, 300]);
    }
  });

  it("recognises UNION after quoted return values", () => {
    const query = "RETURN 'one' AS x UNION RETURN 'two' AS x";
    assert.deepEqual(getQueryWithLimit(query, 1), [`CALL { ${query}\n} RETURN * LIMIT 1`, 1]);
    const unnamed = "RETURN 'one' UNION RETURN 'two'";
    assert.deepEqual(getQueryWithLimit(unnamed, 1), [`CALL { ${unnamed}\n} RETURN * LIMIT 1`, 1]);
  });

  it("recognises UNION after strings following operators and commas", () => {
    for (const query of [
      "MATCH (n) RETURN n, 'tag' UNION MATCH (n) RETURN n, 'tag'",
      "RETURN 'a' + 'b' UNION ALL RETURN 'a' + 'b'",
    ]) {
      assert.deepEqual(getQueryWithLimit(query, 1), [`CALL { ${query}\n} RETURN * LIMIT 1`, 1]);
    }
  });

  it("does not mistake Unicode identifiers ending in union for a clause", () => {
    const query = "MATCH (réunion) WITH réunion RETURN réunion LIMIT 1000";
    assert.deepEqual(getQueryWithLimit(query, 300), [query, 1000]);
  });

  it("recognises UNION after Unicode and keyword-named variables", () => {
    for (const query of [
      "MATCH (éreturn) RETURN éreturn UNION ALL MATCH (éreturn) RETURN éreturn",
      "UNWIND [1,2] AS yield RETURN yield UNION ALL UNWIND [3,4] AS yield RETURN yield",
    ]) {
      assert.deepEqual(getQueryWithLimit(query, 1), [`CALL { ${query}\n} RETURN * LIMIT 1`, 1]);
    }
  });

  it("recognises UNION after expressions ending in keyword-named variables", () => {
    for (const expression of ["n + yield", "n - yield", "n * yield", "n / yield", "n % yield", "n ^ yield"]) {
      const query = `UNWIND [1,2] AS n WITH n, 2 AS yield RETURN ${expression} AS x UNION RETURN 2 AS x`;
      assert.deepEqual(getQueryWithLimit(query, 1), [`CALL { ${query}\n} RETURN * LIMIT 1`, 1]);
      const unaliased = `UNWIND [1,2] AS n WITH n, 2 AS yield RETURN ${expression} UNION RETURN 2`;
      assert.deepEqual(getQueryWithLimit(unaliased, 1), [`CALL { ${unaliased}\n} RETURN * LIMIT 1`, 1]);
    }
  });

  it("recognises UNION after boolean and comparison expressions ending in keyword-named variables", () => {
    for (const expression of ["true AND yield", "false OR yield", "true XOR yield", "NOT yield", "1 IN yield", "1 < yield", "1 > yield",
      "'ab' STARTS WITH yield", "'ab' ENDS WITH yield", "'ab' CONTAINS yield", "'ab' =~ yield"]) {
      const query = `UNWIND [true,false] AS yield RETURN ${expression} UNION ALL UNWIND [true,false] AS yield RETURN ${expression}`;
      assert.deepEqual(getQueryWithLimit(query, 1), [`CALL { ${query}\n} RETURN * LIMIT 1`, 1]);
    }
  });

  it("does not treat a map projection on a variable named call as a CALL clause", () => {
    for (const projection of ["call { .name }", "x, call { .name }", "DISTINCT call { .*, n: 1 }"]) {
      const query = `MATCH (call) RETURN ${projection} AS y UNION ALL MATCH (call) RETURN ${projection} AS y`;
      assert.deepEqual(getQueryWithLimit(query, 1), [`CALL { ${query}\n} RETURN * LIMIT 1`, 1]);
    }
    for (const prefix of ["MATCH (n) WITH n AS `x`", "WITH 1 AS yield", "WITH 1 AS n, 2 AS with", "WITH {a: 1} AS n WITH n.return"]) {
      const subquery = `${prefix} CALL { RETURN 1 AS y } RETURN y UNION RETURN 2 AS y`;
      assert.deepEqual(getQueryWithLimit(subquery, 1), [`${subquery} LIMIT 1`, 1]);
    }
  });

  it("does not treat a node variable followed by a map as a CALL clause", () => {
    const query = "MATCH (call {x: 1}) RETURN call UNION MATCH (m) RETURN m AS call";
    assert.deepEqual(getQueryWithLimit(query, 1), [`CALL { ${query}\n} RETURN * LIMIT 1`, 1]);
  });

  it("ignores UNIONs inside expressions when applying the outer limit", () => {
    const query = "MATCH (n) WHERE EXISTS { RETURN 1 AS x UNION RETURN 2 AS x } RETURN n LIMIT 1000";
    assert.deepEqual(getQueryWithLimit(query, 300), [query, 1000]);
  });

  it("preserves a final branch limit after a commented CALL block", () => {
    const query = "CALL /* c */ { RETURN 1 AS x } RETURN x UNION RETURN 2 AS x LIMIT 5";
    assert.deepEqual(getQueryWithLimit(query, 300), [query, 5]);
    const parameterized = "CALL /* c */ { RETURN 1 AS x } RETURN x UNION RETURN 2 AS x LIMIT $count";
    assert.deepEqual(getQueryWithLimit(parameterized, 300), [parameterized, 0]);
    const nested = "CALL /* c */ { RETURN 1 AS x } RETURN x UNION CALL { RETURN 2 AS x LIMIT 5 } RETURN x";
    assert.deepEqual(getQueryWithLimit(nested, 300), [`${nested} LIMIT 300`, 300]);
    const nestedUnion = "CALL /* c */ { RETURN 1 AS x } RETURN x UNION CALL { RETURN 2 AS x UNION RETURN 3 AS x } RETURN x LIMIT 5";
    assert.deepEqual(getQueryWithLimit(nestedUnion, 300), [nestedUnion, 5]);
    const property = "CALL /* c */ { MATCH (n) RETURN n } RETURN n.`name` UNION MATCH (n) RETURN n.`name` LIMIT 5";
    assert.deepEqual(getQueryWithLimit(property, 300), [property, 5]);
  });

  it("adds an outer limit when a later CALL branch remains unbounded", () => {
    const query = "CALL { RETURN 1 AS x } RETURN x LIMIT 5 UNION CALL { RETURN 2 AS x } RETURN x";
    assert.deepEqual(getQueryWithLimit(query, 300), [`${query} LIMIT 300`, 300]);
  });

  it("recognises UNION after wildcard and keyword-named property projections", () => {
    for (const expression of ["*", "DISTINCT *", "n.return", "n . where", "n.as", "$return"]) {
      const query = `MATCH (n) RETURN ${expression} UNION MATCH (n) RETURN ${expression}`;
      assert.deepEqual(getQueryWithLimit(query, 1), [`CALL { ${query}\n} RETURN * LIMIT 1`, 1]);
    }
    for (const alias of ["return", "where", "as"]) {
      const query = `RETURN 1 AS ${alias} UNION RETURN 2 AS ${alias}`;
      assert.deepEqual(getQueryWithLimit(query, 1), [`CALL { ${query}\n} RETURN * LIMIT 1`, 1]);
    }
  });

  it("wraps UNION branches beginning with WITH behind an empty import", () => {
    for (const [query, body] of [
      ["MATCH (n) RETURN n UNION WITH 1 AS x RETURN x", "MATCH (n) RETURN n UNION WITH * WITH 1 AS x RETURN x"],
      ["WITH 1 AS x RETURN x union WITH 2 AS x RETURN x", "WITH * WITH 1 AS x RETURN x union WITH * WITH 2 AS x RETURN x"],
      ["RETURN 1 AS x UNION ALL /* c */ with 2 AS x RETURN x", "RETURN 1 AS x UNION ALL /* c */ WITH * with 2 AS x RETURN x"],
      ["RETURN 1 AS x UNION MATCH (n) WITH n RETURN 2 AS x", "RETURN 1 AS x UNION MATCH (n) WITH n RETURN 2 AS x"],
      ["RETURN 1 AS x UNION WITH 2 AS x RETURN x LIMIT 5", "RETURN 1 AS x UNION WITH * WITH 2 AS x RETURN x LIMIT 5"],
    ]) {
      assert.deepEqual(getQueryWithLimit(query, 1), [`CALL { ${body}\n} RETURN * LIMIT 1`, 1]);
    }
    assert.deepEqual(
      getQueryWithLimit("CYPHER p=1 WITH $p AS x RETURN x UNION RETURN 2 AS x", 1),
      ["CYPHER p=1 CALL { WITH * WITH $p AS x RETURN x UNION RETURN 2 AS x\n} RETURN * LIMIT 1", 1],
    );
  });

  it("only takes UNION as a clause at the end of a RETURN", () => {
    for (const query of [
      "MATCH (n), (union) WHERE n.name CONTAINS union RETURN n LIMIT 5",
      "UNWIND [1] AS union WITH union ORDER BY union RETURN union LIMIT 5",
      "UNWIND [1] AS union WITH union SKIP union RETURN union LIMIT 5",
      "MATCH (union) DETACH DELETE union WITH 1 AS x RETURN x LIMIT 5",
    ]) {
      assert.deepEqual(getQueryWithLimit(query, 300), [query, 5]);
    }
    for (const query of [
      "MATCH (union) RETURN union ORDER BY union UNION RETURN 2 AS union",
      "RETURN 1 AS x ORDER BY x SKIP 0 LIMIT 2 UNION RETURN 2 AS x",
      "MATCH (n:Return) RETURN n.x AS x UNION RETURN 1 AS x",
    ]) {
      assert.deepEqual(getQueryWithLimit(query, 1), [`CALL { ${query}\n} RETURN * LIMIT 1`, 1]);
    }
  });

  it("does not wrap EXPLAIN or PROFILE UNION queries", () => {
    for (const query of [
      "explain MATCH (n) RETURN n UNION MATCH (m) RETURN m",
      "PROFILE RETURN 1 AS x UNION RETURN 2 AS x",
      "CYPHER p=1 profile RETURN $p AS x UNION RETURN 2 AS x",
    ]) {
      assert.deepEqual(getQueryWithLimit(query, 1), [`${query} LIMIT 1`, 1]);
    }
  });

  it("scans many UNION branches promptly", () => {
    const script = `
      import assert from "node:assert/strict";
      import { getQueryWithLimit } from ${JSON.stringify(new URL("./utils.ts", import.meta.url).href)};
      const query = Array.from({ length: 20000 }, (_, i) => "RETURN " + i + " AS x").join(" UNION ");
      assert.deepEqual(getQueryWithLimit(query, 1), ["CALL { " + query + "\\n} RETURN * LIMIT 1", 1]);
    `;
    execFileSync(process.execPath, ["--input-type=module", "--eval", script], {
      timeout: 8000,
      stdio: "pipe",
    });
  });

  it("recognises UNION after a backtick-quoted property", () => {
    const query = "MATCH (n) RETURN n.`name` UNION ALL MATCH (m) RETURN m.`name`";
    assert.deepEqual(getQueryWithLimit(query, 300), [`CALL { ${query}\n} RETURN * LIMIT 300`, 300]);
  });

  it("wraps lowercase union all clauses", () => {
    const query = "return 1 as n union all return 2 as n";
    assert.deepEqual(getQueryWithLimit(query, 300), [`CALL { ${query}\n} RETURN * LIMIT 300`, 300]);
  });

  it("wraps actual UNION queries without retaining a trailing semicolon", () => {
    const query = "MATCH (n) RETURN n UNION MATCH (m) RETURN m;";
    assert.deepEqual(
      getQueryWithLimit(query, 300),
      ["CALL { MATCH (n) RETURN n UNION MATCH (m) RETURN m\n} RETURN * LIMIT 300", 300],
    );
  });

  it("closes the CALL wrapper after a trailing line comment", () => {
    const query = "MATCH (n) RETURN n UNION MATCH (m) RETURN m // both";
    assert.deepEqual(
      getQueryWithLimit(query, 300),
      [`CALL { ${query}\n} RETURN * LIMIT 300`, 300],
    );
  });

  it("does not mistake CALL identifiers for subqueries when wrapping UNION", () => {
    const query = "MATCH (n:Call) RETURN n UNION MATCH (n:Call) RETURN n";
    assert.deepEqual(getQueryWithLimit(query, 300), [`CALL { ${query}\n} RETURN * LIMIT 300`, 300]);

    const propertyQuery = "MATCH (n) RETURN n.call UNION MATCH (m) RETURN m.call";
    assert.deepEqual(getQueryWithLimit(propertyQuery, 300), [`CALL { ${propertyQuery}\n} RETURN * LIMIT 300`, 300]);

    const stringQuery = "MATCH (n) WHERE n.x = 'CALL db.labels()' RETURN n UNION MATCH (m) RETURN m";
    assert.deepEqual(getQueryWithLimit(stringQuery, 300), [`CALL { ${stringQuery}\n} RETURN * LIMIT 300`, 300]);

    const callInIdentifierQuery = "MATCH (n:`CALL {`) RETURN n UNION MATCH (m) RETURN m";
    assert.deepEqual(
      getQueryWithLimit(callInIdentifierQuery, 300),
      [`CALL { ${callInIdentifierQuery}\n} RETURN * LIMIT 300`, 300],
    );
  });

  it("recognises CALL targets when comments separate the keyword and target", () => {
    const query = "CALL /* target */ db /* namespace */ . /* procedure */ labels() YIELD label RETURN label UNION MATCH (n) RETURN n.name AS label LIMIT 1000";
    assert.deepEqual(getQueryWithLimit(query, 300), [query, 1000]);

    for (const newline of ["\n", "\r\n"]) {
      const lineCommentQuery = `CALL // target${newline} db // namespace${newline} . // procedure${newline} labels // invocation${newline} () YIELD label RETURN label UNION MATCH (n) RETURN n.name AS label`;
      assert.deepEqual(getQueryWithLimit(lineCommentQuery, 300), [`${lineCommentQuery} LIMIT 300`, 300]);
    }

    const subquery = "CALL /* subquery */ { MATCH (n) RETURN n } RETURN n UNION MATCH (m) RETURN m";
    const [result] = getQueryWithLimit(subquery, 300);
    assert.equal(result.startsWith("CALL { CALL /* subquery */"), false);
    assert.match(result, /LIMIT 300$/);
  });

  it("does not treat CALL labels or map keys as subquery clauses", () => {
    for (const pattern of ["(n: Call {x: 1})", "(n {call: {x: 1}})"]) {
      const query = `MATCH ${pattern} RETURN n UNION ALL MATCH (m) RETURN m`;
      assert.deepEqual(getQueryWithLimit(query, 300), [`CALL { ${query}\n} RETURN * LIMIT 300`, 300]);
    }
  });

  it("wraps UNION queries when CALL appears in a map-projection expression", () => {
    const query = "MATCH (n) RETURN call {.x} UNION MATCH (m) RETURN m";
    assert.deepEqual(getQueryWithLimit(query, 300), [`CALL { ${query}\n} RETURN * LIMIT 300`, 300]);
  });

  it("keeps a CYPHER parameter header outside the UNION wrapper", () => {
    const query = "CYPHER text='CALL' RETURN $text AS x UNION RETURN 'other' AS x";
    assert.deepEqual(
      getQueryWithLimit(query, 300),
      ["CYPHER text='CALL' CALL { RETURN $text AS x UNION RETURN 'other' AS x\n} RETURN * LIMIT 300", 300],
    );
  });

  it("keeps keyword-named and nested CYPHER parameters outside the UNION wrapper", () => {
    for (const [header, body] of [
      ["CYPHER match=1 ", "RETURN 1 AS x UNION RETURN 2 AS x"],
      ["CYPHER p={match:'CALL'} ", "RETURN $p.match AS x UNION RETURN 'other' AS x"],
      ["CYPHER p=[{return:'x'}, {with: ['CALL']}] /* header */ match=2 ", "RETURN $match AS x UNION RETURN 3 AS x"],
      ["CYPHER p='text' match=2 ", "RETURN $p AS x UNION RETURN 'other' AS x"],
      ["CYPHER p=toString(1) ", "RETURN $p AS x UNION RETURN 'other' AS x"],
    ]) {
      assert.deepEqual(getQueryWithLimit(header + body, 300), [`${header}CALL { ${body}\n} RETURN * LIMIT 300`, 300]);
    }
    for (const [header, body] of [
      ["CYPHER match=1 ", "WITH $match AS x RETURN x UNION RETURN 2 AS x"],
      ["CYPHER return=1 ", "WITH $return AS x RETURN x UNION RETURN 2 AS x"],
    ]) {
      assert.deepEqual(getQueryWithLimit(header + body, 1), [`${header}CALL { WITH * ${body}\n} RETURN * LIMIT 1`, 1]);
    }
  });

  it("ignores keyword-named CYPHER parameters when finding UNION clauses", () => {
    const query = "CYPHER return=1 UNWIND range(1,10) AS union WITH union ORDER BY union RETURN union LIMIT 5";
    assert.deepEqual(getQueryWithLimit(query, 1), [query, 5]);
    for (const unchanged of ["CYPHER return=1 MATCH (n) DELETE n", "CYPHER return=1 MATCH (n) WITH n LIMIT 5 DELETE n", "CYPHER a=1"]) {
      assert.deepEqual(getQueryWithLimit(unchanged, 300), [unchanged, 0]);
    }
  });

  it("removes trailing semicolons separated by comments", () => {
    assert.deepEqual(
      getQueryWithLimit("MATCH (n) RETURN n; /* done */ ;", 300),
      ["MATCH (n) RETURN n LIMIT 300 /* done */ ", 300],
    );
    assert.deepEqual(
      getQueryWithLimit("RETURN n LIMIT 5; /* done */ ;", 300),
      ["RETURN n LIMIT 5 /* done */ ", 5],
    );
    assert.deepEqual(
      getQueryWithLimit("RETURN n; /* done */ ;", 0),
      ["RETURN n /* done */ ", 0],
    );
  });

  it("recognises real CALL procedures and subqueries alongside UNION", () => {
    const procedureQuery = "CALL db.labels() YIELD label RETURN label UNION MATCH (n) RETURN n";
    assert.deepEqual(getQueryWithLimit(procedureQuery, 300), [`${procedureQuery} LIMIT 300`, 300]);

    const compactSubqueryQuery = "CALL{ MATCH (n) RETURN n } RETURN n UNION MATCH (m) RETURN m";
    assert.deepEqual(getQueryWithLimit(compactSubqueryQuery, 300), [`${compactSubqueryQuery} LIMIT 300`, 300]);

    const escapedProcedureQuery = "CALL `db`.`labels`() YIELD label RETURN label UNION MATCH (n) RETURN n";
    assert.deepEqual(getQueryWithLimit(escapedProcedureQuery, 300), [`${escapedProcedureQuery} LIMIT 300`, 300]);
  });

  it("recognises escaped backticks in quoted CALL procedure names", () => {
    const query = "CALL `db``internal`.`labels`() YIELD label RETURN label UNION MATCH (n) RETURN n";
    assert.deepEqual(getQueryWithLimit(query, 300), [`${query} LIMIT 300`, 300]);
  });

  it("recognises Unicode procedure-name segments alongside UNION", () => {
    for (const procedure of ["db.étiquettes", "étiquette.labels", "db.e\u0301tiquettes", "db.name€", "db.undertie‿"]) {
      const query = `CALL ${procedure}() YIELD label RETURN label UNION MATCH (n) RETURN n`;
      assert.deepEqual(getQueryWithLimit(query, 300), [`${query} LIMIT 300`, 300]);
    }
  });
});

describe("getQueryWithLimit keyword detection (#2203)", () => {
  it("does not append LIMIT to a write query whose string contains RETURN", () => {
    const query = "CREATE (:Book {title:'The Return of the King'})";
    assert.deepEqual(getQueryWithLimit(query, 300), [query, 0]);

    const doubleQuoted = 'CREATE (:Book {title:"return policy"})';
    assert.deepEqual(getQueryWithLimit(doubleQuoted, 300), [doubleQuoted, 0]);
  });

  it("ignores RETURN inside comments and backtick identifiers", () => {
    const comment = "CREATE (n:Book) // RETURN n";
    assert.deepEqual(getQueryWithLimit(comment, 300), [comment, 0]);

    const identifier = "CREATE (:`RETURN` {name:'x'})";
    assert.deepEqual(getQueryWithLimit(identifier, 300), [identifier, 0]);
  });

  it("still limits a real RETURN even when a string mentions RETURN or LIMIT", () => {
    const returnString = "RETURN 'The Return of the King'";
    assert.deepEqual(getQueryWithLimit(returnString, 300), [`${returnString} LIMIT 300`, 300]);

    const limitString = "MATCH (n) WHERE n.note = 'no LIMIT 5 here' RETURN n";
    assert.deepEqual(getQueryWithLimit(limitString, 300), [`${limitString} LIMIT 300`, 300]);
  });

  it("inserts LIMIT before a trailing comment", () => {
    assert.deepEqual(
      getQueryWithLimit("MATCH (n) RETURN n // all nodes", 300),
      ["MATCH (n) RETURN n LIMIT 300 // all nodes", 300],
    );
  });

  it("does not treat backslashes as escapes inside backtick identifiers", () => {
    const query = "MATCH (n:`path\\`) RETURN n";
    assert.deepEqual(getQueryWithLimit(query, 50), [`${query} LIMIT 50`, 50]);
  });

  it("masks keywords inside escaped and doubled delimiters", () => {
    for (const token of [
      "'it\\'s RETURN LIMIT'",
      '"a\\" RETURN LIMIT"',
      "'odd\\\\\\' RETURN LIMIT'",
      "'even\\\\'",
      "'it''s RETURN LIMIT'",
      '"a"" RETURN LIMIT"',
    ]) {
      const write = `CREATE (:Book {title: ${token}})`;
      assert.deepEqual(getQueryWithLimit(write, 300), [write, 0]);
      assert.deepEqual(getQueryWithLimit(`${write} RETURN 1`, 300), [`${write} RETURN 1 LIMIT 300`, 300]);
    }
    const backtick = "CREATE (:`a``RETURN LIMIT`)";
    assert.deepEqual(getQueryWithLimit(backtick, 300), [backtick, 0]);
    assert.deepEqual(getQueryWithLimit(`${backtick} RETURN 1`, 300), [`${backtick} RETURN 1 LIMIT 300`, 300]);
  });

  it("removes a trailing semicolon while keeping the comment after LIMIT", () => {
    for (const query of ["RETURN 1; // note", "RETURN 1; /* note */", "RETURN ';';"]) {
      assert.deepEqual(getQueryWithLimit(query, 300), [query.replace(/;(?=\s*(?:\/\/|\/\*|$))/, " LIMIT 300"), 300]);
    }
  });

  it("keeps an existing LIMIT and reports it", () => {
    const query = "MATCH (n) RETURN n LIMIT 10";
    assert.deepEqual(getQueryWithLimit(query, 300), [query, 10]);
  });

  it("preserves LIMIT detection around CALL and whitespace", () => {
    for (const [query, expected] of [
      ["RETURN 1 LIMIT 10", 10],
      ["RETURN 1\nCALL p() RETURN 2 LIMIT 20", 20],
      ["RETURN CALL LIMIT 30", 30],
      ["RETURN 1\n  LIMIT 40", 40],
      ["RETURN 1 RETURN 2; RETURN 3 LIMIT 50", 50],
      ["RETURN 1; RETURN 2", 0],
    ] as const) {
      assert.deepEqual(getQueryWithLimit(query, 0), [query, expected]);
    }
  });

  it("handles large masked projections and comments promptly", () => {
    const script = `
      import assert from "node:assert/strict";
      import { getQueryWithLimit } from ${JSON.stringify(new URL("./utils.ts", import.meta.url).href)};
      const literal = "RETURN '" + "x".repeat(400000) + "' LIMIT 17";
      const comment = "RETURN /*" + "x".repeat(400000) + "*/ 1 LIMIT 19";
      const noLimit = "RETURN '" + "x".repeat(400000) + "'";
      assert.deepEqual(getQueryWithLimit(literal, 0), [literal, 17]);
      assert.deepEqual(getQueryWithLimit(comment, 0), [comment, 19]);
      assert.deepEqual(getQueryWithLimit(noLimit, 300), [noLimit + " LIMIT 300", 300]);
    `;
    execFileSync(process.execPath, ["--input-type=module", "--eval", script], {
      timeout: 8000,
      stdio: "pipe",
    });
  });
});

it("shows the actionable PROFILE rejection instead of asking the user to retry", () => {
  const message = "Profile only supports valid read-only Cypher queries; update clauses and CALL procedures are not profiled.";
  assert.equal(toUserFriendlyMessage(message, 400).description, message);
});

describe("toUserFriendlyMessage database failures", () => {
  it("maps common connection, authentication, loading, memory, timeout, and replica errors", () => {
    const cases = [
      ["ECONNREFUSED: connection refused", "Unable to connect to the database. Please check your connection settings."],
      ["NOAUTH wrongpass", "Database authentication failed. Please check your credentials."],
      ["The dataset is loading", "The database is still loading. Please wait a moment and try again."],
      ["OOM command failed", "The server is running low on memory. Please try again later."],
      ["Socket timeout while waiting", "The request timed out. Please try a simpler query or try again later."],
      ["READONLY replica", "This operation cannot be performed on a read-only replica."],
    ] as const;

    for (const [message, description] of cases) {
      const result = toUserFriendlyMessage(message, 400);
      assert.equal(result.description, description);
      assert.equal(result.rawMessage, message);
    }
  });

  it("uses the generic server description for other 5xx failures", () => {
    assert.equal(
      toUserFriendlyMessage("Unexpected backend failure", 503).description,
      "Something went wrong on the server. Please try again later.",
    );
  });
});

describe("toUserFriendlyMessage empty messages", () => {
  it("uses a safe fallback for each status class when the response has no message", () => {
    const cases = [
      ["", 401, "Your session has expired. Please sign in again."],
      ["   ", 503, "Something went wrong on the server. Please try again later."],
      [null, 400, "An unexpected error occurred. Please try again."],
    ] as const;

    for (const [message, status, description] of cases) {
      assert.deepEqual(toUserFriendlyMessage(message, status), {
        title: "Error",
        description,
      });
    }
  });
});

describe("toUserFriendlyMessage syntax errors", () => {
  const raw = "errMsg: Invalid input 'nod' line: 1, column: 24, offset: 23 errCtx: MATCH (node) RETURN id(nod) errCtxOffset: 23";

  it("returns parser diagnostics in the formatted syntax-error response", () => {
    const result = toUserFriendlyMessage(raw, 400);

    assert.equal(result.title, "Syntax Error");
    assert.equal(result.rawMessage, raw);
    assert.equal(result.syntaxError?.message, "Invalid input 'nod'");
    assert.match(renderToStaticMarkup(result.description), /Invalid input &#x27;nod&#x27;/);
    assert.match(result.hint ?? "", /highlighted position/);
  });

  it("uses the FOREACH catalog hint without losing the syntax position", () => {
    const query = "MATCH (n) FOREACH (x IN [1] | RETURN x)";
    const raw = `Invalid input 'RETURN': expected ')', errCtx: ${query}, pos 29`;
    const result = toUserFriendlyMessage(raw, 400, { query });
    assert.equal(result.title, "Syntax Error");
    assert.match(result.hint ?? "", /FOREACH can only contain updating clauses/);
    assert.match(result.hintLink?.href ?? "", /cypher\/foreach\.html$/);
    assert.equal(result.syntaxError?.contextOffset, query.indexOf("RETURN"));
    assert.match(renderToStaticMarkup(result.description), /<span class="font-bold text-xl underline mx-1">R<\/span>ETURN/);
  });

  it("does not derive a syntax hint from text in the query excerpt", () => {
    const query = "RETURN 'division by zero' + )";
    const raw = `Invalid input RParen, errCtx: ${query}, pos ${query.indexOf(")")}`;
    const result = toUserFriendlyMessage(raw, 400, { query });
    assert.equal(result.title, "Syntax Error");
    assert.equal(result.syntaxError?.contextOffset, query.indexOf(")"));
    assert.match(result.hint ?? "", /highlighted position/);
    assert.equal(result.hintLink, undefined);
  });

  it("highlights a likely function-argument typo using the query context", () => {
    const result = toUserFriendlyMessage(raw, 400, { query: "MATCH (node) RETURN id(nod)" });
    const markup = renderToStaticMarkup(result.description);

    assert.equal(result.title, "Syntax Error");
    assert.match(markup, /&#x27;nod&#x27; not defined/);
    assert.match(markup, /<span class="font-bold text-xl underline mx-1">n<\/span>od/);
  });

  it("formats a syntax error against the executed query when a UNION is wrapped", () => {
    const query = "RETURN 1 UNION RETURN )";
    const [executedQuery] = getQueryWithLimit(query, 300);
    const position = executedQuery.indexOf(")");
    const raw = `Invalid input RParen, errCtx: ${executedQuery.replace(/\n/g, " ")}, pos ${position}`;
    const result = toUserFriendlyMessage(raw, 400, { query, executedQuery });

    assert.equal(result.title, "Syntax Error");
    assert.equal(result.syntaxError?.context, executedQuery);
    assert.equal(result.syntaxError?.contextOffset, position);
    assert.match(renderToStaticMarkup(result.description), /<span class="font-bold text-xl underline mx-1">\)<\/span>/);
  });

  it("uses the executed query when an appended limit causes the syntax error", () => {
    const query = "RETURN 1 +";
    const [executedQuery] = getQueryWithLimit(query, 300);
    const position = executedQuery.indexOf("LIMIT");
    const raw = `Invalid input 'LIMIT': expected an expression, errCtx: ${executedQuery}, pos ${position}`;
    const result = toUserFriendlyMessage(raw, 400, { query, executedQuery });

    assert.equal(result.title, "Syntax Error");
    assert.equal(result.syntaxError?.context, executedQuery);
    assert.equal(result.syntaxError?.contextOffset, position);
    assert.match(renderToStaticMarkup(result.description), /<span class="font-bold text-xl underline mx-1">L<\/span>IMIT/);
  });
});

afterEach(() => {
  setActiveConnectionIdGlobal(null);
});

describe("graph list refresh", () => {
  it("does not fetch while offline", async () => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = () => assert.fail("offline refresh must not fetch");
    try {
      assert.equal(await fetchOptions(noopToast, noopIndicator, "offline"), null);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("pins refreshes to the requested connection and auto-selects only a single graph", async () => {
    const originalFetch = globalThis.fetch;
    const calls: { url: string; connection: string | null; method: string | undefined }[] = [];
    const responses = [["graph"], ['""'], ["one", "two"], []];
    globalThis.fetch = async (input, init) => {
      calls.push({
        url: String(input),
        connection: new Headers(init?.headers).get("X-Connection-Id"),
        method: init?.method,
      });
      return Response.json({ opts: responses[calls.length - 1] });
    };
    const indicators: string[] = [];
    try {
      setActiveConnectionIdGlobal("active");
      assert.deepEqual(await fetchOptions(noopToast, (value) => indicators.push(value), "online", "captured"), {
        opts: ["graph"], autoSelect: "graph",
      });
      assert.deepEqual(await fetchOptions(noopToast, (value) => indicators.push(value), "online", null), {
        opts: ['""'], autoSelect: "",
      });
      assert.deepEqual(await fetchOptions(noopToast, (value) => indicators.push(value), "online"), {
        opts: ["one", "two"], autoSelect: null,
      });
      assert.deepEqual(await fetchOptions(noopToast, (value) => indicators.push(value), "online"), {
        opts: [], autoSelect: null,
      });
      assert.deepEqual(calls, [
        { url: "/api/graph", connection: "captured", method: "GET" },
        { url: "/api/graph", connection: null, method: "GET" },
        { url: "/api/graph", connection: "active", method: "GET" },
        { url: "/api/graph", connection: "active", method: "GET" },
      ]);
      assert.deepEqual(indicators, ["online", "online", "online", "online"]);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("does not apply an error response as a graph list", async () => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async () => Response.json({ message: "server failure" }, { status: 503 });
    const indicators: string[] = [];
    const toasts: string[] = [];
    try {
      assert.equal(await fetchOptions((toast) => toasts.push(toast.title), (value) => indicators.push(value), "online"), null);
      assert.deepEqual(indicators, ["offline"]);
      assert.deepEqual(toasts, ["Error"]);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});

describe("graph memory usage", () => {
  it("decodes nested values and pins the encoded graph request and abort signal", async () => {
    const originalFetch = globalThis.fetch;
    const calls: { url: string; connection: string | null; signal: AbortSignal | null | undefined }[] = [];
    globalThis.fetch = async (input, init) => {
      calls.push({
        url: String(input),
        connection: new Headers(init?.headers).get("X-Connection-Id"),
        signal: init?.signal,
      });
      return Response.json({ result: ["total", 42, "nodes", ["count", 3, "labels", ["Person", 2]]] });
    };
    const controller = new AbortController();
    try {
      setActiveConnectionIdGlobal("active");
      const expected = new Map<string, MemoryValue>([
        ["total", 42],
        ["nodes", new Map<string, MemoryValue>([["count", 3], ["labels", new Map([["Person", 2]])]])],
      ]);
      assert.deepEqual(await getMemoryUsage("name /#", noopToast, noopIndicator, "captured", controller.signal), expected);
      assert.deepEqual(await getMemoryUsage("name", noopToast, noopIndicator, null), expected);
      assert.deepEqual(await getMemoryUsage("name", noopToast, noopIndicator), expected);
      assert.deepEqual(calls, [
        { url: "/api/graph/name%20%2F%23/memory", connection: "captured", signal: controller.signal },
        { url: "/api/graph/name/memory", connection: null, signal: undefined },
        { url: "/api/graph/name/memory", connection: "active", signal: undefined },
      ]);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("treats unavailable memory data and aborted requests as optional", async () => {
    const originalFetch = globalThis.fetch;
    const toasts: string[] = [];
    const indicators: string[] = [];
    const toast = (value: { title: string }) => toasts.push(value.title);
    const indicator = (value: "online" | "offline") => indicators.push(value);
    try {
      globalThis.fetch = async () => new Response("Not allowed", { status: 403 });
      assert.deepEqual(await getMemoryUsage("graph", toast, indicator), new Map());
      globalThis.fetch = async () => { throw createAbortError(); };
      assert.deepEqual(await getMemoryUsage("graph", toast, indicator), new Map());
      assert.deepEqual(toasts, []);
      assert.deepEqual(indicators, []);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});

describe("API URL normalization", () => {
  for (const scenario of ["removal", "different target", "identity change", "current"] as const) {
    it(`handles an invalid session from a graph read after ${scenario}`, async () => {
      const originalFetch = globalThis.fetch;
      const originalWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
      const response = Promise.withResolvers<Response>();
      const gate = createConnectionGraphReadGate();
      const token = gate.capture();
      let identity = "user-a";
      const currentSession = captureGraphSessionOwner(() => ({ identity, status: "authenticated" }));
      let signOutRequests = 0;
      const indicators: string[] = [];
      Object.defineProperty(globalThis, "window", {
        configurable: true, value: { location: { href: "http://localhost/graph" } },
      });
      globalThis.fetch = async input => {
        if (String(input) === "/api/graph") return response.promise;
        if (String(input).endsWith("/csrf")) return Response.json({ csrfToken: "test" });
        signOutRequests += 1;
        throw new Error("sign-out unavailable");
      };
      try {
        const request = fetchOptions(noopToast, state => { indicators.push(state); }, "online", null, () => gate.isCurrent(token) && currentSession());
        if (scenario === "removal") {
          gate.block();
          gate.release();
        }
        if (scenario === "different target") gate.invalidate();
        if (scenario === "identity change") identity = "user-b";
        response.resolve(new Response(null, { status: 401, headers: { "X-Session-Invalid": "1" } }));
        assert.equal(await request, null);
        await new Promise(resolve => setImmediate(resolve));
        assert.equal(signOutRequests, scenario === "current" ? 1 : 0);
        assert.deepEqual(indicators, scenario === "current" ? ["offline"] : []);
      } finally {
        globalThis.fetch = originalFetch;
        if (originalWindow) Object.defineProperty(globalThis, "window", originalWindow);
        else Reflect.deleteProperty(globalThis, "window");
      }
    });
  }

  it("preserves error response bodies for callers to inspect", async () => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async () => Response.json(
      { message: "Authentication failed", code: "credentials_required" },
      { status: 400 },
    );

    try {
      const response = await securedFetch("/api/connections", {}, noopToast, noopIndicator);
      assert.equal(response.ok, false);
      assert.deepEqual(await response.json(), {
        message: "Authentication failed",
        code: "credentials_required",
      });
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("does not dispatch a secured request after its session owner is stale", async () => {
    const originalFetch = globalThis.fetch;
    let requests = 0;
    globalThis.fetch = async () => {
      requests += 1;
      return Response.json({});
    };

    try {
      await assert.rejects(
        securedFetch("/api/graph/demo", {}, noopToast, noopIndicator, undefined, () => false),
        isAbortError,
      );
      assert.equal(requests, 0);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("blocks database requests while the shared connection gate is held but allows connection recovery", async () => {
    const gate = Reflect.get(activeConnection, "connectionWorkGate");
    assert.ok(gate, "Expected the shared connection work gate");
    const originalFetch = globalThis.fetch;
    const requests: string[] = [];
    globalThis.fetch = async input => {
      requests.push(String(input));
      return Response.json({});
    };

    try {
      gate.block();
      await assert.rejects(securedFetch("/api/graph/demo", {}, noopToast, noopIndicator), /connection.*confirm/i);
      await assert.rejects(getSSEGraphResult("/api/graph/demo", noopToast, noopIndicator), /connection.*confirm/i);
      assert.deepEqual(requests, []);
      assert.equal((await securedFetch("/api/connections", { method: "POST" }, noopToast, noopIndicator)).ok, true);
      assert.deepEqual(requests, ["/api/connections"]);
      gate.release();
      assert.equal((await securedFetch("/api/graph/demo", {}, noopToast, noopIndicator)).ok, true);
      assert.deepEqual(requests, ["/api/connections", "/api/graph/demo"]);
    } finally {
      gate.reset();
      globalThis.fetch = originalFetch;
    }
  });

  it("discards a response from before a connection hold even after recovery", async () => {
    const gate = Reflect.get(activeConnection, "connectionWorkGate");
    assert.ok(gate, "Expected the shared connection work gate");
    const originalFetch = globalThis.fetch;
    const response = Promise.withResolvers<Response>();
    globalThis.fetch = () => response.promise;

    try {
      const request = securedFetch("/api/graph/demo", {}, noopToast, noopIndicator);
      gate.block();
      gate.release();
      response.resolve(Response.json({ result: "stale" }));
      await assert.rejects(request, isAbortError);
    } finally {
      gate.reset();
      globalThis.fetch = originalFetch;
    }
  });

  for (const outcome of ["session-invalid", "network-error"] as const) {
    it(`suppresses a stale secured request ${outcome} after recovery`, async () => {
      const gate = Reflect.get(activeConnection, "connectionWorkGate");
      assert.ok(gate, "Expected the shared connection work gate");
      const originalFetch = globalThis.fetch;
      const originalSignOut = globalThis.__utilsTestSignOut;
      const response = Promise.withResolvers<Response>();
      const indicators: string[] = [];
      const toasts: Parameters<ToastFn>[0][] = [];
      let signOuts = 0;
      const releaseSignOut = deferSessionInvalidationSignOut();
      globalThis.fetch = () => response.promise;
      globalThis.__utilsTestSignOut = async () => {
        signOuts += 1;
        throw new Error("Unexpected sign-out");
      };

      try {
        const request = securedFetch("/api/graph/demo", {}, toast => { toasts.push(toast); },
          value => { indicators.push(value); });
        gate.block();
        gate.release();
        if (outcome === "network-error") response.reject(new Error("network error"));
        else response.resolve(new Response("", { status: 401, headers: { "X-Session-Invalid": "1" } }));
        await assert.rejects(request, isAbortError);
        releaseSignOut();
        await Promise.resolve();
        assert.deepEqual({ indicators, toasts, signOuts }, { indicators: [], toasts: [], signOuts: 0 });
      } finally {
        releaseSignOut(true);
        gate.reset();
        globalThis.fetch = originalFetch;
        globalThis.__utilsTestSignOut = originalSignOut;
      }
    });
  }

  it("discards a stream result from before a connection hold even after recovery", async () => {
    const gate = Reflect.get(activeConnection, "connectionWorkGate");
    assert.ok(gate, "Expected the shared connection work gate");
    const originalEventSource = Object.getOwnPropertyDescriptor(globalThis, "EventSource");
    const listeners = new Map<string, (event: MessageEvent) => void>();
    let closed = false;
    class TestEventSource {
      addEventListener(name: string, listener: (event: MessageEvent) => void) {
        listeners.set(name, listener);
      }
      close() { closed = true; }
    }
    Object.defineProperty(globalThis, "EventSource", { configurable: true, value: TestEventSource });
    const indicators: string[] = [];

    try {
      const request = getSSEGraphResult("/api/graph/demo", noopToast, value => { indicators.push(value); });
      gate.block();
      gate.release();
      listeners.get("result")?.(new MessageEvent("result", { data: '{"result":"stale"}' }));
      await assert.rejects(request, isAbortError);
      assert.equal(closed, true);
      assert.deepEqual(indicators, []);
    } finally {
      gate.reset();
      if (originalEventSource) Object.defineProperty(globalThis, "EventSource", originalEventSource);
      else Reflect.deleteProperty(globalThis, "EventSource");
    }
  });

  it("shows a clear offline message for structured database status errors", async () => {
    const originalFetch = globalThis.fetch;
    const toasts: string[] = [];
    const indicators: string[] = [];
    globalThis.fetch = async () => Response.json({ status: "offline" }, { status: 503 });

    try {
      const response = await securedFetch(
        "/api/graph/demo",
        {},
        toast => { toasts.push(String(toast.description)); },
        state => { indicators.push(state); },
      );
      assert.equal(response.status, 503);
      assert.deepEqual(toasts, ["Database is offline."]);
      assert.deepEqual(indicators, ["offline"]);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("normalizes relative securedFetch URLs to root-relative paths", async () => {
    const originalFetch = globalThis.fetch;
    const calls: Array<{ input: RequestInfo | URL; init?: RequestInit }> = [];

    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push({ input, init });
      return new Response("{}", { status: 200, headers: { "Content-Type": "application/json" } });
    }) as typeof fetch;

    try {
      setActiveConnectionIdGlobal("conn-123");

      const response = await securedFetch("api/graph/demo", {}, noopToast, noopIndicator);

      assert.equal(response.status, 200);
      assert.equal(calls.length, 1);
      assert.equal(String(calls[0].input), "/api/graph/demo");
      assert.equal(calls[0].init?.headers instanceof Headers, true);
      assert.equal((calls[0].init?.headers as Headers).get("X-Connection-Id"), "conn-123");
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("does not repin an explicitly unbound securedFetch to the active connection", async () => {
    const originalFetch = globalThis.fetch;
    let connectionId: string | null = "unexpected";
    globalThis.fetch = async (_input, init) => {
      connectionId = new Headers(init?.headers).get("X-Connection-Id");
      return Response.json({});
    };

    try {
      setActiveConnectionIdGlobal("active-connection");
      await securedFetch("/api/graph/demo", {}, noopToast, noopIndicator, null);
      assert.equal(connectionId, null);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("preserves an explicit securedFetch connection header over the active connection", async () => {
    const originalFetch = globalThis.fetch;
    let connectionId: string | null = null;
    globalThis.fetch = async (_input, init) => {
      connectionId = new Headers(init?.headers).get("X-Connection-Id");
      return Response.json({});
    };

    try {
      setActiveConnectionIdGlobal("active-connection");
      await securedFetch(
        "/api/graph/demo",
        { headers: { "X-Connection-Id": "requested-connection" } },
        noopToast,
        noopIndicator,
      );
      assert.equal(connectionId, "requested-connection");
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("normalizes relative EventSource URLs to root-relative paths", async () => {
    const OriginalEventSource = globalThis.EventSource;
    let lastInstance: {
      url: string;
      listeners: Record<string, (event: MessageEvent) => void>;
      close: () => void;
    } | undefined;

    class MockEventSource {
      url: string;

      listeners: Record<string, (event: MessageEvent) => void>;

      constructor(url: string) {
        this.url = url;
        this.listeners = {};
        lastInstance = this;
      }

      addEventListener(name: string, listener: (event: MessageEvent) => void) {
        this.listeners[name] = listener;
      }

      close() {}
    }

    globalThis.EventSource = MockEventSource as unknown as typeof EventSource;

    try {
      setActiveConnectionIdGlobal("conn-456");
      const promise = getSSEGraphResult("api/graph/demo?query=RETURN 1", noopToast, noopIndicator);

      assert.ok(lastInstance);
      assert.equal(lastInstance?.url, "/api/graph/demo?query=RETURN 1&connectionId=conn-456");

      lastInstance?.listeners.result({ data: JSON.stringify({ ok: true }) } as MessageEvent);

      await assert.doesNotReject(async () => {
        assert.deepEqual(await promise, { ok: true });
      });
    } finally {
      globalThis.EventSource = OriginalEventSource;
      setActiveConnectionIdGlobal(null);
    }
  });

  it("stays quiet about a deleted graph only when the caller expects one", async () => {
    const OriginalEventSource = globalThis.EventSource;
    let listeners: Record<string, (event: MessageEvent) => void> = {};
    globalThis.EventSource = class {
      constructor() { listeners = {}; }

      addEventListener(name: string, listener: (event: MessageEvent) => void) { listeners[name] = listener; }

      close() {}
    } as unknown as typeof EventSource;

    try {
      for (const [message, missingGraphExpected, expectedToasts] of [
        ["ERR Invalid graph operation on empty key", true, 0],
        ["ERR Invalid graph operation on empty key", false, 1],
        ["Query timed out", true, 1],
      ] as const) {
        const toasts: unknown[] = [];
        const result = getSSEGraphResult("api/graph/demo/count/nodes", t => { toasts.push(t); }, noopIndicator, { missingGraphExpected });
        listeners.error({ data: JSON.stringify({ message, status: 400 }) } as MessageEvent);
        await assert.rejects(result);
        assert.equal(toasts.length, expectedToasts, `${message} (expected: ${missingGraphExpected})`);
      }
    } finally {
      globalThis.EventSource = OriginalEventSource;
    }
  });

  it("posts query parameters as JSON while preserving connection routing", async () => {
    const originalFetch = globalThis.fetch;
    const originalWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
    const calls: Array<{ input: RequestInfo | URL; init?: RequestInit }> = [];
    Object.defineProperty(globalThis, "window", {
      configurable: true,
      value: { location: { href: "http://localhost/graph" } },
    });
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push({ input, init });
      return new Response(
        "event: result\ndata: {\"data\":[\ndata: {\"n\":1}\ndata: ]}\n\n",
        { status: 200, headers: { "Content-Type": "text/event-stream" } },
      );
    }) as typeof fetch;

    try {
      const result = await getSSEGraphResult(
        "api/graph/demo?query=RETURN%201&timeout=30&readOnly=true",
        noopToast,
        noopIndicator,
        { connectionId: "conn-789", method: "POST" },
      );

      assert.deepEqual(result, { data: [{ n: 1 }] });
      assert.equal(calls.length, 1);
      assert.equal(calls[0].init?.method, "POST");
      assert.equal(calls[0].init?.credentials, "same-origin");
      assert.deepEqual(JSON.parse(String(calls[0].init?.body)), {
        query: "RETURN 1",
        timeout: "30",
      });
      const requestUrl = new URL(String(calls[0].input));
      assert.equal(requestUrl.pathname, "/api/graph/demo");
      assert.equal(requestUrl.searchParams.get("query"), null);
      assert.equal(requestUrl.searchParams.get("timeout"), null);
      assert.equal(requestUrl.searchParams.get("connectionId"), "conn-789");
      assert.equal(requestUrl.searchParams.get("readOnly"), "true");
    } finally {
      globalThis.fetch = originalFetch;
      if (originalWindow) {
        Object.defineProperty(globalThis, "window", originalWindow);
      } else {
        Reflect.deleteProperty(globalThis, "window");
      }
    }
  });
});

describe("securedFetch session invalidation", () => {
  it("starts one sign-out while it is in flight and retries after it fails", async () => {
    const originalFetch = globalThis.fetch;
    const originalWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
    const signOut = installDeferredSignOut();
    const toasts: string[] = [];
    const indicators: string[] = [];
    Object.defineProperty(globalThis, "window", {
      configurable: true,
      value: { location: { href: "http://localhost/graph" } },
    });
    globalThis.fetch = async (input) => {
      assert.equal(String(input), "/api/graph/demo");
      return new Response('{"message":"Expired"}', {
        status: 401,
        headers: { "X-Session-Invalid": "1" },
      });
    };

    const fetchInvalidSession = () => securedFetch(
      "/api/graph/demo",
      {},
      (toast) => { toasts.push(toast.title); },
      (state) => { indicators.push(state); },
    );

    try {
      const response = await fetchInvalidSession();

      assert.equal(response.status, 401);
      assert.deepEqual(toasts, []);
      assert.deepEqual(indicators, ["offline"]);
      assert.equal(signOut.attempts, 1);
      const attempt = signOut.attempt;
      assert.ok(attempt);
      assert.deepEqual(attempt.options, { callbackUrl: "/login" });

      await fetchInvalidSession();
      assert.equal(signOut.attempts, 1, "a second invalid response must not start another sign-out");

      attempt.reject(new Error("sign-out unavailable"));
      await assert.rejects(attempt.completion, /sign-out unavailable/);
      await fetchInvalidSession();
      assert.equal(signOut.attempts, 2, "a failed sign-out must not block the next one");
      assert.deepEqual(toasts, []);
      assert.deepEqual(indicators, ["offline", "offline", "offline"]);
    } finally {
      if (signOut.attempt) {
        signOut.attempt.reject(new Error("test cleanup"));
        await signOut.attempt.completion.catch(() => {});
      }
      signOut.restore();
      globalThis.fetch = originalFetch;
      if (originalWindow) Object.defineProperty(globalThis, "window", originalWindow);
      else Reflect.deleteProperty(globalThis, "window");
    }
  });

  it("does not sign out for an ordinary unauthorized response", async () => {
    const originalFetch = globalThis.fetch;
    const originalWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
    const signOut = installDeferredSignOut();
    const toasts: string[] = [];
    const indicators: string[] = [];
    Object.defineProperty(globalThis, "window", {
      configurable: true,
      value: { location: { href: "http://localhost/graph" } },
    });
    globalThis.fetch = async () => new Response('{"message":"Unauthorized"}', { status: 401 });

    try {
      const response = await securedFetch(
        "/api/graph/demo",
        {},
        (toast) => { toasts.push(toast.title); },
        (state) => { indicators.push(state); },
      );

      assert.equal(response.status, 401);
      assert.equal(signOut.attempts, 0);
      assert.equal(toasts.length, 1);
      assert.deepEqual(indicators, ["offline"]);
    } finally {
      globalThis.fetch = originalFetch;
      if (originalWindow) Object.defineProperty(globalThis, "window", originalWindow);
      else Reflect.deleteProperty(globalThis, "window");
      signOut.restore();
    }
  });
});

it("protects tutorial graph reads on POST while permitting explicit tutorial creation", async (t) => {
  const originalFetch = globalThis.fetch;
  const originalWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: { location: { href: "http://localhost/graph" } },
  });
  const calls: string[] = [];
  globalThis.fetch = async (input) => {
    calls.push(String(input));
    return new Response('event: result\ndata: {"data":[]}\n\n');
  };
  t.after(() => {
    globalThis.fetch = originalFetch;
    if (originalWindow) Object.defineProperty(globalThis, "window", originalWindow);
    else Reflect.deleteProperty(globalThis, "window");
  });

  for (const allowTutorialCreation of [false, true]) {
    await getSSEGraphResult(
      "/api/graph/tutorial-social-demo-owned?query=RETURN%201",
      noopToast,
      noopIndicator,
      { method: "POST", connectionId: "tutorial-connection", allowTutorialCreation },
    );
    const url = new URL(calls.at(-1)!);
    assert.equal(url.searchParams.get("readOnly"), allowTutorialCreation ? null : "true");
    assert.equal(url.searchParams.get("connectionId"), "tutorial-connection");
    assert.equal(url.searchParams.has("query"), false);
  }
});

type MockToast = { title?: unknown; description?: unknown; variant?: unknown };

it("ignores POST response side effects when abort wins the body-read continuation race", async () => {
  const originalFetch = globalThis.fetch;
  const originalWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
  let windowReads = 0;
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    get: () => { windowReads += 1; return { location: { href: "http://localhost/graph" } }; },
  });
  try {
    for (const [body, status] of [
      ['event: result\ndata: {"data":[]}\n\n', 200],
      ['event: error\ndata: {"message":"Backend failed","status":500}\n\n', 200],
      ['{"message":"Expired","code":"SESSION_INVALID"}', 401],
    ] as const) {
      const controller = new AbortController();
      const response = new Response(body, { status });
      response.text = () => {
        const text = Promise.resolve(body);
        text.then(() => controller.abort());
        return text;
      };
      globalThis.fetch = async () => response;
      const toasts: MockToast[] = [];
      const indicators: string[] = [];
      const result = getSSEGraphResult(
        "/api/graph/demo?query=RETURN%201",
        toast => { toasts.push(toast); },
        state => { indicators.push(state); },
        { method: "POST", signal: controller.signal },
      );
      await assert.rejects(result, isAbortError);
      await new Promise(resolve => setImmediate(resolve));
      assert.deepEqual(toasts, []);
      assert.deepEqual(indicators, []);
    }
    assert.equal(windowReads, 3, "stale session errors must not initiate sign-out");
  } finally {
    globalThis.fetch = originalFetch;
    if (originalWindow) Object.defineProperty(globalThis, "window", originalWindow);
    else Reflect.deleteProperty(globalThis, "window");
  }
});

it("reports an empty successful POST stream instead of silently rejecting", async () => {
  const originalFetch = globalThis.fetch;
  const originalWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
  Object.defineProperty(globalThis, "window", {
    configurable: true, value: { location: { href: "http://localhost/graph" } },
  });
  globalThis.fetch = async () => new Response("", {
    status: 200, headers: { "Content-Type": "text/event-stream" },
  });
  const toasts: MockToast[] = [];
  const indicators: string[] = [];
  try {
    await assert.rejects(getSSEGraphResult(
      "/api/graph/demo?query=RETURN%201",
      toast => { toasts.push(toast); },
      state => { indicators.push(state); },
      { method: "POST" },
    ), /Invalid server response/);
    assert.equal(toasts.length, 1);
    assert.ok(toasts[0].description);
    assert.equal(indicators.at(-1), "offline");
  } finally {
    globalThis.fetch = originalFetch;
    if (originalWindow) Object.defineProperty(globalThis, "window", originalWindow);
    else Reflect.deleteProperty(globalThis, "window");
  }
});

describe("getSSEGraphResult POST failures", () => {
  const originalFetch = globalThis.fetch;
  const originalWindow = Object.getOwnPropertyDescriptor(globalThis, "window");

  afterEach(() => {
    globalThis.fetch = originalFetch;
    if (originalWindow) Object.defineProperty(globalThis, "window", originalWindow);
    else Reflect.deleteProperty(globalThis, "window");
  });

  async function runPost(fetchImpl: typeof fetch, options: { query?: string; signal?: AbortSignal; sessionStorage?: Pick<Storage, "getItem"> } = {}) {
    Object.defineProperty(globalThis, "window", {
      configurable: true, value: {
        location: { href: "http://localhost/graph", origin: "http://localhost" },
        sessionStorage: options.sessionStorage ?? { getItem: () => null },
      },
    });
    globalThis.fetch = fetchImpl;
    const toasts: Array<Record<string, unknown>> = [];
    const indicators: string[] = [];
    const error = await getSSEGraphResult(
      "/api/graph/demo?query=RETURN%201",
      (t) => { toasts.push(t as Record<string, unknown>); },
      (state) => { indicators.push(state); },
      { ...options, method: "POST" },
    ).then(() => assert.fail("expected a rejection"), (reason: unknown) => reason as Error);
    return { error, toasts, indicators };
  }

  it("reports a non-OK response with the server message and the query", async () => {
    const query = "MATCH (n) RETURN n";
    const { error, toasts, indicators } = await runPost(
      async () => new Response('{"message":"Boom"}', { status: 500 }),
      { query },
    );
    assert.equal(error.message, "Boom");
    assert.equal(toasts.length, 1);
    assert.equal(toasts[0].query, query);
    assert.deepEqual(indicators, ["offline"]);
  });

  it("uses the executed query for a rewritten syntax error and retains the source query", async () => {
    const query = "RETURN 1 UNION RETURN )";
    const [executedQuery] = getQueryWithLimit(query, 300);
    const raw = `Invalid input RParen, errCtx: ${executedQuery.replace(/\n/g, " ")}, pos ${executedQuery.indexOf(")")}`;
    Object.defineProperty(globalThis, "window", {
      configurable: true, value: { location: { href: "http://localhost/graph", origin: "http://localhost" } },
    });
    globalThis.fetch = async () => new Response(JSON.stringify({ message: raw }), { status: 400 });
    const toasts: Array<Record<string, unknown>> = [];
    await assert.rejects(getSSEGraphResult(
      `/api/graph/demo?query=${encodeURIComponent(executedQuery)}`,
      toast => { toasts.push(toast as Record<string, unknown>); },
      noopIndicator,
      { query, method: "POST" },
    ));
    assert.equal(toasts[0].title, "Syntax Error");
    assert.equal(toasts[0].query, query);
    assert.match(renderToStaticMarkup(toasts[0].description as React.ReactNode), /<span class="font-bold text-xl underline mx-1">\)<\/span>/);
  });

  it("falls back to a generic message for an empty 401 body", async () => {
    const { error, toasts, indicators } = await runPost(async () => new Response(null, { status: 401 }));
    assert.equal(error.message, "Request failed");
    assert.equal(toasts.length, 1);
    assert.deepEqual(indicators, ["offline"]);
  });

  it("keeps the indicator untouched for a client error event", async () => {
    const { error, toasts, indicators } = await runPost(async () => new Response(
      'event: error\ndata: {"message":"Bad input","status":400}\n\n',
      { status: 200 },
    ));
    assert.equal(error.message, "Bad input");
    assert.equal(toasts.length, 1);
    assert.deepEqual(indicators, []);
  });

  it("rejects a malformed result event as an invalid server response", async (t) => {
    const consoleError = t.mock.method(console, "error", () => {});
    const { error, toasts, indicators } = await runPost(async () => new Response("event: result\ndata: {bad\n\n"));
    assert.equal(error.message, "Invalid server response");
    assert.equal(toasts.length, 1);
    assert.deepEqual(indicators, ["offline"]);
    assert.equal(consoleError.mock.callCount(), 1);
    assert.equal(consoleError.mock.calls[0].arguments[0], "Failed to parse SSE result event:");
  });

  it("reports network failures with a generic toast", async () => {
    for (const [failure, message] of [[new Error("net down"), "net down"], ["net down", "Network or server error"]] as const) {
      const { error, toasts, indicators } = await runPost(async () => { throw failure; });
      assert.equal(error.message, message);
      assert.deepEqual(toasts.map(toast => toast.description), ["Network or server error"]);
      assert.deepEqual(indicators, ["offline"]);
    }
  });

  it("ignores a body-read failure once an abort has settled the request", async () => {
    const controller = new AbortController();
    const response = new Response("unused");
    response.text = () => {
      controller.abort();
      return Promise.reject(new Error("body aborted"));
    };
    const { error, toasts, indicators } = await runPost(async () => response, { signal: controller.signal });
    assert.ok(isAbortError(error));
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(toasts, []);
    assert.deepEqual(indicators, []);
  });

  it("signs out without a toast when the session is invalid", async () => {
    const signOut = installDeferredSignOut();
    try {
      const { error, toasts, indicators } = await runPost(async (input) => {
        const url = String(input);
        if (url.includes("/api/graph/")) {
          return new Response('{"message":"Expired","code":"SESSION_INVALID"}', { status: 401 });
        }
        throw new Error(`Unexpected fetch: ${url}`);
      });

      assert.equal(error.message, "Expired");
      assert.deepEqual(toasts, []);
      assert.deepEqual(indicators, ["offline"]);
      assert.equal(signOut.attempts, 1);
      const attempt = signOut.attempt;
      assert.ok(attempt);
      assert.deepEqual(attempt.options, { callbackUrl: "/login" });
      attempt.reject(new Error("sign-out unavailable"));
      await assert.rejects(attempt.completion, /sign-out unavailable/);
    } finally {
      if (signOut.attempt) {
        signOut.attempt.reject(new Error("test cleanup"));
        await signOut.attempt.completion.catch(() => {});
      }
      signOut.restore();
    }
  });

  it("defers invalid-session sign-out during password reauthentication and honors its saved target", async () => {
    const target = "/login?host=db.example.test&port=6380&username=alice&tls=true&signedOut=true";
    let signOutAttempts = 0;
    let callbackUrl: string | null = null;
    const release = deferSessionInvalidationSignOut();
    const releaseSecond = deferSessionInvalidationSignOut();
    try {
      const { error } = await runPost(async (input, init) => {
        const url = String(input);
        if (url.includes("/api/graph/")) {
          return new Response('{"message":"Expired","code":"SESSION_INVALID"}', { status: 401 });
        }
        if (url.endsWith("/csrf")) return Response.json({ csrfToken: "csrf" });
        signOutAttempts += 1;
        callbackUrl = new URLSearchParams(String(init?.body)).get("callbackUrl");
        throw new Error("sign-out unavailable");
      }, {
        sessionStorage: {
          getItem: key => key === "passwordChangeLogoutTarget" ? target : null,
        },
      });

      assert.equal(error.message, "Expired");
      assert.equal(signOutAttempts, 0);
      release();
      assert.equal(signOutAttempts, 0);
      releaseSecond();
      for (let i = 0; i < 100 && signOutAttempts === 0; i += 1) {
        await new Promise(resolve => setImmediate(resolve));
      }
      assert.equal(signOutAttempts, 1);
      assert.equal(callbackUrl, target);
      await new Promise(resolve => setImmediate(resolve));
    } finally {
      release(true);
      releaseSecond(true);
    }
  });

  it("discards a deferred invalid-session sign-out when password reauthentication handles it", async () => {
    let signOutAttempts = 0;
    const release = deferSessionInvalidationSignOut();
    try {
      await runPost(async input => {
        const url = String(input);
        if (url.includes("/api/graph/")) {
          return new Response('{"message":"Expired","code":"SESSION_INVALID"}', { status: 401 });
        }
        if (url.endsWith("/csrf")) return Response.json({ csrfToken: "csrf" });
        signOutAttempts += 1;
        throw new Error("sign-out unavailable");
      });

      assert.equal(signOutAttempts, 0);
      release(true);
      await new Promise(resolve => setImmediate(resolve));
      assert.equal(signOutAttempts, 0);
    } finally {
      release(true);
    }
  });
});

describe("getSSEGraphResult error handling", () => {
  it("rejects malformed EventSource result payloads and marks the connection offline", async (t) => {
    const mock = installMockEventSource();
    const consoleError = t.mock.method(console, "error", () => {});
    const indicators: string[] = [];
    try {
      const promise = getSSEGraphResult(
        "api/graph/demo?query=RETURN 1",
        noopToast,
        (indicator) => { indicators.push(indicator); },
      );
      const instance = mock.getInstance();
      instance.listeners.result({ data: "not-json" } as MessageEvent);

      await assert.rejects(promise, /Invalid server response/);
      assert.deepEqual(indicators, ["offline"]);
      assert.equal(consoleError.mock.callCount(), 1);
      assert.equal(instance.closed, true);
    } finally {
      mock.restore();
    }
  });

  it("routes a native EventSource error (no data) to the network/offline fallback", async () => {
    const mock = installMockEventSource();
    const toasts: MockToast[] = [];
    const indicators: string[] = [];
    try {
      const promise = getSSEGraphResult(
        "api/graph/demo?query=RETURN 1",
        (t) => { toasts.push(t as MockToast); },
        (i) => { indicators.push(i); },
      );
      const instance = mock.getInstance();

      // A native "error" event carries no data — the listener must not handle it.
      instance.listeners.error({ data: undefined } as unknown as MessageEvent);
      // The onerror fallback provides the network/offline handling.
      instance.onerror?.();

      await assert.rejects(promise, /Network or server error/);
      assert.equal(toasts.length, 1);
      assert.equal(toasts[0].description, "Network or server error");
      assert.equal(indicators.includes("offline"), true);
    } finally {
      mock.restore();
    }
  });

  it("handles a server-sent error event (with data) and suppresses the onerror fallback", async () => {
    const mock = installMockEventSource();
    const toasts: MockToast[] = [];
    try {
      const promise = getSSEGraphResult(
        "api/graph/demo?query=RETURN 1",
        (t) => { toasts.push(t as MockToast); },
        () => {},
      );
      const instance = mock.getInstance();

      instance.listeners.error({ data: JSON.stringify({ message: "boom", status: 400 }) } as MessageEvent);
      // A subsequent native onerror must be a no-op (already handled).
      instance.onerror?.();

      await assert.rejects(promise, /boom/);
      // Only the server-error toast fires, not the network fallback.
      assert.equal(toasts.length, 1);
    } finally {
      mock.restore();
    }
  });

  it("starts sign-out when an EventSource reports an invalid session", async () => {
    const mock = installMockEventSource();
    const originalWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
    const signOut = installDeferredSignOut();
    Object.defineProperty(globalThis, "window", {
      configurable: true,
      value: { location: { href: "http://localhost/graph" } },
    });
    const toasts: MockToast[] = [];
    const indicators: string[] = [];

    try {
      const promise = getSSEGraphResult(
        "api/graph/demo?query=RETURN 1",
        (toast) => { toasts.push(toast as MockToast); },
        (indicator) => { indicators.push(indicator); },
      );
      mock.getInstance().listeners.error({
        data: JSON.stringify({ message: "Expired", status: 401, code: "SESSION_INVALID" }),
      } as MessageEvent);

      await assert.rejects(promise, /Expired/);
      assert.deepEqual(toasts, []);
      assert.deepEqual(indicators, ["offline"]);
      assert.equal(signOut.attempts, 1);
      const attempt = signOut.attempt;
      assert.ok(attempt);
      assert.deepEqual(attempt.options, { callbackUrl: "/login" });
      attempt.reject(new Error("sign-out unavailable"));
      await assert.rejects(attempt.completion, /sign-out unavailable/);
    } finally {
      if (signOut.attempt) {
        signOut.attempt.reject(new Error("test cleanup"));
        await signOut.attempt.completion.catch(() => {});
      }
      signOut.restore();
      if (originalWindow) Object.defineProperty(globalThis, "window", originalWindow);
      else Reflect.deleteProperty(globalThis, "window");
      mock.restore();
    }
  });

  it("extracts a plain-text server error from malformed error-event JSON", async (t) => {
    const mock = installMockEventSource();
    const consoleError = t.mock.method(console, "error", () => {});
    const toasts: MockToast[] = [];
    try {
      const promise = getSSEGraphResult(
        "api/graph/demo?query=RETURN 1",
        (toast) => { toasts.push(toast as MockToast); },
        () => {},
      );
      mock.getInstance().listeners.error({ data: "upstream failure" } as MessageEvent);

      await assert.rejects(promise, /upstream failure/);
      assert.equal(toasts.length, 1);
      assert.equal(consoleError.mock.callCount(), 1);
      assert.equal(consoleError.mock.calls[0].arguments[0], "Failed to parse SSE error event:");
    } finally {
      mock.restore();
    }
  });

  it("falls back to the EventSource error message when the payload omits one", async () => {
    const mock = installMockEventSource();
    try {
      const promise = getSSEGraphResult(
        "api/graph/demo?query=RETURN 1",
        noopToast,
        () => {},
      );
      mock.getInstance().listeners.error({
        data: JSON.stringify({ status: 400 }),
        message: "server supplied fallback",
      } as unknown as MessageEvent);

      await assert.rejects(promise, /server supplied fallback/);
    } finally {
      mock.restore();
    }
  });

  it("propagates options.query and the server message into the error toast payload", async () => {
    const mock = installMockEventSource();
    const toasts: Array<Record<string, unknown>> = [];
    try {
      const query = "MATCH (n) RETURN n";
      const promise = getSSEGraphResult(
        "api/graph/demo?query=RETURN 1",
        (t) => { toasts.push(t as Record<string, unknown>); },
        () => {},
        { query },
      );
      const instance = mock.getInstance();

      instance.listeners.error({ data: JSON.stringify({ message: "Syntax error near WHERE", status: 400 }) } as MessageEvent);

      await assert.rejects(promise);
      assert.equal(toasts.length, 1);
      const payload = toasts[0];
      // The originating query is carried through for error highlighting/debugging.
      assert.equal(payload.query, query);
      assert.equal(payload.variant, "destructive");
      assert.equal(typeof payload.title, "string");
      // The raw server message is preserved (verbatim or behind "See more").
      assert.ok(JSON.stringify(payload).includes("Syntax error near WHERE"));
    } finally {
      mock.restore();
    }
  });

  it("uses the executed query for rewritten syntax errors from EventSource", async () => {
    const mock = installMockEventSource();
    const toasts: Array<Record<string, unknown>> = [];
    try {
      const query = "RETURN 1 UNION RETURN )";
      const [executedQuery] = getQueryWithLimit(query, 300);
      const raw = `Invalid input RParen, errCtx: ${executedQuery.replace(/\n/g, " ")}, pos ${executedQuery.indexOf(")")}`;
      const promise = getSSEGraphResult(
        `api/graph/demo?query=${encodeURIComponent(executedQuery)}`,
        toast => { toasts.push(toast as Record<string, unknown>); },
        noopIndicator,
        { query },
      );
      mock.getInstance().listeners.error({ data: JSON.stringify({ message: raw, status: 400 }) } as MessageEvent);
      await assert.rejects(promise);
      assert.equal(toasts[0].title, "Syntax Error");
      assert.equal(toasts[0].query, query);
    } finally {
      mock.restore();
    }
  });
});

describe("getMetaStats", () => {
  async function runMetaStats(payload: unknown): Promise<unknown> {
    const mock = installMockEventSource();
    try {
      const promise = getMetaStats("demo", () => {}, () => {});
      const instance = mock.getInstance();
      instance.listeners.result({ data: JSON.stringify(payload) } as MessageEvent);
      return await promise;
    } finally {
      mock.restore();
    }
  }

  it("returns [labels, relationships] entries for a valid response", async () => {
    const result = await runMetaStats({ data: [{ labels: { Person: 5 }, relationships: { KNOWS: 3 } }] });
    assert.deepEqual(result, [[["Person", 5]], [["KNOWS", 3]]]);
  });

  it("returns empty entries when labels/relationships are empty objects", async () => {
    const result = await runMetaStats({ data: [{ labels: {}, relationships: {} }] });
    assert.deepEqual(result, [[], []]);
  });

  it("returns undefined when labels is an array (malformed)", async () => {
    const result = await runMetaStats({ data: [{ labels: [], relationships: {} }] });
    assert.equal(result, undefined);
  });

  it("returns undefined when a metadata field is missing", async () => {
    const result = await runMetaStats({ data: [{ relationships: {} }] });
    assert.equal(result, undefined);
  });

  it("returns undefined for an empty name without opening a connection", async () => {
    const result = await getMetaStats("", () => {}, () => {});
    assert.equal(result, undefined);
  });

  it("logs unexpected request failures and resolves undefined", async () => {
    const mock = installMockEventSource();
    const originalError = console.error;
    const errors: unknown[][] = [];
    console.error = (...args) => { errors.push(args); };
    try {
      const result = getMetaStats("demo", noopToast, noopIndicator);
      mock.getInstance().onerror?.();

      assert.equal(await result, undefined);
      assert.equal(errors.length, 1);
      assert.equal(errors[0][0], "Failed to fetch meta stats:");
      assert.equal((errors[0][1] as Error).message, "Network or server error");
    } finally {
      console.error = originalError;
      mock.restore();
    }
  });
});

describe("connection epoch", () => {
  afterEach(() => setActiveConnectionIdGlobal(null));

  it("increments only when switching away from an established connection", () => {
    setActiveConnectionIdGlobal("a"); // null→id establishment → no bump
    const e1 = getConnectionEpoch();
    setActiveConnectionIdGlobal("a"); // same id → no bump
    assert.equal(getConnectionEpoch(), e1);
    setActiveConnectionIdGlobal("b"); // change → bump
    assert.equal(getConnectionEpoch(), e1 + 1);
    setActiveConnectionIdGlobal(null); // change → bump
    assert.equal(getConnectionEpoch(), e1 + 2);
  });

  it("does not bump on the initial null -> id establishment (first page load)", () => {
    setActiveConnectionIdGlobal(null);
    const e0 = getConnectionEpoch();
    setActiveConnectionIdGlobal("a"); // establish → no bump, so the first load isn't discarded
    assert.equal(getConnectionEpoch(), e0);
    setActiveConnectionIdGlobal("b"); // real switch → bump
    assert.equal(getConnectionEpoch(), e0 + 1);
  });

  it("detects A -> B -> A as a change (epoch differs from the first A)", () => {
    setActiveConnectionIdGlobal("a");
    const eA = getConnectionEpoch();
    setActiveConnectionIdGlobal("b");
    setActiveConnectionIdGlobal("a"); // same id as start, but connection was switched
    assert.notEqual(getConnectionEpoch(), eA);
  });
});

describe("graph list generation", () => {
  it("increments when a mutation supersedes an in-flight list read", () => {
    const generation = getGraphListGeneration();

    supersedeGraphLists();
    assert.equal(getGraphListGeneration(), generation + 1);
    supersedeGraphLists();
    assert.equal(getGraphListGeneration(), generation + 2);
  });
});

describe("abort helpers", () => {
  it("createAbortError produces an AbortError-named error recognized by isAbortError", () => {
    const err = createAbortError();
    assert.equal(err.name, "AbortError");
    assert.equal(isAbortError(err), true);
  });

  it("isAbortError recognizes native AbortError and rejects non-aborts", () => {
    const native = new Error("stop");
    native.name = "AbortError";
    assert.equal(isAbortError(native), true);
    // Real fetch / AbortController aborts reject with a DOMException, which is
    // not an `instanceof Error` in browsers — it must still be recognized.
    assert.equal(isAbortError(new DOMException("Aborted", "AbortError")), true);
    // Any object whose name is "AbortError" (defensive against host differences).
    assert.equal(isAbortError({ name: "AbortError" }), true);
    assert.equal(isAbortError(new Error("boom")), false);
    assert.equal(isAbortError(new DOMException("Timeout", "TimeoutError")), false);
    assert.equal(isAbortError(null), false);
    assert.equal(isAbortError("AbortError"), false);
  });
});

describe("getSSEGraphResult connection routing & cancellation", () => {
  afterEach(() => setActiveConnectionIdGlobal(null));

  it("uses an explicit connectionId in the stream URL instead of the global", async () => {
    const mock = installMockEventSource();
    try {
      setActiveConnectionIdGlobal("global-conn");
      const promise = getSSEGraphResult(
        "api/graph/demo?query=RETURN 1",
        () => {},
        () => {},
        { connectionId: "explicit-conn" },
      );
      const instance = mock.getInstance();
      assert.ok(instance.url.includes("connectionId=explicit-conn"));
      assert.ok(!instance.url.includes("global-conn"));
      instance.listeners.result({ data: JSON.stringify({ ok: true }) } as MessageEvent);
      assert.deepEqual(await promise, { ok: true });
    } finally {
      mock.restore();
    }
  });

  it("rejects with AbortError and never opens a stream when the signal is pre-aborted", async () => {
    const mock = installMockEventSource();
    const controller = new AbortController();
    controller.abort();
    try {
      await assert.rejects(
        getSSEGraphResult("api/graph/demo?query=1", () => {}, () => {}, { signal: controller.signal }),
        (e) => isAbortError(e),
      );
      // EventSource was never constructed.
      assert.throws(() => mock.getInstance());
    } finally {
      mock.restore();
    }
  });

  it("aborting in flight closes the stream, rejects AbortError, and suppresses toasts/indicator", async () => {
    const mock = installMockEventSource();
    const controller = new AbortController();
    const toasts: MockToast[] = [];
    const indicators: string[] = [];
    try {
      const promise = getSSEGraphResult(
        "api/graph/demo?query=1",
        (t) => { toasts.push(t as MockToast); },
        (i) => { indicators.push(i); },
        { signal: controller.signal },
      );
      const instance = mock.getInstance();

      controller.abort();
      assert.equal(instance.closed, true);

      // A late server error event that arrives after abort must not toast.
      instance.listeners.error?.({ data: JSON.stringify({ message: "boom", status: 500 }) } as MessageEvent);

      await assert.rejects(promise, (e) => isAbortError(e));
      assert.equal(toasts.length, 0);
      assert.equal(indicators.length, 0);
    } finally {
      mock.restore();
    }
  });

  it("getMetaStats resolves to undefined (no throw) when its request is aborted", async () => {
    const mock = installMockEventSource();
    const controller = new AbortController();
    controller.abort();
    try {
      const result = await getMetaStats("demo", () => {}, () => {}, false, { signal: controller.signal });
      assert.equal(result, undefined);
    } finally {
      mock.restore();
    }
  });
});

describe("convertToCanvasData", () => {
  it("forwards the per-relationship style dimensions onto the canvas links", () => {
    const link = {
      id: 1,
      relationship: "KNOWS",
      color: "#FF0000",
      visible: true,
      source: { id: 1 },
      target: { id: 2 },
      width: 3,
      fontSize: 18,
      arrowSize: 24,
      data: {},
    };

    const [converted] = convertToCanvasData({
      nodes: [],
      links: [link],
    } as unknown as GraphData).links;

    assert.equal(converted.width, 3);
    assert.equal(converted.fontSize, 18);
    assert.equal(converted.arrowSize, 24);
  });

  it("leaves the dimensions undefined when the relationship has no custom style, so the canvas applies its defaults", () => {
    const link = {
      id: 1,
      relationship: "KNOWS",
      color: "#FF0000",
      visible: true,
      source: { id: 1 },
      target: { id: 2 },
      data: {},
    };

    const [converted] = convertToCanvasData({
      nodes: [],
      links: [link],
    } as unknown as GraphData).links;

    assert.equal(converted.width, undefined);
    assert.equal(converted.fontSize, undefined);
    assert.equal(converted.arrowSize, undefined);
  });

  it("stamps the requested shape on every node, and leaves it to the canvas default when none is asked for", () => {
    const nodes = [
      { id: 1, labels: ["Person"], color: "#FF0000", visible: true, size: 10, expand: false, data: {} },
      { id: 2, labels: ["City"], color: "#00FF00", visible: true, size: 10, expand: false, data: {} },
    ];
    const graphData = { nodes, links: [] } as unknown as GraphData;

    assert.deepEqual(
      convertToCanvasData(graphData, "square").nodes.map(({ shape }) => shape),
      ["square", "square"],
    );
    assert.deepEqual(
      convertToCanvasData(graphData).nodes.map(({ shape }) => shape),
      [undefined, undefined],
    );
  });
});

describe("graph display helpers", () => {
  it("converts primary, secondary, and achromatic colors to HSL", () => {
    const cases = [
      ["#000000", "hsl(0, 0%, 0%)"],
      ["#FFFFFF", "hsl(0, 0%, 100%)"],
      ["#808080", "hsl(0, 0%, 50%)"],
      ["#FF0000", "hsl(0, 100%, 50%)"],
      ["#00FF00", "hsl(120, 100%, 50%)"],
      ["#0000FF", "hsl(240, 100%, 50%)"],
      ["#FFFF00", "hsl(60, 100%, 50%)"],
      ["#00FFFF", "hsl(180, 100%, 50%)"],
      ["#FF00FF", "hsl(300, 100%, 50%)"],
      ["#800000", "hsl(0, 100%, 25%)"],
      ["#80FF80", "hsl(120, 100%, 75%)"],
    ] as const;

    for (const [hex, expected] of cases) assert.equal(rgbToHSL(hex), expected);
  });

  it("builds nested metadata paths and an empty object for no path", () => {
    assert.deepEqual(createNestedObject([]), {});
    assert.deepEqual(createNestedObject(["profile"]), { profile: {} });
    assert.deepEqual(createNestedObject(["profile", "queries", "recent"]), {
      profile: { queries: { recent: {} } },
    });
  });

  it("recognizes exactly two nodes and rejects links or other cardinalities", () => {
    const node = (id: number): GraphNode => ({
      id,
      labels: ["Person"],
      color: "#fff",
      visible: true,
      expand: false,
      collapsed: false,
      data: {},
    });
    const link: GraphLink = {
      id: 1,
      relationship: "KNOWS",
      color: "#000",
      source: 1,
      target: 2,
      visible: true,
      expand: false,
      collapsed: false,
      data: {},
    };

    assert.equal(isTwoNodes([node(1), node(2)]), true);
    assert.equal(isTwoNodes([node(1), link]), false);
    assert.equal(isTwoNodes([node(1)]), false);
    assert.equal(isTwoNodes([node(1), node(2), node(3)]), false);
  });

  it("resolves explicit and system themes to their full palettes", () => {
    assert.deepEqual(getTheme("dark"), {
      background: "#1A1A1A",
      foreground: "#FFFFFF",
      secondary: "#242424",
      currentTheme: "dark",
    });
    assert.deepEqual(getTheme("light"), {
      background: "#FFFFFF",
      foreground: "#1A1A1A",
      secondary: "#E6E6E6",
      currentTheme: "light",
    });
    assert.deepEqual(getTheme(undefined), {
      background: "#FFFFFF",
      foreground: "#1A1A1A",
      secondary: "#E6E6E6",
      currentTheme: undefined,
    });

    const originalWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
    const mediaQueries: string[] = [];
    const setSystemTheme = (matches: boolean) => {
      Object.defineProperty(globalThis, "window", {
        configurable: true,
        value: { matchMedia: (query: string) => { mediaQueries.push(query); return { matches }; } },
      });
    };

    try {
      setSystemTheme(true);
      assert.equal(getTheme("system").currentTheme, "dark");
      setSystemTheme(false);
      assert.equal(getTheme("system").currentTheme, "light");
      assert.deepEqual(mediaQueries, [
        "(prefers-color-scheme: dark)",
        "(prefers-color-scheme: dark)",
      ]);
    } finally {
      if (originalWindow) Object.defineProperty(globalThis, "window", originalWindow);
      else Reflect.deleteProperty(globalThis, "window");
    }
  });
});

describe("parsePanelSizePercent", () => {
  it("accepts a stored percentage", () => {
    assert.equal(parsePanelSizePercent("42"), 42);
    assert.equal(parsePanelSizePercent("33.5"), 33.5);
    assert.equal(parsePanelSizePercent("100"), 100);
  });

  it("rejects anything that is not a usable percentage, so the caller keeps its default", () => {
    // Nothing stored yet.
    assert.equal(parsePanelSizePercent(null), undefined);
    assert.equal(parsePanelSizePercent(undefined), undefined);
    assert.equal(parsePanelSizePercent(""), undefined);
    // Not JSON at all: this used to throw inside an animation frame, where the
    // failure was swallowed and the panel silently kept the wrong width.
    assert.equal(parsePanelSizePercent("abc"), undefined);
    // Valid JSON, but not a number: would have produced a CSS size of `"30"%`.
    assert.equal(parsePanelSizePercent('"30"'), undefined);
    assert.equal(parsePanelSizePercent("null"), undefined);
    assert.equal(parsePanelSizePercent("[30]"), undefined);
    // A number, but not one a panel can be sized to.
    assert.equal(parsePanelSizePercent("0"), undefined);
    assert.equal(parsePanelSizePercent("-10"), undefined);
    assert.equal(parsePanelSizePercent("1e999"), undefined);
    // Over a full width: would have produced a CSS size of `150%`.
    assert.equal(parsePanelSizePercent("150"), undefined);
  });
});

type SchemaRow = Record<string, unknown>;

/**
 * Answers every schema query the way the server would, and records what was
 * asked. Unlike `installMockEventSource` this serves each instance: schema
 * discovery has several requests in flight at once.
 */
function installSchemaEventSource(respond: (query: string) => SchemaRow[] | undefined): {
  queries: string[];
  restore: () => void;
} {
  const Original = globalThis.EventSource;
  const queries: string[] = [];

  class MockEventSource {
    listeners: Record<string, (event: MessageEvent) => void> = {};

    onerror: ((event?: unknown) => void) | null = null;

    constructor(url: string) {
      const query = new URL(url, "http://localhost").searchParams.get("query") ?? "";

      queries.push(query);

      // The caller attaches its listeners as soon as the constructor returns,
      // so the answer waits a microtask.
      queueMicrotask(() => {
        let rows: SchemaRow[] | undefined;

        // A responder that throws stands for a query the server refuses.
        try {
          rows = respond(query);
        } catch {
          this.onerror?.();
          return;
        }

        this.listeners.result?.({ data: JSON.stringify({ data: rows ?? [] }) } as MessageEvent);
      });
    }

    addEventListener(name: string, listener: (event: MessageEvent) => void) {
      this.listeners[name] = listener;
    }

    close() {}
  }

  globalThis.EventSource = MockEventSource as unknown as typeof EventSource;

  return { queries, restore: () => { globalThis.EventSource = Original; } };
}

const isEdgesQuery = (query: string) => query.startsWith("MATCH (a)-[e]->(b)");
const isLabelsQuery = (query: string) => query.startsWith("CALL db.labels()");
const isNodeKeysQuery = (query: string) => query.includes("UNWIND keys(n)");
const isEdgeKeysQuery = (query: string) => query.includes("UNWIND keys(e)");
const isIndexesQuery = (query: string) => query.startsWith("CALL db.indexes()");
const isConstraintsQuery = (query: string) => query.startsWith("CALL db.constraints()");

describe("getSchema", () => {
  it("returns the placements, the edgeless labels and the sampled property keys", async () => {
    const mock = installSchemaEventSource((query) => {
      if (isEdgesQuery(query)) {
        return [
          // Deliberately unsorted, and with one placement reported twice.
          { source: "Person", relationship: "LIVES_IN", target: "City" },
          { source: "Person", relationship: "KNOWS", target: "Person" },
          { source: "Person", relationship: "KNOWS", target: "Person" },
          // An unlabeled endpoint is folded into the "" label.
          { source: "", relationship: "KNOWS", target: "Person" },
        ];
      }

      // "Company" carries no edge, so only db.labels() knows about it.
      if (isLabelsQuery(query)) return [{ label: "Person" }, { label: "City" }, { label: "Company" }];

      if (isNodeKeysQuery(query)) {
        return [
          { owner: "Person", key: "name", keyType: "String" },
          { owner: "Person", key: "age", keyType: "Integer" },
          // FalkorDB enforces no schema: one key, two types across the sample.
          { owner: "Person", key: "age", keyType: "String" },
          { owner: "City", key: "name", keyType: "String" },
        ];
      }

      if (isEdgeKeysQuery(query)) return [{ owner: "KNOWS", key: "since", keyType: "Integer" }];

      return [];
    });

    try {
      const snapshot = await getSchema("demo", noopToast, noopIndicator);

      assert.deepEqual(snapshot?.edges, [
        { source: "", relationship: "KNOWS", target: "Person" },
        { source: "Person", relationship: "KNOWS", target: "Person" },
        { source: "Person", relationship: "LIVES_IN", target: "City" },
      ]);
      assert.deepEqual(snapshot?.labelKeys, {
        City: { name: "String" },
        Person: { age: "Integer | String", name: "String" },
      });
      assert.deepEqual(snapshot?.relationshipKeys, { KNOWS: { since: "Integer" } });
    } finally {
      mock.restore();
    }
  });

  it("samples keys for every label db.labels() reports plus the unlabeled group, and only for the relationship types that occur", async () => {
    const mock = installSchemaEventSource((query) => {
      if (isEdgesQuery(query)) return [{ source: "Person", relationship: "KNOWS", target: "Person" }];
      if (isLabelsQuery(query)) return [{ label: "Person" }, { label: "Company" }];
      return [];
    });

    try {
      await getSchema("demo", noopToast, noopIndicator);

      const nodeKeysQuery = mock.queries.find(isNodeKeysQuery) ?? "";
      const edgeKeysQuery = mock.queries.find(isEdgeKeysQuery) ?? "";

      assert.ok(nodeKeysQuery.includes("MATCH (n:`Person`)"));
      assert.ok(nodeKeysQuery.includes("MATCH (n:`Company`)"));
      // Nodes with no label are their own group and db.labels() misses them.
      assert.ok(nodeKeysQuery.includes("MATCH (n) WHERE size(labels(n)) = 0"));
      assert.ok(edgeKeysQuery.includes("MATCH ()-[e:`KNOWS`]->()"));
      // Every element scan stops at the sample size.
      assert.ok(nodeKeysQuery.includes("LIMIT 10"));
      assert.ok(edgeKeysQuery.includes("LIMIT 10"));
    } finally {
      mock.restore();
    }
  });

  it("never lets discovery write: every query is read-only", async () => {
    const urls: string[] = [];
    const Original = globalThis.EventSource;

    class RecordingEventSource {
      listeners: Record<string, (event: MessageEvent) => void> = {};

      onerror: ((event?: unknown) => void) | null = null;

      constructor(url: string) {
        urls.push(url);
        queueMicrotask(() => {
          this.listeners.result?.({ data: JSON.stringify({ data: [] }) } as MessageEvent);
        });
      }

      addEventListener(name: string, listener: (event: MessageEvent) => void) {
        this.listeners[name] = listener;
      }

      close() {}
    }

    globalThis.EventSource = RecordingEventSource as unknown as typeof EventSource;

    try {
      await getSchema("demo", noopToast, noopIndicator);

      assert.ok(urls.length > 0);
      urls.forEach((url) => assert.ok(url.includes("readOnly=true"), url));
    } finally {
      globalThis.EventSource = Original;
    }
  });

  it("escapes names so a backtick or a quote cannot break out of the query", async () => {
    const mock = installSchemaEventSource((query) => {
      if (isEdgesQuery(query)) return [{ source: "we`ird", relationship: "O'NEIL", target: "we`ird" }];
      if (isLabelsQuery(query)) return [{ label: "we`ird" }];
      return [];
    });

    try {
      await getSchema("demo", noopToast, noopIndicator);

      const nodeKeysQuery = mock.queries.find(isNodeKeysQuery) ?? "";
      const edgeKeysQuery = mock.queries.find(isEdgeKeysQuery) ?? "";

      // A backtick in a quoted name is doubled, and the literal is quoted too.
      assert.ok(nodeKeysQuery.includes("MATCH (n:`we``ird`)"));
      assert.ok(nodeKeysQuery.includes("'we`ird' AS owner"));
      assert.ok(edgeKeysQuery.includes("MATCH ()-[e:`O'NEIL`]->()"));
      assert.ok(edgeKeysQuery.includes("'O\\'NEIL' AS owner"));
    } finally {
      mock.restore();
    }
  });

  it("splits the key sampling into batches so one query never carries every label", async () => {
    const labels = Array.from({ length: 21 }, (_, i) => ({ label: `Label${i}` }));
    const mock = installSchemaEventSource((query) => {
      if (isEdgesQuery(query)) return [];
      if (isLabelsQuery(query)) return labels;
      return [];
    });

    try {
      await getSchema("demo", noopToast, noopIndicator);

      // 21 labels plus the unlabeled group is 22 owners, batched 20 at a time.
      const batches = mock.queries.filter(isNodeKeysQuery);
      assert.equal(batches.length, 2);
      assert.equal(batches[0].split("UNION").length, 20);
      assert.equal(batches[1].split("UNION").length, 2);
    } finally {
      mock.restore();
    }
  });

  it("asks nothing without a graph name, and gives up on a malformed placement response", async () => {
    const unusedMock = installSchemaEventSource(() => []);

    try {
      assert.equal(await getSchema("", noopToast, noopIndicator), undefined);
      assert.equal(unusedMock.queries.length, 0);
    } finally {
      unusedMock.restore();
    }

    const Original = globalThis.EventSource;

    class MalformedEventSource {
      listeners: Record<string, (event: MessageEvent) => void> = {};

      onerror: ((event?: unknown) => void) | null = null;

      constructor() {
        queueMicrotask(() => {
          this.listeners.result?.({ data: JSON.stringify({ data: "not rows" }) } as MessageEvent);
        });
      }

      addEventListener(name: string, listener: (event: MessageEvent) => void) {
        this.listeners[name] = listener;
      }

      close() {}
    }

    globalThis.EventSource = MalformedEventSource as unknown as typeof EventSource;

    try {
      assert.equal(await getSchema("demo", noopToast, noopIndicator), undefined);
    } finally {
      globalThis.EventSource = Original;
    }
  });

  it("skips rows that are not the shape the view needs instead of drawing garbage", async () => {
    const mock = installSchemaEventSource((query) => {
      if (isEdgesQuery(query)) {
        return [
          { source: "Person", relationship: "KNOWS", target: "Person" },
          // A row per way a response can be wrong.
          { source: "Person", relationship: 7, target: "Person" },
          { source: "Person", target: "Person" },
          ["Person", "KNOWS", "Person"] as unknown as SchemaRow,
        ];
      }

      if (isLabelsQuery(query)) return [{ label: "Person" }, { label: 42 }, {}];

      if (isNodeKeysQuery(query)) {
        return [
          { owner: "Person", key: "name", keyType: "String" },
          { owner: "Person", key: "age" },
          { owner: 1, key: "name", keyType: "String" },
        ];
      }

      return [];
    });

    try {
      const snapshot = await getSchema("demo", noopToast, noopIndicator);

      assert.deepEqual(snapshot?.edges, [{ source: "Person", relationship: "KNOWS", target: "Person" }]);
      assert.deepEqual(snapshot?.labelKeys, { Person: { name: "String" } });
    } finally {
      mock.restore();
    }
  });

  it("reports the indexes and constraints declared on a property, per side", async () => {
    const mock = installSchemaEventSource((query) => {
      if (isEdgesQuery(query)) return [{ source: "Person", relationship: "KNOWS", target: "Person" }];
      if (isLabelsQuery(query)) return [{ label: "Person" }];

      if (isIndexesQuery(query)) {
        return [
          // One property can be covered by more than one index.
          { label: "Person", types: { name: ["RANGE", "FULLTEXT"], bio: ["VECTOR"] }, entitytype: "NODE" },
          { label: "KNOWS", types: { since: ["RANGE"] }, entitytype: "RELATIONSHIP" },
        ];
      }

      if (isConstraintsQuery(query)) {
        return [
          { type: "UNIQUE", label: "Person", properties: ["name"], entitytype: "NODE", status: "OPERATIONAL" },
          // A property can be constrained without being the same one indexed.
          { type: "MANDATORY", label: "Person", properties: ["age"], entitytype: "NODE", status: "OPERATIONAL" },
          { type: "MANDATORY", label: "KNOWS", properties: ["since"], entitytype: "RELATIONSHIP", status: "OPERATIONAL" },
        ];
      }

      return [];
    });

    try {
      const snapshot = await getSchema("demo", noopToast, noopIndicator);

      assert.deepEqual(snapshot?.labelRules, {
        Person: {
          age: { indexes: [], unique: false, mandatory: true },
          bio: { indexes: ["vector"], unique: false, mandatory: false },
          name: { indexes: ["fulltext", "range"], unique: true, mandatory: false },
        },
      });
      assert.deepEqual(snapshot?.relationshipRules, {
        KNOWS: { since: { indexes: ["range"], unique: false, mandatory: true } },
      });
    } finally {
      mock.restore();
    }
  });

  it("reads a composite constraint for what it enforces: every property is mandatory, none is unique on its own", async () => {    const mock = installSchemaEventSource((query) => {
      if (isEdgesQuery(query)) return [{ source: "Person", relationship: "KNOWS", target: "Person" }];
      if (isLabelsQuery(query)) return [{ label: "Person" }];

      if (isConstraintsQuery(query)) {
        return [
          // Only the pair is unique, so neither property may claim it.
          {
            type: "UNIQUE",
            label: "Person",
            properties: ["firstName", "lastName"],
            entitytype: "NODE",
            status: "OPERATIONAL",
          },
          {
            type: "MANDATORY",
            label: "Person",
            properties: ["firstName", "lastName"],
            entitytype: "NODE",
            status: "OPERATIONAL",
          },
        ];
      }

      return [];
    });

    try {
      const snapshot = await getSchema("demo", noopToast, noopIndicator);

      assert.deepEqual(snapshot?.labelRules, {
        Person: {
          firstName: { indexes: [], unique: false, mandatory: true },
          lastName: { indexes: [], unique: false, mandatory: true },
        },
      });
    } finally {
      mock.restore();
    }
  });

  it("keeps the schema when the rule procedures are unavailable", async () => {
    const mock = installSchemaEventSource((query) => {
      if (isEdgesQuery(query)) return [{ source: "Person", relationship: "KNOWS", target: "Person" }];
      if (isLabelsQuery(query)) return [{ label: "Person" }];

      // A server that does not expose them, or a user not allowed to call them.
      if (isIndexesQuery(query) || isConstraintsQuery(query)) throw new Error("unavailable");

      return [];
    });

    try {
      const snapshot = await getSchema("demo", noopToast, noopIndicator);

      // Rules are detail on top of a schema, so losing them costs the detail
      // only: the view still has its labels and placements.
      assert.deepEqual(snapshot?.edges, [{ source: "Person", relationship: "KNOWS", target: "Person" }]);
      assert.deepEqual(snapshot?.labelRules, {});
      assert.deepEqual(snapshot?.relationshipRules, {});
    } finally {
      mock.restore();
    }
  });

  it("promises nothing the graph does not enforce: a constraint that is not operational, or a row it cannot read", async () => {
    const mock = installSchemaEventSource((query) => {
      if (isEdgesQuery(query)) return [{ source: "Person", relationship: "KNOWS", target: "Person" }];
      if (isLabelsQuery(query)) return [{ label: "Person" }];

      if (isIndexesQuery(query)) {
        return [
          // A row per way a response can be wrong.
          { label: "Person", types: { name: ["RANGE"] }, entitytype: "SOMETHING_ELSE" },
          { label: 42, types: { name: ["RANGE"] }, entitytype: "NODE" },
          { label: "Person", types: ["name"], entitytype: "NODE" },
          { label: "Person", types: { name: "RANGE", bio: [7] }, entitytype: "NODE" },
        ];
      }

      if (isConstraintsQuery(query)) {
        return [
          // Not enforced yet, or never will be.
          { type: "UNIQUE", label: "Person", properties: ["email"], entitytype: "NODE", status: "UNDER CONSTRUCTION" },
          { type: "MANDATORY", label: "Person", properties: ["email"], entitytype: "NODE", status: "FAILED" },
          { type: "SOMETHING_ELSE", label: "Person", properties: ["name"], entitytype: "NODE", status: "OPERATIONAL" },
          { type: "UNIQUE", label: "Person", properties: "name", entitytype: "NODE", status: "OPERATIONAL" },
          { type: "UNIQUE", label: "Person", properties: [7], entitytype: "NODE", status: "OPERATIONAL" },
        ];
      }

      return [];
    });

    try {
      const snapshot = await getSchema("demo", noopToast, noopIndicator);

      // The one readable index row says nothing about which types cover the key.
      assert.deepEqual(snapshot?.labelRules, {
        Person: {
          bio: { indexes: [], unique: false, mandatory: false },
          name: { indexes: [], unique: false, mandatory: false },
        },
      });
      assert.deepEqual(snapshot?.relationshipRules, {});
    } finally {
      mock.restore();
    }
  });
});

describe("getPropertyKeys", () => {
  it("reads over the always read-only GET stream so a deleted graph is never recreated", async () => {
    const mock = installMockEventSource();
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async () => { throw new Error("POST would run GRAPH.QUERY"); }) as typeof fetch;
    try {
      const promise = getPropertyKeys("my graph", noopToast, noopIndicator, { connectionId: "conn-1" });
      const instance = mock.getInstance();
      const url = new URL(instance.url, "http://localhost");
      assert.equal(url.pathname, "/api/graph/my%20graph");
      assert.equal(url.searchParams.get("query"), "CALL db.propertyKeys() YIELD propertyKey RETURN propertyKey AS info");
      assert.equal(url.searchParams.get("connectionId"), "conn-1");
      instance.listeners.result({ data: JSON.stringify({ data: [{ info: "name" }, { info: 7 }, null, { info: "age" }] }) } as MessageEvent);
      assert.deepEqual(await promise, ["name", "age"]);
    } finally {
      globalThis.fetch = originalFetch;
      mock.restore();
    }
  });

  it("returns no keys for a missing name or a malformed result", async () => {
    assert.deepEqual(await getPropertyKeys("", noopToast, noopIndicator), []);
    const mock = installMockEventSource();
    try {
      const promise = getPropertyKeys("g", noopToast, noopIndicator);
      mock.getInstance().listeners.result({ data: JSON.stringify({ data: "nope" }) } as MessageEvent);
      assert.deepEqual(await promise, []);
    } finally {
      mock.restore();
    }
  });
});
// Kept last: its final case completes a sign-out, which (as in the browser, where the
// page then navigates away) leaves utils.ts's in-flight sign-out guard set for the
// rest of this process, so any sign-out test after it would see no attempt.
describe("securedFetch session invalidation deferral", () => {
  const originalFetch = globalThis.fetch;
  const originalWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
  const originalBroadcastChannel = Object.getOwnPropertyDescriptor(globalThis, "BroadcastChannel");

  afterEach(() => {
    globalThis.fetch = originalFetch;
    if (originalWindow) Object.defineProperty(globalThis, "window", originalWindow);
    else Reflect.deleteProperty(globalThis, "window");
    if (originalBroadcastChannel) Object.defineProperty(globalThis, "BroadcastChannel", originalBroadcastChannel);
    else Reflect.deleteProperty(globalThis, "BroadcastChannel");
  });

  it("defers an invalid status poll during ACL persistence and uses the reauthentication redirect", async () => {
    const target = "/login?host=db.example.test&port=6380&username=alice&tls=true&signedOut=true";
    let signOutAttempts = 0;
    let callbackUrl: string | null = null;
    let storedTarget: string | null = null;
    let finishAclSave!: () => void;
    const delayedAclSave = new Promise<void>(resolve => {
      finishAclSave = resolve;
    });
    const passwordChange = delayedAclSave.then(() => {
      storedTarget = target;
    });
    Object.defineProperty(globalThis, "window", {
      configurable: true,
      value: {
        location: { href: "http://localhost/graph", origin: "http://localhost" },
        sessionStorage: { getItem: (key: string) => key === "passwordChangeLogoutTarget" ? storedTarget : null },
      },
    });
    globalThis.fetch = async (input, init) => {
      const url = String(input);
      if (url.endsWith("/api/status")) {
        return new Response('{"message":"Expired","code":"SESSION_INVALID"}', {
          status: 401,
          headers: { "X-Session-Invalid": "1" },
        });
      }
      if (url.endsWith("/csrf")) return Response.json({ csrfToken: "csrf" });
      signOutAttempts += 1;
      callbackUrl = new URLSearchParams(String(init?.body)).get("callbackUrl");
      throw new Error("sign-out unavailable");
    };

    const release = deferSessionInvalidationSignOut();
    try {
      const response = await securedFetch("/api/status", { method: "GET" }, noopToast, noopIndicator);
      assert.equal(response.status, 401);
      assert.equal(signOutAttempts, 0);

      finishAclSave();
      await passwordChange;
      release();
      for (let i = 0; i < 100 && signOutAttempts === 0; i += 1) {
        await new Promise(resolve => setImmediate(resolve));
      }
      assert.equal(signOutAttempts, 1);
      assert.equal(callbackUrl, target);
      await new Promise(resolve => setImmediate(resolve));
    } finally {
      finishAclSave();
      await passwordChange;
      release(true);
    }
  });

  it("uses the default login callback when session storage cannot be read", async (t) => {
    const origin = "http://localhost";
    let callbackUrl: string | null = null;
    let signOutAttempts = 0;
    t.mock.method(console, "error", () => {});
    Object.defineProperty(globalThis, "window", {
      configurable: true,
      value: {
        location: { origin, href: `${origin}/graph` },
        get sessionStorage() {
          throw new DOMException("Storage access is blocked", "SecurityError");
        },
      },
    });
    globalThis.fetch = async (input, init) => {
      const url = new URL(String(input), origin);
      if (url.pathname === "/api/status") {
        return new Response('{"message":"Expired","code":"SESSION_INVALID"}', {
          status: 401,
          headers: { "X-Session-Invalid": "1" },
        });
      }
      if (url.pathname.endsWith("/csrf")) return Response.json({ csrfToken: "csrf" });
      if (url.pathname.endsWith("/signout")) {
        signOutAttempts += 1;
        callbackUrl = new URLSearchParams(String(init?.body)).get("callbackUrl");
        throw new Error("sign-out unavailable");
      }
      throw new Error(`Unexpected request: ${url.pathname}`);
    };

    const response = await securedFetch("/api/status", { method: "GET" }, noopToast, noopIndicator);
    assert.equal(response.status, 401);
    for (let i = 0; i < 100 && signOutAttempts === 0; i += 1) {
      await new Promise(resolve => setImmediate(resolve));
    }
    assert.equal(signOutAttempts, 1);
    assert.equal(callbackUrl, "/login");
    await new Promise(resolve => setImmediate(resolve));
  });

  it("uses the in-memory password target for deferred sign-out when session storage is blocked", async (t) => {
    const target = "/login?host=db.example.test&port=6380&username=alice&tls=true&signedOut=true";
    const origin = "http://localhost";
    const callbackUrls: string[] = [];
    t.mock.method(console, "error", () => {});
    Object.defineProperty(globalThis, "BroadcastChannel", { configurable: true, value: undefined });
    Object.defineProperty(globalThis, "window", {
      configurable: true,
      value: {
        location: { origin, href: `${origin}/settings` },
        get sessionStorage() {
          throw new DOMException("Storage access is blocked", "SecurityError");
        },
      },
    });
    globalThis.fetch = async (input, init) => {
      const url = new URL(String(input), origin);
      if (url.pathname === "/api/status") {
        return new Response('{"message":"Expired","code":"SESSION_INVALID"}', {
          status: 401, headers: { "X-Session-Invalid": "1" },
        });
      }
      if (url.pathname.endsWith("/csrf")) return Response.json({ csrfToken: "csrf" });
      if (url.pathname.endsWith("/signout")) {
        callbackUrls.push(new URLSearchParams(String(init?.body)).get("callbackUrl") ?? "");
        return Response.json({ url: `${origin}/api/auth/error?error=Configuration` });
      }
      throw new Error(`Unexpected request: ${url.pathname}`);
    };

    const release = deferSessionInvalidationSignOut();
    try {
      await securedFetch("/api/status", { method: "GET" }, noopToast, noopIndicator);
      assert.deepEqual(callbackUrls, []);
      writePasswordChangeLogoutTarget(undefined, target);
      release();
      for (let i = 0; i < 100 && callbackUrls.length === 0; i += 1) {
        await new Promise(resolve => setImmediate(resolve));
      }
      await new Promise(resolve => setImmediate(resolve));
      assert.deepEqual(callbackUrls, [target]);
      assert.equal(consumePasswordChangeLogoutTarget(undefined, origin), target);
    } finally {
      release(true);
      consumePasswordChangeLogoutTarget(undefined, origin);
    }
  });

  it("keeps the manual logout target when deferred sign-out returns an auth error and allows retry", async (t) => {
    const target = "/login?host=db.example.test&port=6380&username=alice&tls=true&signedOut=true";
    const origin = "http://localhost";
    let currentHref = `${origin}/graph`;
    const navigations: string[] = [];
    let signOutRequests = 0;
    const callbackUrls: string[] = [];
    let storedTarget: string | null = target;
    t.mock.method(console, "error", () => {});
    Object.defineProperty(globalThis, "BroadcastChannel", { configurable: true, value: undefined });
    Object.defineProperty(globalThis, "window", {
      configurable: true,
      value: {
        location: {
          get href() { return currentHref; },
          set href(value: string) {
            currentHref = value;
            navigations.push(value);
          },
          origin,
          assign(value: string) {
            currentHref = new URL(value, origin).href;
            navigations.push(currentHref);
          },
        },
        sessionStorage: {
          getItem: (key: string) => key === PASSWORD_CHANGE_LOGOUT_TARGET_KEY ? storedTarget : null,
          removeItem: (key: string) => {
            if (key === PASSWORD_CHANGE_LOGOUT_TARGET_KEY) storedTarget = null;
          },
        },
      },
    });
    globalThis.fetch = async (input, init) => {
      const url = new URL(String(input), origin);
      if (url.pathname === "/api/status") {
        return new Response('{"message":"Expired","code":"SESSION_INVALID"}', {
          status: 401,
          headers: { "X-Session-Invalid": "1" },
        });
      }
      if (url.pathname.endsWith("/csrf")) return Response.json({ csrfToken: "csrf" });
      if (url.pathname.endsWith("/signout")) {
        signOutRequests += 1;
        callbackUrls.push(new URLSearchParams(String(init?.body)).get("callbackUrl") ?? "");
        const responseUrl = signOutRequests === 1
          ? `${origin}/api/auth/error?error=Configuration`
          : `${origin}${target}`;
        return Response.json({ url: responseUrl });
      }
      throw new Error(`Unexpected request: ${url.pathname}`);
    };

    const release = deferSessionInvalidationSignOut();
    try {
      const response = await securedFetch("/api/status", { method: "GET" }, noopToast, noopIndicator);
      assert.equal(response.status, 401);
      assert.equal(signOutRequests, 0);

      release();
      for (let i = 0; i < 100 && signOutRequests === 0; i += 1) {
        await new Promise(resolve => setImmediate(resolve));
      }
      await new Promise(resolve => setImmediate(resolve));
      assert.equal(signOutRequests, 1);
      assert.deepEqual(navigations, []);
      assert.equal(storedTarget, target);

      await securedFetch("/api/status", { method: "GET" }, noopToast, noopIndicator);
      for (let i = 0; i < 100 && signOutRequests < 2; i += 1) {
        await new Promise(resolve => setImmediate(resolve));
      }
      assert.equal(signOutRequests, 2);
      assert.deepEqual(callbackUrls, [target, target]);
      assert.deepEqual(navigations, [`${origin}${target}`]);
      assert.equal(storedTarget, null);
    } finally {
      release(true);
    }
  });

});

type MockEventSourceInstance = {
  url: string;
  listeners: Record<string, (event: MessageEvent) => void>;
  onerror: ((event?: unknown) => void) | null;
  closed: boolean;
};

/** Installs a mock EventSource and returns the constructed instance plus a restore fn. */
function installMockEventSource(): {
  getInstance: () => MockEventSourceInstance;
  restore: () => void;
} {
  const Original = globalThis.EventSource;
  let instance: MockEventSourceInstance | undefined;

  class MockEventSource {
    url: string;

    listeners: Record<string, (event: MessageEvent) => void> = {};

    onerror: ((event?: unknown) => void) | null = null;

    closed = false;

    constructor(url: string) {
      this.url = url;
      instance = this as unknown as MockEventSourceInstance;
    }

    addEventListener(name: string, listener: (event: MessageEvent) => void) {
      this.listeners[name] = listener;
    }

    close() {
      this.closed = true;
    }
  }

  globalThis.EventSource = MockEventSource as unknown as typeof EventSource;

  return {
    getInstance: () => {
      if (!instance) throw new Error("EventSource was not constructed");
      return instance;
    },
    restore: () => {
      globalThis.EventSource = Original;
    },
  };
}

describe("normalizeCaptionKeys", () => {
  it("keeps stored tuples and converts the old string format", () => {
    assert.deepEqual(normalizeCaptionKeys([["name", true], "title"]), [["name", true], ["title", false]]);
  });

  it("drops malformed entries", () => {
    assert.deepEqual(normalizeCaptionKeys([null, 3, [], [null, true], {}, ["name", "yes"]]), [["name", false]]);
  });

  it("falls back to the defaults when nothing usable is stored", () => {
    for (const raw of [null, {}, "name"]) {
      assert.deepEqual(normalizeCaptionKeys(raw), [["name", false], ["title", false]]);
    }
  });
});
