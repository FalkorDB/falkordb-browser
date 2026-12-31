import { describe, it, beforeEach } from "node:test";
import assert from "node:assert/strict";
import {
  levenshtein,
  closestMatch,
  extractVariableCandidates,
  suggestForError,
  suggestionNameForError,
  setFunctionCandidates,
  maskCommentsAndStrings,
  extractFunctionArgIdents,
  findFuncArgTypo,
} from "./cypherSuggestions.ts";
import { udfFunctionNames, BUILTIN_FUNCTIONS } from "./cypherLang.ts";

describe("levenshtein", () => {
  it("returns the length of the other string when one is empty", () => {
    assert.equal(levenshtein("", "abc"), 3);
    assert.equal(levenshtein("abc", ""), 3);
  });
  it("is zero for equal strings", () => {
    assert.equal(levenshtein("count", "count"), 0);
  });
  it("counts substitutions, insertions and deletions", () => {
    assert.equal(levenshtein("lenght", "length"), 2);
    assert.equal(levenshtein("prsn", "person"), 2);
    assert.equal(levenshtein("kitten", "sitting"), 3);
  });
});

describe("closestMatch", () => {
  it("returns undefined for targets shorter than 3 chars", () => {
    assert.equal(closestMatch("ab", ["abc", "abd"]), undefined);
  });
  it("returns undefined when no candidate is close enough", () => {
    assert.equal(closestMatch("zzzzz", ["length", "collect"]), undefined);
  });
  it("returns undefined on an exact (case-insensitive) match", () => {
    assert.equal(closestMatch("Count", ["count"]), undefined);
  });
  it("matches within distance 1 for short names (maxLen <= 4)", () => {
    assert.equal(closestMatch("sgn", ["sign", "sin"]), "sign");
  });
  it("rejects distance 2 for short names (maxLen <= 4)", () => {
    assert.equal(closestMatch("min", ["max"]), undefined);
  });
  it("matches within distance 2 for longer names (maxLen > 4)", () => {
    assert.equal(closestMatch("lenght", ["length", "collect"]), "length");
  });
  it("prefers the smaller distance", () => {
    assert.equal(closestMatch("lenght", ["length", "lenghts"]), "lenghts");
  });
  it("breaks distance ties alphabetically", () => {
    assert.equal(closestMatch("abcd", ["abcf", "abce"]), "abce");
  });
});

describe("extractVariableCandidates", () => {
  it("captures node and relationship variables and aliases", () => {
    assert.deepEqual(
      extractVariableCandidates("MATCH (a)-[r]->(b) UNWIND [1] AS n RETURN n").sort(),
      ["a", "b", "n", "r"]
    );
  });
  it("excludes labels (after ':'), so a typo'd var matches the variable not the label", () => {
    assert.deepEqual(extractVariableCandidates("MATCH (person:Person) RETURN person"), ["person"]);
  });
  it("does not capture property keys (after '.') or function-namespace pieces", () => {
    const vars = extractVariableCandidates("RETURN vec.euclideanDistance(x), n.name");
    assert.ok(vars.includes("x"));
    assert.ok(!vars.includes("vec"));
    assert.ok(!vars.includes("euclideanDistance"));
    assert.ok(!vars.includes("name"));
  });
  it("ignores identifiers inside line comments", () => {
    assert.deepEqual(extractVariableCandidates("MATCH (a) // (fake)\nRETURN a"), ["a"]);
  });
  it("ignores identifiers inside block comments", () => {
    assert.deepEqual(extractVariableCandidates("/* (fake) */ MATCH (a) RETURN a"), ["a"]);
  });
  it("ignores identifiers inside single- and double-quoted strings (incl. escapes)", () => {
    assert.deepEqual(extractVariableCandidates("MATCH (a) WHERE a.x = 'it\\'s (fake)'"), ["a"]);
    assert.deepEqual(extractVariableCandidates('MATCH (a) WHERE a.x = "(fake)"'), ["a"]);
  });
  it("excludes keyword-like captures (e.g. (NOT x))", () => {
    assert.deepEqual(extractVariableCandidates("MATCH (a) WHERE (NOT a) RETURN a"), ["a"]);
  });
  it("keeps CYPHER available as a legal variable name", () => {
    assert.deepEqual(extractVariableCandidates("MATCH (CYPHER) RETURN CYPHER"), ["CYPHER"]);
    assert.equal(
      suggestForError("'CYPHE' not defined", { query: "MATCH (CYPHER) RETURN CYPHE" }),
      "Did you mean CYPHER?"
    );
  });
  it("conservatively captures the first identifier of a grouped expression", () => {
    assert.deepEqual(extractVariableCandidates("MATCH (p) WHERE (p.age > 1) RETURN p"), ["p"]);
  });
});

describe("suggestForError", () => {
  beforeEach(() => setFunctionCandidates([])); // reset registry to built-ins only

  it("suggests the closest function from an explicit candidate list", () => {
    assert.equal(
      suggestForError("Unknown function 'lenght'", { functions: ["length", "collect"] }),
      "Did you mean length()?"
    );
  });
  it("falls back to the registered function candidates when none are passed", () => {
    assert.equal(suggestForError("Unknown function 'lenght'"), "Did you mean length()?");
  });
  it("returns undefined for an unknown function with no close candidate", () => {
    assert.equal(suggestForError("Unknown function 'zzzzz'", { functions: ["length"] }), undefined);
  });
  it("suggests the closest variable from the query", () => {
    assert.equal(
      suggestForError("'prsn' not defined", { query: "MATCH (person) RETURN prsn" }),
      "Did you mean person?"
    );
  });
  it("suggests the variable, not a same-spelled label", () => {
    assert.equal(
      suggestForError("'Persn' not defined", { query: "MATCH (person:Person) RETURN Persn" }),
      "Did you mean person?"
    );
  });
  it("returns undefined for an undefined variable with no query context", () => {
    assert.equal(suggestForError("'prsn' not defined"), undefined);
  });
  it("returns undefined when no variable is close enough", () => {
    assert.equal(
      suggestForError("'xyz' not defined", { query: "MATCH (person) RETURN xyz" }),
      undefined
    );
  });
  it("returns undefined for unrecognized errors", () => {
    assert.equal(suggestForError("Division by zero"), undefined);
  });
});

describe("setFunctionCandidates (UDF names)", () => {
  it("registers UDF names alongside the built-ins", () => {
    setFunctionCandidates(["myLib.myFunc"]);
    assert.equal(
      suggestForError("Unknown function 'myLib.myFunch'"),
      "Did you mean myLib.myFunc()?"
    );
    // built-ins still present
    assert.equal(suggestForError("Unknown function 'lenght'"), "Did you mean length()?");
    setFunctionCandidates([]); // reset
  });
});

describe("udfFunctionNames", () => {
  it("derives namespaced UDF function names", () => {
    assert.deepEqual(
      udfFunctionNames([["lib", "myLib", "functions", ["f1", "f2"]]]),
      ["myLib.f1", "myLib.f2"]
    );
    assert.deepEqual(udfFunctionNames([]), []);
  });
  it("exports a non-empty built-in function list", () => {
    assert.ok(BUILTIN_FUNCTIONS.includes("length"));
  });
});

describe("maskCommentsAndStrings", () => {
  it("masks comments and strings with same-length spaces, keeping newlines", () => {
    const samples = ["a // b\nc", "a /* b\nx */ c", "a 'b c' d", 'a "b" d'];
    samples.forEach(s => {
      const masked = maskCommentsAndStrings(s);
      assert.equal(masked.length, s.length); // length preserved
      assert.equal((masked.match(/\n/g) ?? []).length, (s.match(/\n/g) ?? []).length); // newlines kept
    });
    // content outside comments/strings is preserved; inside is removed
    assert.ok(maskCommentsAndStrings("RETURN x // 'foo'").startsWith("RETURN x "));
    assert.ok(!maskCommentsAndStrings("RETURN 'foo' bar").includes("foo"));
    assert.ok(maskCommentsAndStrings("RETURN 'foo' bar").includes("bar"));
  });
  it("masks an unclosed comment or string to the end of the text", () => {
    assert.equal(maskCommentsAndStrings("RETURN a /* b\nc"), "RETURN a     \n ");
    assert.equal(maskCommentsAndStrings("RETURN 'a b"), "RETURN     ");
    assert.equal(maskCommentsAndStrings('RETURN "a b'), "RETURN     ");
  });
  it("masks an unclosed string that ends in a lone backslash", () => {
    assert.equal(maskCommentsAndStrings("RETURN 'a\\"), "RETURN    ");
    assert.equal(maskCommentsAndStrings('RETURN "a\\'), "RETURN    ");
    assert.equal(maskCommentsAndStrings("RETURN 'a\\' b' c"), "RETURN         c");
  });
  it("masks backtick identifiers whole, so comment or quote markers inside start nothing", () => {
    assert.equal(maskCommentsAndStrings("MATCH (`a/*b`) RETURN `it's`, c"), "MATCH (      ) RETURN       , c");
    assert.equal(maskCommentsAndStrings("RETURN 1 AS `a``/*b`, c // x"), "RETURN 1 AS         , c     ");
    assert.equal(maskCommentsAndStrings("RETURN `a\n/* b"), "RETURN   \n    ");
  });
  it("keeps backtick identifiers visible when asked", () => {
    const query = "MATCH (`a/*b`) RETURN `it's`, c // x";
    assert.equal(maskCommentsAndStrings(query, true), "MATCH (`a/*b`) RETURN `it's`, c     ");
  });
  it("stays linear on many unclosed comment openers or escaped quotes", () => {
    // Was quadratic: each unclosed /* or ' rescanned the rest of the text.
    const comments = `RETURN \`${"/* ".repeat(20000)}\` AS x, ${"/* ".repeat(20000)}`;
    assert.equal(maskCommentsAndStrings(comments, true).trimEnd(), `RETURN \`${"/* ".repeat(20000)}\` AS x,`);
    // One unclosed string of escaped quotes that ends in a lone backslash.
    const quotes = `RETURN '${"\\'".repeat(20000)}\\`;
    assert.equal(maskCommentsAndStrings(quotes).trim(), "RETURN");
  });
  it("finds no variables, functions or labels inside a backtick alias", () => {
    assert.deepEqual(extractVariableCandidates("MATCH (n) RETURN 1 AS `(m) [r] x AS y`"), ["n"]);
    assert.deepEqual(extractFunctionArgIdents("RETURN 1 AS `id(nod)`"), []);
  });
});

describe("suggestionNameForError", () => {
  beforeEach(() => setFunctionCandidates([]));
  it("returns the raw function/variable name and kind", () => {
    assert.deepEqual(suggestionNameForError("Unknown function 'lenght'"), { kind: "function", name: "length" });
    assert.deepEqual(
      suggestionNameForError("'prsn' not defined", { query: "MATCH (person) RETURN prsn" }),
      { kind: "variable", name: "person" }
    );
  });
  it("suggests a correction for a procedure-not-registered error", () => {
    setFunctionCandidates(["db.fullText"]);
    const s = suggestionNameForError("Procedure 'db.fullTxt' is not registered");
    assert.equal(s?.kind, "function");
    assert.equal(s?.name, "db.fullText");
    setFunctionCandidates([]);
  });
  it("returns undefined when there is no close match or the error is unrecognized", () => {
    assert.equal(suggestionNameForError("Unknown function 'zzzzz'", { functions: ["length"] }), undefined);
    assert.equal(suggestionNameForError("Division by zero"), undefined);
  });
});

describe("extractFunctionArgIdents", () => {
  it("captures the first argument identifier from function calls", () => {
    assert.deepEqual(extractFunctionArgIdents("MATCH (node) RETURN id(nod)"), ["nod"]);
  });
  it("excludes Cypher keywords used as arguments", () => {
    assert.deepEqual(extractFunctionArgIdents("RETURN count(DISTINCT n)"), []);
  });
  it("returns an empty array when there are no function calls with identifier args", () => {
    assert.deepEqual(extractFunctionArgIdents("RETURN 1 + 2"), []);
  });
});

describe("findFuncArgTypo", () => {
  it("returns the typo'd function argument when it is close to a bound variable", () => {
    assert.equal(findFuncArgTypo("MATCH (node) RETURN id(nod)"), "nod");
  });
  it("returns undefined when the function argument exactly matches a bound variable", () => {
    assert.equal(findFuncArgTypo("MATCH (node) RETURN id(node)"), undefined);
  });
  it("returns undefined when there are no bound variables", () => {
    assert.equal(findFuncArgTypo("RETURN id(nod)"), undefined);
  });
});
