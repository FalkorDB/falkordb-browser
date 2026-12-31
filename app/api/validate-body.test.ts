import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { z } from "zod";
import {
  addConnection,
  addGraphElementLabel,
  authCredentials,
  chatRequest,
  createToken,
  createUser,
  deleteGraphElementAttribute,
  deleteUdf,
  expireTutorialGraph,
  fixRequest,
  loadUdf,
  login,
  MAX_TOKEN_TTL_SECONDS,
  optimizeRequest,
  removeGraphElementLabel,
  renameGraph,
  revokeToken,
  updateGraphConfig,
  updateGraphElementAttribute,
  updateUser,
  validateBody,
} from "./validate-body.ts";
import { CALENDAR_DATE_ERROR } from "../../lib/graphValues.ts";
import {
  UDF_CHAT_MAX_FUNCTIONS_PER_LIBRARY,
  UDF_CHAT_MAX_LIBRARIES,
  UDF_CHAT_MAX_NAME_LENGTH,
} from "../../app/utils.ts";

const parse = (body: unknown) => updateGraphElementAttribute.safeParse(body);

describe("updateGraphElementAttribute", () => {
  it("takes each type in the shape its Cypher constructor is built from", () => {
    const accepted: unknown[] = [
      { type: true, valueType: "string", value: "hello" },
      { type: true, valueType: "integer", value: 42 },
      { type: true, valueType: "float", value: 3.14 },
      { type: true, valueType: "boolean", value: false },
      { type: true, valueType: "array", value: [1, "two", [true]] },
      { type: true, valueType: "vector", value: [0.1, 0.2] },
      { type: true, valueType: "point", value: { latitude: 32.07, longitude: 34.79 } },
      { type: true, valueType: "date", value: "2025-09-15" },
      { type: true, valueType: "time", value: "07:00:00" },
      { type: true, valueType: "datetime", value: "2025-06-29T13:45:00" },
      { type: true, valueType: "duration", value: "P3DT12H" },
    ];

    accepted.forEach((body) => assert.equal(parse(body).success, true, JSON.stringify(body)));
  });

  describe("optimizeRequest", () => {
    const validRequest = {
      query: "MATCH (n) RETURN n",
      graphName: "people",
      model: "gpt-4o-mini",
    };

    it("accepts a query and graph with the selected model", () => {
      const result = optimizeRequest.safeParse(validRequest);
      assert.equal(result.success, true);
      if (result.success) {
        assert.equal(result.data.modelSource, "api-key");
        assert.equal(result.data.localProvider, "ollama");
        assert.equal(result.data.key, "");
      }
    });

    it("rejects missing required fields and oversized queries", () => {
      for (const field of ["graphName", "query", "model"] as const) {
        const request: Partial<typeof validRequest> = { ...validRequest };
        delete request[field];
        assert.equal(optimizeRequest.safeParse(request).success, false, field);
      }
      assert.equal(optimizeRequest.safeParse({ ...validRequest, graphName: "" }).success, false);
      assert.equal(optimizeRequest.safeParse({ ...validRequest, query: " " }).success, false);
      assert.equal(optimizeRequest.safeParse({ ...validRequest, query: "x".repeat(8193) }).success, false);
    });
    it("preserves whitespace in graph identifiers", () => {
      const result = optimizeRequest.parse({ ...validRequest, graphName: " people " });
      assert.equal(result.graphName, " people ");
    });
    it("validates optional per-request guidance at the exact length boundary", () => {
      assert.equal(optimizeRequest.parse(validRequest).guidance, undefined);
      assert.equal(optimizeRequest.parse({ ...validRequest, guidance: "  Reduce scans  " }).guidance, "Reduce scans");
      assert.equal(optimizeRequest.parse({ ...validRequest, guidance: "   " }).guidance, "");
      assert.equal(optimizeRequest.safeParse({ ...validRequest, guidance: "x".repeat(2000) }).success, true);
      assert.equal(optimizeRequest.safeParse({ ...validRequest, guidance: "x".repeat(2001) }).success, false);
      assert.equal(optimizeRequest.safeParse({ ...validRequest, guidance: 42 }).success, false);
    });
  });

  it("turns a value the named type cannot be built from away", () => {
    const rejected: unknown[] = [
      // The pairs the route would hand to a constructor that cannot take them.
      { type: true, valueType: "date", value: true },
      { type: true, valueType: "vector", value: "[0.1, 0.2]" },
      { type: true, valueType: "vector", value: ["a"] },
      { type: true, valueType: "point", value: [32.07, 34.79] },
      { type: true, valueType: "integer", value: 3.14 },
      { type: true, valueType: "integer", value: "42" },
      { type: true, valueType: "boolean", value: "true" },
      { type: true, valueType: "duration", value: "3 days" },
      { type: true, valueType: "datetime", value: "2025-06-29" },
      { type: true, valueType: "array", value: { latitude: 1, longitude: 2 } },
      { type: true, valueType: "string", value: "" },
    ];

    rejected.forEach((body) => assert.equal(parse(body).success, false, JSON.stringify(body)));
  });

  it("names the offending field, so the caller learns what to send", () => {
    const result = parse({ type: true, valueType: "date", value: 5 });

    assert.equal(result.success, false);
    assert.deepEqual(result.error?.issues[0].path, ["value"]);
    assert.match(result.error?.issues[0].message ?? "", /date/);
  });

  it("turns away a day the month never had, the shape alone cannot catch it", () => {
    const impossible: unknown[] = [
      { type: true, valueType: "date", value: "2025-02-29" },
      { type: true, valueType: "date", value: "2025-04-31" },
      { type: true, valueType: "date", value: "1900-02-29" },
      { type: true, valueType: "datetime", value: "2025-02-30T12:00:00" },
    ];

    impossible.forEach((body) => {
      const result = parse(body);

      assert.equal(result.success, false, JSON.stringify(body));
      // The schema names the type it was checking, so the reason is a substring.
      assert.ok((result.error?.issues[0].message ?? "").includes(CALENDAR_DATE_ERROR), JSON.stringify(body));
    });

    // A leap day the year actually has still goes through.
    assert.equal(parse({ type: true, valueType: "date", value: "2024-02-29" }).success, true);
    assert.equal(parse({ type: true, valueType: "date", value: "2000-02-29" }).success, true);
  });

  it("without a type, takes only what a query parameter carries on its own", () => {
    // Coordinates become a point through `point()`, which only the matching
    // valueType asks for — untyped they would be stored as a map, which
    // FalkorDB refuses.
    assert.equal(parse({ type: true, value: { latitude: 1, longitude: 2 } }).success, false);
    assert.equal(parse({ type: true, value: "hello" }).success, true);
    assert.equal(parse({ type: true, value: 42 }).success, true);
    assert.equal(parse({ type: false, value: [1, [2]] }).success, true);
  });

  it("needs to know which element is edited", () => {
    assert.equal(parse({ value: "hello" }).success, false);
  });
});

const CERT = Buffer.from("-----BEGIN CERTIFICATE-----").toString("base64");
const KEY = Buffer.from("-----BEGIN PRIVATE KEY-----").toString("base64");

const messages = (result: { success: boolean; error?: { issues: { message: string }[] } }) =>
  result.success ? [] : result.error!.issues.map((i) => i.message);

function validationError(schema: z.ZodTypeAny, data: unknown): string {
  const result = validateBody(schema, data);
  if (result.success) {
    assert.fail("Expected the request body to be rejected");
  }
  return result.error;
}

describe("updateUser", () => {
  it("rejects the literal undefined password that credentials sign-in treats as absent", () => {
    assert.equal(updateUser.safeParse({ role: "Admin", password: "undefined" }).success, false);
  });
});

describe("required-field validation messages", () => {
  const cases: {
    name: string;
    schema: z.ZodTypeAny;
    field: string;
    validData: Record<string, unknown>;
    requiredMessage: string;
    invalidTypeMessage: string;
  }[] = [
    { name: "createUser username", schema: createUser, field: "username", validData: { username: "alice", password: "secret", role: "Admin" }, requiredMessage: "Username is required", invalidTypeMessage: "Invalid Username" },
    { name: "createUser password", schema: createUser, field: "password", validData: { username: "alice", password: "secret", role: "Admin" }, requiredMessage: "Password is required", invalidTypeMessage: "Invalid Password" },
    { name: "createUser role", schema: createUser, field: "role", validData: { username: "alice", password: "secret", role: "Admin" }, requiredMessage: "Role is required", invalidTypeMessage: "Invalid Role" },
    { name: "updateUser role", schema: updateUser, field: "role", validData: { role: "Admin" }, requiredMessage: "Role is required", invalidTypeMessage: "Invalid Role" },
    { name: "renameGraph sourceName", schema: renameGraph, field: "sourceName", validData: { sourceName: "people" }, requiredMessage: "Source name is required", invalidTypeMessage: "Invalid Source name" },
    { name: "addGraphElementLabel label", schema: addGraphElementLabel, field: "label", validData: { label: "Person" }, requiredMessage: "Label is required", invalidTypeMessage: "Invalid Label" },
    { name: "removeGraphElementLabel label", schema: removeGraphElementLabel, field: "label", validData: { label: "Person" }, requiredMessage: "Label is required", invalidTypeMessage: "Invalid Label" },
    { name: "deleteGraphElementAttribute type", schema: deleteGraphElementAttribute, field: "type", validData: { type: true }, requiredMessage: "Type is required", invalidTypeMessage: "Invalid Type" },
    { name: "loadUdf code", schema: loadUdf, field: "code", validData: { code: "RETURN 1" }, requiredMessage: "Code is required", invalidTypeMessage: "Invalid Code" },
    { name: "deleteUdf name", schema: deleteUdf, field: "name", validData: { name: "myFunction" }, requiredMessage: "Name is required", invalidTypeMessage: "Invalid Name" },
    { name: "updateGraphConfig value", schema: updateGraphConfig, field: "value", validData: { value: "100" }, requiredMessage: "Value is required", invalidTypeMessage: "Invalid Value" },
    { name: "chatRequest messages", schema: chatRequest, field: "messages", validData: { messages: [{ role: "user", content: "hello" }], graphName: "people", model: "model" }, requiredMessage: "Messages are required", invalidTypeMessage: "Invalid Messages" },
    { name: "chatRequest graphName", schema: chatRequest, field: "graphName", validData: { messages: [{ role: "user", content: "hello" }], graphName: "people", model: "model" }, requiredMessage: "Graph name is required", invalidTypeMessage: "Invalid Graph name" },
    { name: "fixRequest query", schema: fixRequest, field: "query", validData: { query: "MATCH (n) RETURN n", errorMessage: "syntax error", model: "model" }, requiredMessage: "Query is required", invalidTypeMessage: "Invalid Query" },
    { name: "fixRequest errorMessage", schema: fixRequest, field: "errorMessage", validData: { query: "MATCH (n) RETURN n", errorMessage: "syntax error", model: "model" }, requiredMessage: "Error message is required", invalidTypeMessage: "Invalid Error message" },
    { name: "fixRequest model", schema: fixRequest, field: "model", validData: { query: "MATCH (n) RETURN n", errorMessage: "syntax error", model: "model" }, requiredMessage: "Model is required", invalidTypeMessage: "Invalid Model" },
    { name: "revokeToken token", schema: revokeToken, field: "token", validData: { token: "secret" }, requiredMessage: "Token is required", invalidTypeMessage: "Invalid Token" },
  ];

  for (const { name, schema, field, validData, requiredMessage, invalidTypeMessage } of cases) {
    it(`distinguishes missing from invalid ${name}`, () => {
      const missing = { ...validData };
      delete missing[field];
      assert.equal(validationError(schema, missing), `${field}: ${requiredMessage}`);
      assert.equal(
        validationError(schema, { ...validData, [field]: 42 }),
        `${field}: ${invalidTypeMessage}`,
      );
    });
  }
});

describe("chatRequest UDF catalog", () => {
  const request = {
    messages: [{ role: "user", content: "hello" }],
    graphName: "people",
    model: "model",
  };

  it("trims valid UDF names and rejects invalid or oversized names", () => {
    const result = chatRequest.safeParse({
      ...request,
      udfs: [{ name: " library ", functions: [{ name: " function " }] }],
    });

    assert.equal(result.success, true);
    if (result.success) {
      assert.deepEqual(result.data.udfs, [{ name: "library", functions: [{ name: "function" }] }]);
    }

    for (const udfs of [
      [{ name: "not-a-name", functions: [] }],
      [{ name: "library", functions: [{ name: "not a function" }] }],
      [{ name: "x".repeat(UDF_CHAT_MAX_NAME_LENGTH + 1), functions: [] }],
    ]) {
      assert.equal(chatRequest.safeParse({ ...request, udfs }).success, false);
    }
  });

  it("rejects UDF catalogs and per-library function lists above their limits", () => {
    const tooManyLibraries = Array.from({ length: UDF_CHAT_MAX_LIBRARIES + 1 }, (_, index) => ({
      name: `library${index}`,
      functions: [],
    }));
    const tooManyFunctions = [{
      name: "library",
      functions: Array.from({ length: UDF_CHAT_MAX_FUNCTIONS_PER_LIBRARY + 1 }, (_, index) => ({
        name: `function${index}`,
      })),
    }];

    assert.equal(chatRequest.safeParse({ ...request, udfs: tooManyLibraries }).success, false);
    assert.equal(chatRequest.safeParse({ ...request, udfs: tooManyFunctions }).success, false);
  });
});

it("returns a generic error when a schema throws outside of validation", () => {
  const schema = z.string().transform(() => {
    throw new Error("internal details");
  });

  assert.deepEqual(validateBody(schema, "valid input"), {
    success: false,
    error: "Validation failed",
  });
});

describe("mTLS credentials", () => {
  // A half-filled pair has to be named by the schema rather than surfacing later
  // as a failed TLS handshake with an opaque error.
  it("takes a client certificate only together with its key, under TLS", () => {
    assert.equal(login.safeParse({ tls: "true", cert: CERT, key: KEY }).success, true);
    assert.equal(login.safeParse({ tls: "true" }).success, true);

    assert.match(
      messages(login.safeParse({ tls: "true", cert: CERT })).join(),
      /together/
    );
    assert.match(
      messages(login.safeParse({ tls: "true", key: KEY })).join(),
      /together/
    );
    assert.match(
      messages(login.safeParse({ tls: "false", cert: CERT, key: KEY })).join(),
      /TLS/
    );
  });

  // The values are interpolated into Cypher by FalkorDBTokenStorage, so
  // anything outside the base64 alphabet must not get that far.
  it("takes certificate material only as base64", () => {
    assert.equal(login.safeParse({ tls: "true", cert: "not base64!", key: KEY }).success, false);
    assert.equal(login.safeParse({ tls: "true", cert: CERT, key: "a'b\\" }).success, false);
  });

  it("applies the same rules to a connection added mid-session", () => {
    assert.equal(addConnection.safeParse({ tls: true, cert: CERT, key: KEY }).success, true);
    assert.equal(addConnection.safeParse({ tls: true, cert: CERT }).success, false);
    assert.equal(addConnection.safeParse({ tls: false, cert: CERT, key: KEY }).success, false);
    assert.equal(addConnection.safeParse({ tls: true, cert: "%%%", key: KEY }).success, false);
  });

  // signIn() posts straight to the Auth.js callback, so this schema is the only
  // check standing between the login form and both the TLS socket and the Token
  // DB, which interpolates the stored certificate into Cypher.
  it("applies the same rules to the credentials provider", () => {
    assert.equal(authCredentials.safeParse({ tls: "true", cert: CERT, key: KEY }).success, true);
    assert.equal(authCredentials.safeParse({ tls: "true", cert: CERT }).success, false);
    assert.equal(authCredentials.safeParse({ tls: "false", cert: CERT, key: KEY }).success, false);
    assert.equal(authCredentials.safeParse({ tls: "true", cert: "a'b\\", key: KEY }).success, false);
  });

  // A URL login derives its socket options from the URL alone, so certificates
  // handed alongside one would otherwise be dropped without a word.
  it("refuses certificate material alongside a connection URL", () => {
    assert.match(
      messages(
        authCredentials.safeParse({ tls: "true", cert: CERT, key: KEY, url: "falkor://localhost:6379" })
      ).join(),
      /connection URL/
    );
  });

  // next-auth serialises an absent credential, so every plain login arrives with
  // the literal string "undefined" in these fields.
  it("reads a stringified absent credential as absent", () => {
    const result = authCredentials.safeParse({ tls: "false", cert: "undefined", key: "undefined", url: "" });
    assert.equal(result.success, true);
    assert.equal(result.data?.cert, undefined);
    assert.equal(result.data?.key, undefined);
    assert.equal(result.data?.url, undefined);
  });
});

describe("expireTutorialGraph (#2387)", () => {
  it("accepts a whole-second ttl in range", () => {
    assert.deepEqual(expireTutorialGraph.parse({ ttl: 1800 }), { ttl: 1800 });
  });

  it("rejects a missing, non-numeric or out-of-range ttl", () => {
    for (const body of [{}, { ttl: "1800" }, { ttl: 59 }, { ttl: 86_401 }, { ttl: 90.5 }]) {
      assert.equal(expireTutorialGraph.safeParse(body).success, false);
    }
  });
});

describe("createToken", () => {
  it("rejects an unparsable expiration date", () => {
    const result = createToken.safeParse({ name: "x", expiresAt: "not-a-date" });
    assert.equal(result.success, false);
    if (!result.success) {
      assert.match(result.error.issues[0].message, /invalid expiration date/i);
    }
  });

  it("rejects an expiration date more than 1 year in the future", () => {
    const result = createToken.safeParse({ name: "x", expiresAt: "9999-01-01T00:00:00Z" });
    assert.equal(result.success, false);
    if (!result.success) {
      assert.match(result.error.issues[0].message, /1 year/i);
    }
  });

  it("accepts a valid future expiration date within 1 year and a null expiration", (t) => {
    t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-01-01T00:00:00Z") });
    assert.equal(createToken.safeParse({ name: "x", expiresAt: "2026-01-02T00:00:00Z" }).success, true);
    assert.equal(createToken.safeParse({ name: "x", expiresAt: null }).success, true);
    assert.equal(createToken.safeParse({ name: "x", ttlSeconds: 60 }).success, true);
  });
});

describe("token expiration date validation", () => {
  it("rejects an invalid expiration date on both token creation routes", () => {
    for (const result of [
      createToken.safeParse({ name: "x", expiresAt: "not-a-date" }),
      login.safeParse({ expiresAt: "not-a-date" }),
    ]) {
      assert.equal(result.success, false);
      if (!result.success) {
        assert.deepEqual(
          result.error.issues.map(({ message }) => message),
          ["Invalid expiration date"],
        );
      }
    }
  });

  it("rejects impossible calendar dates while accepting valid leap and non-leap dates", (t) => {
    t.mock.timers.enable({
      apis: ["Date"],
      now: Date.parse("2028-01-01T00:00:00.000Z"),
    });

    const schemas = [
      { schema: createToken, body: { name: "x" } },
      { schema: login, body: {} },
    ];

    for (const { schema, body } of schemas) {
      for (const expiresAt of [
        "2000-02-29T12:00:00Z",
        "2027-02-28T12:00:00Z",
        "2028-02-29T12:00:00Z",
      ]) {
        assert.equal(schema.safeParse({ ...body, expiresAt }).success, true);
      }
      for (const expiresAt of [
        "2027-02-29T12:00:00Z",
        "2028-02-30T12:00:00Z",
        "2100-02-29T12:00:00Z",
      ]) {
        const result = schema.safeParse({ ...body, expiresAt });
        assert.equal(result.success, false);
        if (!result.success) {
          assert.deepEqual(
            result.error.issues.map(({ message }) => message),
            ["Invalid expiration date"],
          );
        }
      }
    }
  });

  it("accepts the maximum lifetime and rejects one millisecond beyond it on both routes", (t) => {
    t.mock.timers.enable({
      apis: ["Date"],
      now: Date.parse("2025-01-01T00:00:00.000Z"),
    });

    const maximumExpiration = new Date(Date.now() + MAX_TOKEN_TTL_SECONDS * 1000).toISOString();
    const overMaximumExpiration = new Date(Date.parse(maximumExpiration) + 1).toISOString();
    const schemas = [
      { schema: createToken, body: { name: "x" } },
      { schema: login, body: {} },
    ];

    for (const { schema, body } of schemas) {
      assert.equal(schema.safeParse({ ...body, expiresAt: maximumExpiration }).success, true);
      const result = schema.safeParse({ ...body, expiresAt: overMaximumExpiration });
      assert.equal(result.success, false);
      if (!result.success) {
        assert.match(result.error.issues[0].message, /1 year/i);
      }
    }
  });
});
