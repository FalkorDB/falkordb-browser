import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { registerHooks } from "node:module";
import os from "node:os";
import path from "node:path";
import test, { after } from "node:test";
import { SignJWT } from "jose";
import FileTokenStorage from "../../../lib/token-storage/FileTokenStorage.ts";
import { decrypt } from "./encryption.ts";

declare global {
  var __tokenUtilsTestStorage: FileTokenStorage;
}

const directory = mkdtempSync(path.join(os.tmpdir(), "token-utils-test-"));
globalThis.__tokenUtilsTestStorage = new FileTokenStorage(path.join(directory, "tokens.json"));
const moduleUrl = new URL("./tokenUtils.ts", import.meta.url).href;
const factoryUrl = "data:text/javascript,export default { getStorage: () => globalThis.__tokenUtilsTestStorage }";
const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === moduleUrl) {
      if (specifier === "@/lib/token-storage/StorageFactory") return { url: factoryUrl, shortCircuit: true };
      if (specifier === "./encryption") return { url: new URL("./encryption.ts", import.meta.url).href, shortCircuit: true };
      if (specifier === "next/server") return nextResolve("next/server.js", context);
    }
    return nextResolve(specifier, context);
  },
});
const { getAuthSecret, validateJWTSecret, getTokenId, isTokenActive, getPasswordFromTokenDB, storeEncryptedCredential } =
  await import("./tokenUtils.ts");
const originalEnv = {
  AUTH_SECRET: process.env.AUTH_SECRET,
  NEXTAUTH_SECRET: process.env.NEXTAUTH_SECRET,
  ENCRYPTION_KEY: process.env.ENCRYPTION_KEY,
};

after(() => {
  hooks.deregister();
  for (const [key, value] of Object.entries(originalEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  Reflect.deleteProperty(globalThis, "__tokenUtilsTestStorage");
  rmSync(directory, { recursive: true, force: true });
});

test("validates the session secret and falls back when AUTH_SECRET is empty", async (t) => {
  t.mock.method(console, "error", () => {});
  delete process.env.AUTH_SECRET;
  delete process.env.NEXTAUTH_SECRET;
  const missing = validateJWTSecret();
  assert.equal(missing.valid, false);
  assert.equal(missing.error?.status, 500);
  assert.deepEqual(await missing.error?.json(), { message: "Server configuration error" });

  process.env.AUTH_SECRET = "";
  process.env.NEXTAUTH_SECRET = "fallback-test-secret";
  assert.equal(getAuthSecret(), "fallback-test-secret");
  assert.deepEqual(validateJWTSecret(), { valid: true, secret: new TextEncoder().encode("fallback-test-secret") });
  process.env.AUTH_SECRET = "preferred-test-secret";
  assert.equal(getAuthSecret(), "preferred-test-secret");
});

test("derives token IDs from jti or the subject and issued-at timestamp", () => {
  assert.equal(getTokenId({ jti: "id-1", sub: "alice", iat: 42 }), "id-1");
  assert.equal(getTokenId({ sub: "alice", iat: 42 }), "alice-42");
});

test("stores encrypted credentials and verifies only active signed tokens", async (t) => {
  t.mock.method(console, "error", () => {});
  process.env.AUTH_SECRET = "jwt-test-secret";
  process.env.ENCRYPTION_KEY = "11".repeat(32);
  const token = await new SignJWT({}).setProtectedHeader({ alg: "HS256" }).setSubject("alice").sign(
    new TextEncoder().encode(process.env.AUTH_SECRET),
  );
  const tokenHash = createHash("sha256").update(token).digest("hex");
  await storeEncryptedCredential({
    tokenHash, tokenId: "credential-1", userId: "user-1", username: "alice", name: "fixture",
    role: "admin", host: "db.example", port: 6379, password: "db-password", key: "client-key",
    kind: "session", tls: true, ca: "ca", cert: "cert",
  });

  const stored = await globalThis.__tokenUtilsTestStorage.fetchTokenById("credential-1");
  assert.ok(stored);
  assert.equal(stored.token_hash, tokenHash);
  assert.equal(stored.username, "alice");
  assert.equal(stored.host, "db.example");
  assert.equal(stored.port, 6379);
  assert.notEqual(stored.encrypted_password, "db-password");
  assert.equal(decrypt(stored.encrypted_password), "db-password");
  assert.ok(stored.encrypted_key);
  assert.equal(decrypt(stored.encrypted_key), "client-key");
  assert.equal(stored.kind, "session");
  assert.equal(stored.tls, true);
  assert.equal(stored.expires_at, -1);
  assert.equal(await getPasswordFromTokenDB("credential-1"), "db-password");
  assert.equal(await isTokenActive(token), true);

  // An active stored credential whose JWT another key signed fails on the signature alone.
  const foreignToken = await new SignJWT({}).setProtectedHeader({ alg: "HS256" }).setSubject("alice").sign(
    new TextEncoder().encode("another-test-secret"),
  );
  await storeEncryptedCredential({
    tokenHash: createHash("sha256").update(foreignToken).digest("hex"), tokenId: "credential-foreign",
    userId: "user-1", username: "alice", name: "foreign", role: "admin", host: "db.example", port: 6379,
    password: "db-password",
  });
  assert.equal(await isTokenActive(foreignToken), false);

  // Without a signing secret even the active token is rejected.
  delete process.env.AUTH_SECRET;
  delete process.env.NEXTAUTH_SECRET;
  assert.equal(await isTokenActive(token), false);
  process.env.AUTH_SECRET = "jwt-test-secret";
  assert.equal(await isTokenActive(token), true);

  await globalThis.__tokenUtilsTestStorage.revokeToken("credential-1", "alice");
  assert.equal(await isTokenActive(token), false);
});

test("password lookup reports missing credentials and preserves encryption configuration errors", async (t) => {
  t.mock.method(console, "error", () => {});
  process.env.ENCRYPTION_KEY = "11".repeat(32);
  await storeEncryptedCredential({
    tokenHash: "fixture-hash", tokenId: "credential-2", userId: "user-1", username: "alice", name: "fixture",
    role: "admin", host: "db.example", port: 6379, password: "db-password",
  });
  const stored = await globalThis.__tokenUtilsTestStorage.fetchTokenById("credential-2");
  assert.equal(stored?.kind, "pat");
  assert.equal(stored?.tls, false);
  assert.equal(stored?.encrypted_key, undefined);
  await assert.rejects(getPasswordFromTokenDB("missing"), /Failed to retrieve password for token: missing/);
  delete process.env.ENCRYPTION_KEY;
  await assert.rejects(getPasswordFromTokenDB("credential-2"), /ENCRYPTION_KEY environment variable is required/);
});
