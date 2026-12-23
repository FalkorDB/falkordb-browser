import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  buildNodeExpansionQuery,
  getNodeExpansionCompleteness,
  getNodeExpansionWarning,
  limitNodeExpansionResult,
  parseNodeExpansionLimit,
  parseStoredNodeExpansionLimit,
  parseServerResultSetLimit,
} from "./graphExpansion.ts";

describe("node expansion limits", () => {
  it("requests one extra row to detect when the browser limit truncates expansion", () => {
    assert.equal(
      buildNodeExpansionQuery(2),
      "MATCH (n)-[e]-(m)\nWHERE ID(n) = $id\nRETURN * LIMIT 3"
    );
  });

  it("leaves expansion unlimited when the browser limit is zero", () => {
    assert.equal(
      buildNodeExpansionQuery(0),
      "MATCH (n)-[e]-(m)\nWHERE ID(n) = $id\nRETURN *"
    );
  });

  it("uses the default for an omitted limit and accepts zero or a positive integer", () => {
    assert.equal(parseNodeExpansionLimit(null), 300);
    assert.equal(parseNodeExpansionLimit("0"), 0);
    assert.equal(parseNodeExpansionLimit("2"), 2);
  });

  it("rejects malformed or unsafe request limits", () => {
    for (const limit of ["", "-1", "1.5", "9007199254740991"]) {
      assert.throws(() => parseNodeExpansionLimit(limit), RangeError);
    }
  });

  it("defaults missing or invalid stored limits and flags corrupt values", () => {
    assert.deepEqual(parseStoredNodeExpansionLimit(null), {
      expansionLimit: 300,
      invalid: false,
    });
    assert.deepEqual(parseStoredNodeExpansionLimit("0"), {
      expansionLimit: 0,
      invalid: false,
    });
    assert.deepEqual(parseStoredNodeExpansionLimit("42"), {
      expansionLimit: 42,
      invalid: false,
    });
    assert.deepEqual(parseStoredNodeExpansionLimit("corrupt"), {
      expansionLimit: 300,
      invalid: true,
    });
    assert.deepEqual(parseStoredNodeExpansionLimit("9007199254740991"), {
      expansionLimit: 300,
      invalid: true,
    });
  });

  it("reads a server result cap from flat and nested config replies", () => {
    assert.equal(parseServerResultSetLimit(["RESULTSET_SIZE", "10000"]), 10000);
    assert.equal(parseServerResultSetLimit([["RESULTSET_SIZE", 2]]), 2);
    assert.equal(parseServerResultSetLimit(["RESULTSET_SIZE", 0]), 0);
    assert.equal(parseServerResultSetLimit(["RESULTSET_SIZE", "-1"]), -1);
    assert.equal(parseServerResultSetLimit(["RESULTSET_SIZE", -1]), -1);
  });

  it("does not trust a keyless cap read from a cluster or unknown server mode", () => {
    const config = ["RESULTSET_SIZE", "2"];
    assert.equal(parseServerResultSetLimit(config, "redis_mode:cluster\r\n"), null);
    assert.equal(parseServerResultSetLimit(config, ""), null);
    assert.equal(parseServerResultSetLimit(config, "redis_mode:standalone\r\n"), 2);
    assert.equal(parseServerResultSetLimit(config, "server_mode:standalone\r\n"), 2);
  });

  it("treats unavailable or malformed server result caps as unknown", () => {
    for (const config of [null, [], ["OTHER", "2"], ["RESULTSET_SIZE", "-2"], ["RESULTSET_SIZE", "1.5"], ["RESULTSET_SIZE", "9007199254740992"]]) {
      assert.equal(parseServerResultSetLimit(config), null);
    }
  });

  it("rejects invalid limits instead of constructing unsafe Cypher", () => {
    for (const limit of [-1, 1.5, Number.MAX_SAFE_INTEGER]) {
      assert.throws(() => buildNodeExpansionQuery(limit), RangeError);
    }
  });

  it("reports a returned extra row as confirmed truncation", () => {
    assert.equal(getNodeExpansionCompleteness(3, 2, 10000), "truncated");
  });

  it("reports a lower server cap as possibly truncated without claiming a count", () => {
    assert.equal(getNodeExpansionCompleteness(1, 2, 1), "possibly-truncated");
    assert.equal(getNodeExpansionCompleteness(2, 2, 2), "possibly-truncated");
  });

  it("reports missing or zero server caps as unknown", () => {
    assert.equal(getNodeExpansionCompleteness(1, 2, null), "unknown");
    assert.equal(getNodeExpansionCompleteness(0, 2, 0), "unknown");
    assert.equal(getNodeExpansionCompleteness(1, 2, 10, null), "unknown");
  });

  it("treats an unlimited server result cap as complete", () => {
    assert.equal(getNodeExpansionCompleteness(0, 2, -1), "complete");
    assert.equal(getNodeExpansionCompleteness(2, 2, -1, -1), "complete");
  });

  it("warns only when incompleteness is evidenced", () => {
    assert.equal(getNodeExpansionWarning("complete", 2), undefined);
    assert.deepEqual(getNodeExpansionWarning("truncated", 2), {
      title: "Expansion limited",
      description: "Expansion was limited to 2 results. Additional matching results were not added to the canvas.",
    });
    assert.deepEqual(getNodeExpansionWarning("possibly-truncated", 2), {
      title: "Expansion may be incomplete",
      description: "The database returned its RESULTSET_SIZE cap; additional neighbors may be hidden.",
    });
    assert.equal(getNodeExpansionWarning("unknown", 2), undefined);
  });

  it("recognizes complete results below a known positive server cap", () => {
    assert.equal(getNodeExpansionCompleteness(2, 2, 10000), "complete");
    assert.equal(getNodeExpansionCompleteness(0, 2, 10000), "complete");
  });

  it("detects server-cap risk when browser expansion is unlimited", () => {
    assert.equal(getNodeExpansionCompleteness(3, 0, 3), "possibly-truncated");
    assert.equal(getNodeExpansionCompleteness(2, 0, 3), "complete");
  });

  it("does not claim completeness when the server cap changes during expansion", () => {
    assert.equal(getNodeExpansionCompleteness(2, 2, 10000, 1), "unknown");
    assert.equal(getNodeExpansionCompleteness(2, 2, -1, 1), "unknown");
    assert.equal(getNodeExpansionCompleteness(2, 2, 1, -1), "unknown");
  });

  it("rejects invalid row counts", () => {
    assert.throws(() => getNodeExpansionCompleteness(-1, 2, 10), RangeError);
    assert.throws(() => getNodeExpansionCompleteness(1.5, 2, 10), RangeError);
  });

  it("rejects invalid browser and server limits", () => {
    assert.throws(() => getNodeExpansionCompleteness(0, -1, 10), RangeError);
    assert.throws(() => getNodeExpansionCompleteness(0, 2, -2), RangeError);
    assert.throws(() => getNodeExpansionCompleteness(0, 2, Number.NaN), RangeError);
    assert.throws(() => getNodeExpansionCompleteness(0, 2, 10, Number.NaN), RangeError);
  });

  it("keeps at most the configured rows and reports a returned sentinel", () => {
    const data = [{ id: 1 }, { id: 2 }, { id: 3 }];
    const result = { data, metadata: { cached: false } };

    const limited = limitNodeExpansionResult(result, 2);

    assert.deepEqual(limited.result.data, [{ id: 1 }, { id: 2 }]);
    assert.equal(limited.result.metadata, result.metadata);
    assert.equal(limited.truncated, true);
  });

  it("does not claim truncation when exactly the configured number of rows return", () => {
    const result = { data: [{ id: 1 }, { id: 2 }] };

    const limited = limitNodeExpansionResult(result, 2);

    assert.equal(limited.result, result);
    assert.equal(limited.truncated, false);
  });

  it("does not limit or warn for the zero-means-infinity setting", () => {
    const result = { data: [{ id: 1 }, { id: 2 }, { id: 3 }] };

    const limited = limitNodeExpansionResult(result, 0);

    assert.equal(limited.result, result);
    assert.equal(limited.truncated, false);
  });

  it("rejects a malformed query reply with no data array", () => {
    assert.throws(
      () => limitNodeExpansionResult({}, 2),
      /Node expansion query returned invalid result data/
    );
  });
});
