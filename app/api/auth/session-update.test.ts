import test, { after, mock } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { BINDING_VERSION } from "../../../lib/connectionBinding.ts";
import type { TokenData } from "../../../lib/token-storage/ITokenStorage.ts";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const storageKey = Symbol.for("falkordb-browser.session-update.test-storage");
const storageModule = `data:text/javascript,${encodeURIComponent(`
  export default class StorageFactory {
    static getStorage() { return Reflect.get(globalThis, Symbol.for("falkordb-browser.session-update.test-storage")); }
  }
`)}`;
const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "@/lib/token-storage/StorageFactory") {
      return nextResolve(storageModule, context);
    }
    if (["next/server", "next/headers", "next/navigation"].includes(specifier)) {
      return nextResolve(`${specifier}.js`, context);
    }
    const parent = context.parentURL?.startsWith("file:") ? fileURLToPath(context.parentURL) : "";
    const base = specifier.startsWith("@/")
      ? resolve(root, specifier.slice(2))
      : specifier.startsWith(".") && parent.startsWith(root) && !parent.includes("/node_modules/")
        ? resolve(dirname(parent), specifier)
        : null;
    if (base) {
      for (const suffix of [".ts", ".tsx", "/index.ts"]) {
        if (existsSync(base + suffix)) return nextResolve(pathToFileURL(base + suffix).href, context);
      }
    }
    return nextResolve(specifier, context);
  },
});
after(() => {
  hooks.deregister();
  Reflect.deleteProperty(globalThis, storageKey);
});

const { default: options } = await import("./[...nextauth]/options.ts");

async function invoke(callback: (...args: never[]) => unknown, argument: object): Promise<unknown> {
  // Auth.js omits sign-in-only callback arguments for a session update at runtime.
  return await Function.prototype.call.call(callback, undefined, argument);
}

async function jwtResult(argument: object): Promise<object> {
  const callback = options.callbacks?.jwt;
  assert.ok(callback);
  const result = await invoke(callback, argument);
  assert.ok(result && typeof result === "object");
  return result;
}

function record(overrides: Partial<TokenData> = {}): TokenData {
  return {
    token_hash: "hash", token_id: "a", user_id: "session", username: "user",
    name: "connection:a", role: "Read-Only", host: "db", port: 6379,
    created_at: 1, expires_at: -1, last_used: -1, is_active: true,
    encrypted_password: "", kind: "session", ...overrides,
  };
}

function initialToken() {
  return {
    id: "session", activeConnectionId: "a", host: "old", port: 6379,
    username: "user", role: "Read-Only", tls: false, bv: BINDING_VERSION,
    connectionUpdateAccepted: true,
  };
}

async function update(data: TokenData | null) {
  Reflect.set(globalThis, storageKey, { fetchTokenById: async () => data });
  return jwtResult({
    token: initialToken(), trigger: "update", session: { activeConnectionId: "a" },
  });
}

async function sessionResponse(token: object): Promise<object> {
  const callback = options.callbacks?.session;
  assert.ok(callback);
  const result = await invoke(callback, { session: { user: {} }, token });
  assert.ok(result && typeof result === "object");
  return result;
}

test("the actual callbacks acknowledge an accepted same-ID update", async () => {
  const token = await update(record());
  assert.ok(token);
  assert.equal(Reflect.get(token, "connectionUpdateAccepted"), true);
  assert.equal(Reflect.get(token, "host"), "db");
  assert.equal(Reflect.get(await sessionResponse(token), "connectionUpdateAccepted"), true);
});

test("the actual callbacks reject unusable same-ID updates even with a stale acknowledgment", async () => {
  const warning = mock.method(console, "warn", () => {});
  try {
    for (const data of [
      null, record({ is_active: false }), record({ expires_at: 0 }),
      record({ user_id: "other" }), record({ kind: "pat" }), record({ token_id: "other" }),
    ]) {
      const token = await update(data);
      assert.ok(token);
      assert.equal(Reflect.get(token, "connectionUpdateAccepted"), false);
      assert.equal(Reflect.get(token, "activeConnectionId"), "a");
      assert.equal(Reflect.get(token, "host"), "old");
      const session = await sessionResponse(token);
      assert.equal(Reflect.get(session, "activeConnectionId"), "a");
      assert.equal(Reflect.get(session, "connectionUpdateAccepted"), false);
    }
  } finally {
    warning.mock.restore();
  }
});

test("a failed lookup returns a rejection instead of an old acknowledgment", async () => {
  const warning = mock.method(console, "warn", () => {});
  try {
    Reflect.set(globalThis, storageKey, { fetchTokenById: async () => { throw new Error("storage unavailable"); } });
    const token = await jwtResult({
      token: initialToken(), trigger: "update", session: { activeConnectionId: "a" },
    });
    assert.ok(token);
    assert.equal(Reflect.get(token, "connectionUpdateAccepted"), false);
    assert.equal(Reflect.get(await sessionResponse(token), "connectionUpdateAccepted"), false);
  } finally {
    warning.mock.restore();
  }
});

test("ordinary session refreshes do not retain an earlier acknowledgment", async () => {
  const token = await jwtResult({ token: initialToken() });
  assert.ok(token);
  assert.equal(Reflect.get(token, "connectionUpdateAccepted"), undefined);
  assert.equal(Reflect.get(await sessionResponse(token), "connectionUpdateAccepted"), undefined);
});
