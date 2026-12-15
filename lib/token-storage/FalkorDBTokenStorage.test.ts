import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { FalkorDB } from "falkordb";
import FalkorDBTokenStorage from "./FalkorDBTokenStorage.ts";
import { closePATFalkorDBClient } from "./falkordb-client.ts";
import type { TokenData } from "./ITokenStorage.ts";

type QueryResponse = { data?: Record<string, unknown>[] } | null;
type QueryCall = { query: string; params: Record<string, unknown> };

// A fixed clock, so timestamps can be checked as exact Unix seconds.
const NOW_MS = 1_700_000_123_999;
const NOW_SECONDS = 1_700_000_123;

function configureStorage(t: TestContext, responses: QueryResponse[] = []) {
  t.mock.timers.enable({ apis: ["Date"], now: NOW_MS });
  const calls: QueryCall[] = [];
  const queuedResponses = [...responses];
  const client = {
    connection: Promise.resolve({ ping: async () => "PONG" }),
    selectGraph: () => ({
      query: async (query: string, options: { params: Record<string, unknown> }) => {
        calls.push({ query, params: options.params });
        return queuedResponses.length > 0 ? queuedResponses.shift()! : { data: [] };
      },
    }),
    close: async () => {},
  } as unknown as FalkorDB;
  t.mock.method(FalkorDB, "connect", async () => client);
  t.after(closePATFalkorDBClient);
  return { calls, storage: new FalkorDBTokenStorage() };
}

function tokenRow(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    token_hash: "hash",
    token_id: "token-1",
    user_id: "user-1",
    username: "fixture",
    name: "test token",
    role: "admin",
    host: "db.example",
    port: 6379,
    created_at: 1,
    expires_at: -1,
    last_used: -1,
    is_active: true,
    encrypted_password: "encrypted",
    ...overrides,
  };
}

const tokenData: TokenData = {
  token_hash: "hash",
  token_id: "token-1",
  user_id: "user-1",
  username: "fixture",
  name: "test token",
  role: "admin",
  host: "db.example",
  port: 6379,
  created_at: 1,
  expires_at: -1,
  last_used: -1,
  is_active: true,
  encrypted_password: "encrypted",
};

test("FalkorDB token listings bind both roles to case-insensitive host and exact port", async (t) => {
  const { calls, storage } = configureStorage(t);
  for (const isAdmin of [true, false]) {
    for (const host of ["localhost", "LOCALHOST"]) {
      await storage.fetchTokens({ isAdmin, username: "fixture", host, port: 6379 });
      const { query, params } = calls.at(-1)!;
      assert.match(query, /toLower\(t\.host\) = toLower\(\$host\) AND t\.port = \$port/);
      assert.equal(query.includes("t.username = $username"), !isAdmin);
      assert.deepEqual(params, { username: "fixture", host, port: 6379 });
    }
  }
});

test("createToken persists optional transport fields with backward-compatible defaults", async (t) => {
  const { calls, storage } = configureStorage(t);

  await storage.createToken(tokenData);
  await storage.createToken({
    ...tokenData,
    kind: "session",
    tls: true,
    ca: "ca-data",
    cert: "cert-data",
    encrypted_key: "key-data",
  });

  assert.match(calls[0].query, /MERGE \(u:User/);
  assert.match(calls[0].query, /CREATE \(t:Token/);
  assert.deepEqual(calls[0].params, {
    ...tokenData,
    kind: "pat",
    tls: false,
    ca: "",
    cert: "",
    encrypted_key: "",
  });
  assert.deepEqual(calls[1].params, {
    ...tokenData,
    kind: "session",
    tls: true,
    ca: "ca-data",
    cert: "cert-data",
    encrypted_key: "key-data",
  });
});

test("fetchTokens maps legacy transport fields and returns an empty list without rows", async (t) => {
  const { calls, storage } = configureStorage(t, [
    { data: [tokenRow(), tokenRow({ kind: "pat", tls: true, ca: "ca-data", cert: "cert-data", encrypted_key: "key-data" })] },
    {},
  ]);

  const [legacy, tlsToken] = await storage.fetchTokens({ isAdmin: false });
  assert.deepEqual(legacy, {
    ...tokenData,
    kind: "pat",
    tls: false,
    ca: undefined,
    cert: undefined,
    encrypted_key: undefined,
  });
  assert.deepEqual(tlsToken, {
    ...tokenData,
    kind: "pat",
    tls: true,
    ca: "ca-data",
    cert: "cert-data",
    encrypted_key: "key-data",
  });
  assert.deepEqual(await storage.fetchTokens({ isAdmin: true }), []);
  assert.deepEqual(calls[0].params, { username: "", host: "localhost", port: 6379 });
});

test("fetchTokenById returns null for missing rows and applies legacy defaults", async (t) => {
  const { calls, storage } = configureStorage(t, [
    { data: [] },
    {},
    { data: [tokenRow({ ca: "", cert: null, encrypted_key: "" })] },
  ]);

  assert.equal(await storage.fetchTokenById("missing"), null);
  assert.equal(await storage.fetchTokenById("missing-data"), null);
  assert.deepEqual(await storage.fetchTokenById("token-1"), {
    ...tokenData,
    kind: "pat",
    tls: false,
    ca: undefined,
    cert: undefined,
    encrypted_key: undefined,
  });
  assert.deepEqual(calls.map(({ params }) => params), [
    { token_id: "missing" },
    { token_id: "missing-data" },
    { token_id: "token-1" },
  ]);
});

test("revokeToken records its actor and reports whether a token was matched", async (t) => {
  const { calls, storage } = configureStorage(t, [{ data: [{ token_id: "token-1" }] }, { data: [] }, {}]);

  assert.equal(await storage.revokeToken("token-1", "fixture"), true);
  assert.equal(await storage.revokeToken("missing", "fixture"), false);
  assert.equal(await storage.revokeToken("missing-data", "fixture"), false);
  assert.match(calls[0].query, /REVOKED_BY/);
  assert.deepEqual(calls[0].params.token_id, "token-1");
  assert.deepEqual(calls[0].params.revoker, "fixture");
  assert.equal(calls[0].params.now, NOW_SECONDS);
});

test("deleteToken distinguishes deleted rows from empty and zero-count results", async (t) => {
  const { calls, storage } = configureStorage(t, [
    { data: [{ deleted: 1 }] },
    { data: [{ deleted: 0 }] },
    { data: [] },
    {},
  ]);

  assert.equal(await storage.deleteToken("token-1"), true);
  assert.equal(await storage.deleteToken("token-1"), false);
  assert.equal(await storage.deleteToken("missing"), false);
  assert.equal(await storage.deleteToken("missing-data"), false);
  assert.match(calls[0].query, /DETACH DELETE/);
});

test("updateLastUsed writes a fresh timestamp for the requested token", async (t) => {
  const { calls, storage } = configureStorage(t);

  await storage.updateLastUsed("token-1");

  assert.match(calls[0].query, /SET t\.last_used = \$now/);
  assert.equal(calls[0].params.token_id, "token-1");
  assert.equal(calls[0].params.now, NOW_SECONDS);
});

test("isTokenActive reports whether a matching unexpired token exists", async (t) => {
  const { calls, storage } = configureStorage(t, [{ data: [{ token_id: "token-1" }] }, { data: [] }, {}]);

  assert.equal(await storage.isTokenActive("hash"), true);
  assert.equal(await storage.isTokenActive("unmatched-hash"), false);
  assert.equal(await storage.isTokenActive("missing-data"), false);
  assert.match(calls[0].query, /t\.expires_at = -1 OR t\.expires_at > \$now/);
  assert.deepEqual(calls.map(({ params }) => params.token_hash), ["hash", "unmatched-hash", "missing-data"]);
  assert.equal(calls[0].params.now, NOW_SECONDS);
});

test("getEncryptedPassword returns only a non-empty password for active tokens", async (t) => {
  const { calls, storage } = configureStorage(t, [
    { data: [{ encrypted_password: "encrypted" }] },
    { data: [{ encrypted_password: "" }] },
    { data: [] },
    {},
    null,
  ]);

  assert.equal(await storage.getEncryptedPassword("token-1"), "encrypted");
  assert.equal(await storage.getEncryptedPassword("empty"), null);
  assert.equal(await storage.getEncryptedPassword("missing"), null);
  assert.equal(await storage.getEncryptedPassword("missing-data"), null);
  assert.equal(await storage.getEncryptedPassword("unavailable"), null);
  assert.match(calls[0].query, /WHERE t\.is_active = true/);
});

test("fetchTokensByUserId filters PATs, sessions, or all kinds and maps legacy rows", async (t) => {
  const { calls, storage } = configureStorage(t, [
    { data: [tokenRow()] },
    { data: [tokenRow({ kind: "session", tls: true })] },
    { data: [tokenRow({ ca: "", cert: "", encrypted_key: "" })] },
    {},
  ]);

  assert.deepEqual(await storage.fetchTokensByUserId("user-1", "pat"), [
    { ...tokenData, kind: "pat", tls: false, ca: undefined, cert: undefined, encrypted_key: undefined },
  ]);
  assert.deepEqual(await storage.fetchTokensByUserId("user-1", "session"), [
    { ...tokenData, kind: "session", tls: true, ca: undefined, cert: undefined, encrypted_key: undefined },
  ]);
  assert.deepEqual(await storage.fetchTokensByUserId("user-1"), [
    { ...tokenData, kind: "pat", tls: false, ca: undefined, cert: undefined, encrypted_key: undefined },
  ]);
  assert.deepEqual(await storage.fetchTokensByUserId("user-empty"), []);
  assert.match(calls[0].query, /t\.kind IS NULL OR t\.kind = 'pat'/);
  assert.match(calls[1].query, /t\.kind = \$kind/);
  assert.equal(calls[1].params.kind, "session");
  assert.equal("kind" in calls[2].params, false);
  assert.equal(calls.every(({ params }) => params.now === NOW_SECONDS), true);
});

test("cleanupExpiredTokens returns updated counts and treats empty results as zero", async (t) => {
  const { calls, storage } = configureStorage(t, [
    { data: [{ updated_count: 2 }] },
    { data: [{ updated_count: 0 }] },
    { data: [] },
    {},
  ]);

  assert.equal(await storage.cleanupExpiredTokens(), 2);
  assert.equal(await storage.cleanupExpiredTokens(), 0);
  assert.equal(await storage.cleanupExpiredTokens(), 0);
  assert.equal(await storage.cleanupExpiredTokens(), 0);
  assert.match(calls[0].query, /t\.expires_at > 0 AND t\.expires_at < \$now AND t\.is_active = true/);
  assert.equal(calls[0].params.now, NOW_SECONDS);
});
