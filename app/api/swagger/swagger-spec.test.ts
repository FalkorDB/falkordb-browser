import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { z } from "zod";
import swaggerSpec from "./swagger-spec.ts";
import { DEFAULT_NODE_EXPANSION_LIMIT, parseNodeExpansionLimit } from "../../../lib/graphExpansion.ts";
import { createGraphElement, fixRequest, optimizeRequest } from "../validate-body.ts";

type JsonSchema = {
  [key: string]: unknown;
  type?: string;
  description?: string;
  enum?: unknown[];
  required?: string[];
  properties?: Record<string, JsonSchema>;
  oneOf?: JsonSchema[];
  headers?: Record<string, { schema?: Record<string, unknown>; description?: string }>;
};

// Compares documented request constraints and defaults with the zod schema the route validates.
function assertMatchesZod(documented: JsonSchema, schema: z.ZodType) {
  const expected = z.toJSONSchema(schema, { io: "input" }) as JsonSchema;
  assert.deepEqual(documented.required, expected.required);
  assert.deepEqual(Object.keys(documented.properties ?? {}), Object.keys(expected.properties ?? {}));
  for (const [name, property] of Object.entries(expected.properties ?? {})) {
    for (const keyword of ["type", "minLength", "maxLength", "enum", "default"]) {
      assert.deepEqual(documented.properties?.[name][keyword], property[keyword], `${name}.${keyword}`);
    }
  }
}

describe("AI assistance OpenAPI documentation", () => {
  it("documents Fix request constraints and defaults from fixRequest", () => {
    assertMatchesZod(swaggerSpec.paths["/api/chat/fix"].post.requestBody.content["application/json"].schema, fixRequest);
  });

  it("documents Optimize request constraints and defaults from optimizeRequest", () => {
    assertMatchesZod(swaggerSpec.paths["/api/chat/optimize"].post.requestBody.content["application/json"].schema, optimizeRequest);
  });

  it("documents Fix and Optimize responses, including server errors", () => {
    const fix = swaggerSpec.paths["/api/chat/fix"].post;
    assert.equal(fix.responses["200"].content["application/json"].schema.properties.correctedQuery.type, "string");
    assert.equal(fix.responses["413"].description, "Request body is too large");
    assert.equal(fix.responses["500"].description, "Internal server error");

    const optimize = swaggerSpec.paths["/api/chat/optimize"].post;
    assert.deepEqual(optimize.responses["200"].content["application/json"].schema.required, [
      "explanation",
      "suggestions",
      "executionPlan",
    ]);
    assert.equal(optimize.responses["413"].description, "Request body is too large");
    assert.equal(optimize.responses["500"].description, "Internal server error");
    // A local endpoint that redirects is refused (requestAiCompletion).
    for (const operation of [fix, optimize]) assert.match(operation.responses["502"].description, /redirect/);
  });
});

describe("Tutorial graph write OpenAPI documentation", () => {
  it("places the event stream description in the schema", () => {
    const stream = swaggerSpec.paths["/api/graph/{graph}"].post.responses["200"].content["text/event-stream"];
    assert.equal(stream.schema.description, "Query errors use an error event with {message,status}.");
    assert.equal(Object.hasOwn(stream, "description"), false);
  });

  it("documents batch upload and element creation requests", () => {
    const upload = swaggerSpec.paths["/api/graph/{graph}/upload"].post;
    const element = swaggerSpec.paths["/api/graph/{graph}/{element}"].post;
    assert.deepEqual(upload.requestBody.content["application/json"].schema.required, ["fileId"]);
    assert.match(upload.responses["404"].description, /STAGED_UPLOAD_MISSING.*check the graph/i);
    assert.deepEqual(element.requestBody.content["application/json"].schema.required, ["type", "label", "attributes"]);
  });

  it("documents that string attribute names and values cannot be empty", () => {
    const element = swaggerSpec.paths["/api/graph/{graph}/{element}"].post;
    const alternatives = element.requestBody.content["application/json"].schema.properties.attributes.items.items.oneOf;
    assert.equal((alternatives[0] as JsonSchema).minLength, 1);
    assert.deepEqual(alternatives.map(alternative => alternative.type), ["string", "number", "boolean"]);
  });

  it("documents that only the value of an attribute may be a number or a boolean", () => {
    const element = swaggerSpec.paths["/api/graph/{graph}/{element}"].post;
    const tuple = element.requestBody.content["application/json"].schema.properties.attributes.items;
    assert.match(tuple.description, /name must be a non-empty string; the value may be a non-empty string, a number or a boolean/);
    const accepts = (attribute: unknown[]) => createGraphElement.safeParse({ type: true, label: [], attributes: [attribute] }).success;
    for (const value of ["text", 42, false]) assert.equal(accepts(["name", value]), true);
    for (const name of ["", 42, false]) assert.equal(accepts([name, "text"]), false);
  });

});

describe("Node expansion OpenAPI documentation", () => {
  it("documents the bounds and default that parseNodeExpansionLimit applies", () => {
    const { schema } = swaggerSpec.paths["/api/graph/{graph}/{element}"].get.parameters
      .find(parameter => parameter.name === "expansionLimit")!;
    assert.ok(schema.minimum !== undefined && schema.maximum !== undefined);
    assert.equal(schema.default, DEFAULT_NODE_EXPANSION_LIMIT);
    for (const limit of [schema.minimum, schema.maximum]) assert.equal(parseNodeExpansionLimit(String(limit)), limit);
    assert.throws(() => parseNodeExpansionLimit(String(schema.maximum + 1)), RangeError);
  });
});

describe("Token creation OpenAPI documentation", () => {
  it("documents when a token does not expire", () => {
    assert.match(swaggerSpec.paths["/api/auth/tokens/credentials"].post.description,
      /non-expiring when `expiresAt` is absent or `null` and `ttlSeconds` is omitted/);
  });
});

describe("User password update OpenAPI documentation", () => {
  it("documents when a user must sign in again after changing their own password", () => {
    const requestBody = swaggerSpec.paths["/api/user/{user}"].patch.requestBody.content["application/json"].schema;
    assert.match(String(requestBody.properties.password.description), /literal.*undefined/);

    const successResponse = swaggerSpec.paths["/api/user/{user}"].patch.responses["200"];
    const response = successResponse.content["application/json"].schema as JsonSchema;
    assert.equal(successResponse.headers?.["Set-Cookie"]?.schema?.type, "string");
    assert.match(successResponse.headers?.["Set-Cookie"]?.description ?? "", /browser session with an active connection/);
    assert.match(successResponse.headers?.["Set-Cookie"]?.description ?? "", /PAT self-updates do not set/);
    assert.equal(response.headers, undefined);

    const variants = response.oneOf ?? [];
    assert.equal(variants.length, 2);
    const ordinary = variants.find(variant => variant.properties?.requiresReauthentication?.enum?.[0] === false);
    const reauthenticationVariant = variants.find(variant => variant.properties?.requiresReauthentication?.enum?.[0] === true);
    assert.ok(ordinary);
    assert.deepEqual(ordinary.properties?.requiresReauthentication, { type: "boolean", enum: [false] });
    assert.deepEqual(ordinary.required, ["message", "requiresReauthentication"]);
    assert.equal(ordinary.properties?.aclSaveStatus, undefined);
    assert.equal(ordinary.properties?.reauthenticationConnection, undefined);
    assert.equal(ordinary.additionalProperties, false);
    assert.ok(reauthenticationVariant);
    assert.deepEqual(reauthenticationVariant.properties?.requiresReauthentication, { type: "boolean", enum: [true] });
    assert.deepEqual(reauthenticationVariant.properties?.aclSaveStatus?.enum, ["saved", "failed", "unknown"]);
    const connection = reauthenticationVariant.properties?.reauthenticationConnection;
    assert.equal(connection?.type, "object");
    assert.match(String(connection?.description ?? ""), /For a browser session, TLS material is retained server-side/);
    assert.match(String(connection?.description ?? ""), /PAT self-update creates no handoff/);
    assert.deepEqual(connection?.required, ["host", "port", "username", "tls"]);
    assert.deepEqual(connection?.properties, {
      host: { type: "string" },
      port: { type: "integer" },
      username: { type: "string" },
      tls: { type: "boolean" },
    });
    assert.equal(reauthenticationVariant.additionalProperties, false);
    assert.deepEqual(reauthenticationVariant.required, [
      "message",
      "requiresReauthentication",
      "aclSaveStatus",
      "reauthenticationConnection",
    ]);
  });
});

describe("Graph query OpenAPI documentation", () => {
  it("documents the refusal of LOAD CSV for read-only sessions", () => {
    const graph = swaggerSpec.paths["/api/graph/{graph}"];
    assert.match(graph.post.responses["403"].description, /read-only session.*LOAD CSV/);
    assert.match(graph.get.responses["200"].description, /LOAD CSV.*status 403/);
  });
});

describe("Token graph OpenAPI documentation", () => {
  it("documents that the token graph is hidden and refused", () => {
    assert.match(swaggerSpec.info.description, /token_management.*404/s);
    assert.match(swaggerSpec.paths["/api/graph"].get.description, /token graph/);
    assert.match(swaggerSpec.paths["/api/graph/{graph}"].patch.responses["404"].description, /token graph/);
    assert.match(swaggerSpec.paths["/api/graph/{graph}/duplicate"].patch.responses["404"].description, /token graph/);
    assert.match(swaggerSpec.paths["/api/chat/optimize"].post.responses["404"].description, /token graph/);
  });
});

describe("Model list OpenAPI documentation", () => {
  it("documents that a redirect from a local endpoint is refused with 502", () => {
    assert.match(swaggerSpec.paths["/api/chat/models"].post.responses["502"].description, /redirect/);
  });
});

describe("Request size OpenAPI documentation", () => {
  it("names the limits and the 413 answer", () => {
    assert.match(swaggerSpec.info.description, /10 MB for a Cypher query.*1 MB for other requests.*413/s);
  });
});

describe("Unavailable database OpenAPI documentation", () => {
  it("documents that 503 keeps the session", () => {
    assert.match(swaggerSpec.info.description, /503.*session or token stays valid/s);
    assert.match(swaggerSpec.info.description, /Server-Sent Events.*`error` event/s);
  });
});
