import assert from "node:assert/strict";
import { it } from "node:test";
import { createFalkorCypherEngine } from "./engine.ts";
import type { FalkorSchema } from "./falkordbSpec.ts";

it("reads the live schema lazily for each completion request", () => {
  let schema: FalkorSchema = { labels: ["Person"] };
  let reads = 0;
  const engine = createFalkorCypherEngine(() => {
    reads += 1;
    return schema;
  });

  assert.equal(reads, 0);

  const first = engine.getCompletions("MATCH (n:Per", 1, 11);
  assert.equal(reads, 1);
  assert.ok(first.some(({ label, kind }) => label === "Person" && kind === "label"));

  schema = { labels: ["Movie"] };
  const second = engine.getCompletions("MATCH (n:Per", 1, 11);
  assert.equal(reads, 2);
  assert.ok(second.some(({ label, kind }) => label === "Movie" && kind === "label"));
  assert.ok(!second.some(({ label, kind }) => label === "Person" && kind === "label"));
});

it("exposes parser diagnostics through the engine API", () => {
  const engine = createFalkorCypherEngine();

  assert.deepEqual(engine.lint("MATCH (n) RETURN n"), []);
  assert.ok(engine.lint("MATCH (n RETURN n").length > 0);
});

it("supports completion requests without an injected schema", () => {
  const engine = createFalkorCypherEngine();

  assert.deepEqual(
    engine.getCompletions("MATCH (n:Per", 1, 11).filter(({ kind }) => kind === "label"),
    []
  );
});
