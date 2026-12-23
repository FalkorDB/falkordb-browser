import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { inspect } from "node:util";
import { FalkorDB, type FalkorDBOptions } from "falkordb";
import {
  closePATFalkorDBClient,
  executePATQuery,
  getPATFalkorDBClient,
  getPATGraphName,
  initializePATGraph,
  parseFalkorDBUrl,
} from "./falkordb-client.ts";

type MockClientState = {
  pingCalls: number;
  pingErrors: Error[];
  closeError?: Error;
  closeCalls: number;
  selectedGraphs: string[];
  queries: { query: string; options?: unknown }[];
  queryErrors: Map<string, Error>;
  queryResult: unknown;
};

function createMockClient() {
  const state: MockClientState = {
    pingCalls: 0,
    pingErrors: [],
    closeCalls: 0,
    selectedGraphs: [],
    queries: [],
    queryErrors: new Map(),
    queryResult: { data: [] },
  };
  const client = {
    connection: Promise.resolve({
      ping: async () => {
        state.pingCalls += 1;
        const error = state.pingErrors.shift();
        if (error) throw error;
        return "PONG";
      },
    }),
    selectGraph: (name: string) => {
      state.selectedGraphs.push(name);
      return {
        query: async (query: string, options?: unknown) => {
          state.queries.push({ query, options });
          const error = state.queryErrors.get(query);
          if (error) throw error;
          return state.queryResult;
        },
      };
    },
    close: async () => {
      state.closeCalls += 1;
      if (state.closeError) throw state.closeError;
    },
  } as unknown as FalkorDB;
  return { client, state };
}

function mockConnection(t: TestContext, ...clients: ReturnType<typeof createMockClient>[]) {
  const queue = [...clients];
  const connectionOptions: (FalkorDBOptions | undefined)[] = [];
  t.mock.method(FalkorDB, "connect", async (options?: FalkorDBOptions) => {
    connectionOptions.push(options);
    const next = queue.shift();
    assert.ok(next, "unexpected FalkorDB connection");
    return next.client;
  });
  t.after(async () => {
    for (const { state } of clients) state.closeError = undefined;
    await closePATFalkorDBClient();
  });
  return connectionOptions;
}

function clearTokenDatabaseEnvironment(t: TestContext) {
  const keys = [
    "API_TOKEN_FALKORDB_URL",
    "PAT_FALKORDB_HOST",
    "PAT_FALKORDB_PORT",
    "PAT_FALKORDB_USERNAME",
    "PAT_FALKORDB_PASSWORD",
    "PAT_FALKORDB_GRAPH_NAME",
  ] as const;
  const previous = new Map(keys.map((key) => [key, process.env[key]]));
  for (const key of keys) delete process.env[key];
  t.after(() => {
    for (const key of keys) {
      const value = previous.get(key);
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
}

test("token database URL supports legacy aliases, TLS and IPv6", (t) => {
  const previous = process.env.API_TOKEN_FALKORDB_URL;
  t.after(() => {
    if (previous === undefined) delete process.env.API_TOKEN_FALKORDB_URL;
    else process.env.API_TOKEN_FALKORDB_URL = previous;
  });
  for (const [scheme, tls] of [
    ["falkordb", false], ["falkor", false], ["redis", false], ["falkors", true], ["rediss", true],
  ] as const) {
    process.env.API_TOKEN_FALKORDB_URL = `${scheme}://user:p%40ss@[::1]:6379/0`;
    assert.deepEqual(parseFalkorDBUrl(), {
      host: "::1", port: 6379, username: "user", password: "p@ss", tls,
    });
  }
});

test("token database URL rejects unsupported options without retaining credential-bearing errors", (t) => {
  const previous = process.env.API_TOKEN_FALKORDB_URL;
  t.after(() => {
    if (previous === undefined) delete process.env.API_TOKEN_FALKORDB_URL;
    else process.env.API_TOKEN_FALKORDB_URL = previous;
  });

  for (const value of [
    "not a url",
    "falkordb:///",
    "redis://user:private-secret@host:invalid", "http://user:private-secret@host",
    "redis://user:private-secret@host/1", "redis://user:private-secret@host/?tls=false",
    "redis://user:private-secret@host/#options", "redis://user:private-secret%ZZ@host",
  ]) {
    process.env.API_TOKEN_FALKORDB_URL = value;
    assert.throws(parseFalkorDBUrl, (error: Error) => {
      assert.match(error.message, /API_TOKEN_FALKORDB_URL/);
      assert.equal(inspect(error).includes("private-secret"), false);
      assert.equal(error.cause, undefined);
      return true;
    });
  }
});

test("token database URL rejects malformed encoded credentials with a sanitized error", (t) => {
  clearTokenDatabaseEnvironment(t);
  process.env.API_TOKEN_FALKORDB_URL = "falkordb://%E0%A4%A@host";

  assert.throws(
    parseFalkorDBUrl,
    /Invalid API_TOKEN_FALKORDB_URL credential encoding/,
  );
});

test("token database URL uses Redis default ports without changing legacy FalkorDB defaults", (t) => {
  const previous = process.env.API_TOKEN_FALKORDB_URL;
  t.after(() => {
    if (previous === undefined) delete process.env.API_TOKEN_FALKORDB_URL;
    else process.env.API_TOKEN_FALKORDB_URL = previous;
  });
  for (const scheme of ["redis", "rediss", "falkor", "falkordb", "falkors"]) {
    process.env.API_TOKEN_FALKORDB_URL = `${scheme}://localhost`;
    assert.equal(parseFalkorDBUrl().port, scheme.startsWith("redis") ? 6379 : 6380);
    process.env.API_TOKEN_FALKORDB_URL = `${scheme}://localhost:6381`;
    assert.equal(parseFalkorDBUrl().port, 6381);
  }
});

test("token database URL falls back to legacy environment variables and defaults", (t) => {
  clearTokenDatabaseEnvironment(t);

  process.env.PAT_FALKORDB_HOST = "pat-db";
  process.env.PAT_FALKORDB_PORT = "6381";
  process.env.PAT_FALKORDB_USERNAME = "pat-user";
  process.env.PAT_FALKORDB_PASSWORD = "pat-password";
  assert.deepEqual(parseFalkorDBUrl(), {
    host: "pat-db",
    port: 6381,
    username: "pat-user",
    password: "pat-password",
    tls: false,
  });

  for (const key of [
    "PAT_FALKORDB_HOST",
    "PAT_FALKORDB_PORT",
    "PAT_FALKORDB_USERNAME",
    "PAT_FALKORDB_PASSWORD",
  ]) {
    delete process.env[key];
  }
  assert.deepEqual(parseFalkorDBUrl(), {
    host: "localhost",
    port: 6380,
    username: "default",
    password: undefined,
    tls: false,
  });
});

test("PAT client connects with URL options and reuses a healthy connection", async (t) => {
  clearTokenDatabaseEnvironment(t);
  process.env.API_TOKEN_FALKORDB_URL = "rediss://pat-user:p%40ss@token-db:6389";
  const fake = createMockClient();
  const connectionOptions = mockConnection(t, fake);

  assert.equal(await getPATFalkorDBClient(), fake.client);
  assert.equal(await getPATFalkorDBClient(), fake.client);
  assert.equal(fake.state.pingCalls, 2);
  assert.deepEqual(connectionOptions, [{
    socket: { host: "token-db", port: 6389, tls: true },
    username: "pat-user",
    password: "p@ss",
  }]);
  assert.equal(fake.state.pingErrors.length, 0);
});

test("PAT client connects with legacy settings without enabling TLS", async (t) => {
  clearTokenDatabaseEnvironment(t);
  process.env.PAT_FALKORDB_HOST = "legacy-db";
  process.env.PAT_FALKORDB_PORT = "6379";
  process.env.PAT_FALKORDB_USERNAME = "legacy-user";
  const fake = createMockClient();
  const connectionOptions = mockConnection(t, fake);

  assert.equal(await getPATFalkorDBClient(), fake.client);
  assert.deepEqual(connectionOptions, [{
    socket: { host: "legacy-db", port: 6379 },
    username: "legacy-user",
    password: undefined,
  }]);
});

test("PAT client recreates a connection after its health check fails", async (t) => {
  clearTokenDatabaseEnvironment(t);
  t.mock.method(console, "warn", () => {});
  const dead = createMockClient();
  const replacement = createMockClient();
  const connectionOptions = mockConnection(t, dead, replacement);

  assert.equal(await getPATFalkorDBClient(), dead.client);
  dead.state.pingErrors.push(new Error("connection closed"));
  assert.equal(await getPATFalkorDBClient(), replacement.client);
  assert.equal(connectionOptions.length, 2);
});

test("PAT client reports a failed initial health check", async (t) => {
  clearTokenDatabaseEnvironment(t);
  t.mock.method(console, "error", () => {});
  const failed = createMockClient();
  failed.state.pingErrors.push(new Error("connection refused"));
  mockConnection(t, failed);

  await assert.rejects(getPATFalkorDBClient(), /Failed to connect to PAT FalkorDB instance/);
});

test("PAT graph name defaults and honors its environment override", (t) => {
  clearTokenDatabaseEnvironment(t);

  assert.equal(getPATGraphName(), "token_management");
  process.env.PAT_FALKORDB_GRAPH_NAME = "custom_tokens";
  assert.equal(getPATGraphName(), "custom_tokens");
});

test("executePATQuery selects the configured graph and forwards query parameters", async (t) => {
  clearTokenDatabaseEnvironment(t);
  process.env.PAT_FALKORDB_GRAPH_NAME = "custom_tokens";
  const fake = createMockClient();
  fake.state.queryResult = { data: [{ token_id: "token-1" }] };
  mockConnection(t, fake);

  const result = await executePATQuery("MATCH (t:Token) RETURN t", { tokenId: "token-1" });

  assert.deepEqual(result, { data: [{ token_id: "token-1" }] });
  assert.deepEqual(fake.state.selectedGraphs, ["custom_tokens"]);
  assert.deepEqual(fake.state.queries, [{
    query: "MATCH (t:Token) RETURN t",
    options: { params: { tokenId: "token-1" } },
  }]);
});

test("initializePATGraph tolerates existing indexes and warns on other index errors", async (t) => {
  clearTokenDatabaseEnvironment(t);
  let warnings = 0;
  t.mock.method(console, "warn", () => { warnings += 1; });
  const fake = createMockClient();
  fake.state.queryErrors.set(
    "CREATE INDEX FOR (t:Token) ON (t.token_hash)",
    new Error("index already exists"),
  );
  fake.state.queryErrors.set(
    "CREATE INDEX FOR (t:Token) ON (t.token_id)",
    new Error("permission denied"),
  );
  mockConnection(t, fake);

  assert.equal(await initializePATGraph(), true);
  assert.equal(fake.state.queries.length, 3);
  assert.equal(warnings, 1);
});

test("initializePATGraph returns false when the client cannot initialize", async (t) => {
  clearTokenDatabaseEnvironment(t);
  let errors = 0;
  t.mock.method(console, "error", () => { errors += 1; });
  const failed = createMockClient();
  failed.state.pingErrors.push(new Error("connection refused"));
  mockConnection(t, failed);

  assert.equal(await initializePATGraph(), false);
  assert.equal(errors, 2);
});

test("closing the PAT client is safe without a connection and clears a closed connection", async (t) => {
  clearTokenDatabaseEnvironment(t);
  const first = createMockClient();
  const second = createMockClient();
  const connectionOptions = mockConnection(t, first, second);

  await closePATFalkorDBClient();
  assert.equal(first.state.closeCalls, 0);

  await getPATFalkorDBClient();
  await closePATFalkorDBClient();
  assert.equal(first.state.closeCalls, 1);
  assert.equal(await getPATFalkorDBClient(), second.client);
  assert.equal(connectionOptions.length, 2);
});

test("closing the PAT client logs close failures and retains the connection", async (t) => {
  clearTokenDatabaseEnvironment(t);
  const consoleError = t.mock.method(console, "error", () => {});
  const fake = createMockClient();
  mockConnection(t, fake);
  await getPATFalkorDBClient();
  const closeError = new Error("close failed");
  fake.state.closeError = closeError;

  await closePATFalkorDBClient();
  assert.equal(fake.state.closeCalls, 1);
  assert.deepEqual(consoleError.mock.calls.map((call) => call.arguments), [["Error closing PAT FalkorDB connection:", closeError]]);
  assert.equal(await getPATFalkorDBClient(), fake.client);
  assert.equal(fake.state.closeCalls, 1);
});
