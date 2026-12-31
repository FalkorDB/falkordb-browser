import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import path from "node:path";
import test, { after, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import FalkorDBTokenStorage from "./FalkorDBTokenStorage.ts";
import FileTokenStorage from "./FileTokenStorage.ts";

const factoryUrl = import.meta.resolve("./StorageFactory.ts");
const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === factoryUrl && specifier.startsWith("./")) {
      return nextResolve(`${specifier}.ts`, context);
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url === factoryUrl) {
      const source = ts.transpileModule(readFileSync(new URL(url), "utf8"), {
        fileName: fileURLToPath(url),
        compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022, inlineSourceMap: true, inlineSources: true },
      }).outputText;
      return { format: "module", source, shortCircuit: true };
    }
    return nextLoad(url, context);
  },
});
const { default: StorageFactory } = await import("./StorageFactory.ts");
after(() => hooks.deregister());

function clearEnvironment(t: TestContext) {
  const keys = ["API_TOKEN_STORAGE_PATH", "API_TOKEN_FALKORDB_URL", "PAT_FALKORDB_HOST"] as const;
  const previous = new Map(keys.map((key) => [key, process.env[key]]));
  for (const key of keys) delete process.env[key];
  StorageFactory.reset();
  t.after(() => {
    StorageFactory.reset();
    for (const key of keys) {
      const value = previous.get(key);
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  return t.mock.method(console, "log", () => {});
}

test("token storage defaults to file storage and retains its instance until reset", (t) => {
  const log = clearEnvironment(t);
  assert.equal(StorageFactory.isFileStorage(), true);
  assert.equal(StorageFactory.isFalkorDBStorage(), false);
  const first = StorageFactory.getStorage();
  assert.ok(first instanceof FileTokenStorage);
  assert.deepEqual(log.mock.calls[0].arguments, [
    "Using file storage for API tokens at:",
    path.join(process.cwd(), ".data", "api_tokens.json"),
  ]);
  process.env.PAT_FALKORDB_HOST = "db.example";
  assert.equal(StorageFactory.isFalkorDBStorage(), true);
  assert.strictEqual(StorageFactory.getStorage(), first);
  assert.equal(log.mock.callCount(), 1);
  StorageFactory.reset();
  const second = StorageFactory.getStorage();
  assert.ok(second instanceof FalkorDBTokenStorage);
  assert.notStrictEqual(second, first);
});

test("token storage honors the configured file path", (t) => {
  const log = clearEnvironment(t);
  process.env.API_TOKEN_STORAGE_PATH = "/private-test-storage/tokens.json";
  assert.ok(StorageFactory.getStorage() instanceof FileTokenStorage);
  assert.deepEqual(log.mock.calls[0].arguments, [
    "Using file storage for API tokens at:",
    "/private-test-storage/tokens.json",
  ]);
});

test("either a token database URL or a PAT host selects FalkorDB storage", (t) => {
  const log = clearEnvironment(t);
  for (const [key, value] of [
    ["API_TOKEN_FALKORDB_URL", "redis://db.example:1234"],
    ["PAT_FALKORDB_HOST", "db.example"],
  ] as const) {
    process.env[key] = value;
    assert.equal(StorageFactory.isFalkorDBStorage(), true);
    assert.equal(StorageFactory.isFileStorage(), false);
    assert.ok(StorageFactory.getStorage() instanceof FalkorDBTokenStorage);
    assert.deepEqual(log.mock.calls.at(-1)?.arguments, ["Using FalkorDB storage for API tokens"]);
    delete process.env[key];
    StorageFactory.reset();
  }
});

test("FalkorDB token storage warns when users may connect to the token store", (t) => {
  clearEnvironment(t);
  const savedAllowed = process.env.FALKORDB_ALLOWED_HOSTS;
  t.after(() => {
    if (savedAllowed === undefined) delete process.env.FALKORDB_ALLOWED_HOSTS;
    else process.env.FALKORDB_ALLOWED_HOSTS = savedAllowed;
  });
  const warn = t.mock.method(console, "warn", () => {});
  process.env.API_TOKEN_FALKORDB_URL = "falkor://tokens.example:6390";

  delete process.env.FALKORDB_ALLOWED_HOSTS;
  assert.ok(StorageFactory.getStorage() instanceof FalkorDBTokenStorage);
  assert.equal(warn.mock.callCount(), 1);
  assert.match(String(warn.mock.calls[0].arguments[0]), /tokens\.example:6390, which users can also connect to/);

  StorageFactory.reset();
  process.env.FALKORDB_ALLOWED_HOSTS = "users.example";
  StorageFactory.getStorage();
  assert.equal(warn.mock.callCount(), 1);

  StorageFactory.reset();
  delete process.env.FALKORDB_ALLOWED_HOSTS;
  process.env.API_TOKEN_FALKORDB_URL = "not a url";
  assert.ok(StorageFactory.getStorage() instanceof FalkorDBTokenStorage);
  assert.equal(warn.mock.callCount(), 1);
});
