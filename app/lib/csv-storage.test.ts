import test, { after, afterEach, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import {
    getCsvStorageProvider,
    getResolvedCsvStorageMode,
} from "./csv-storage.ts";

const STORAGE_ENV = [
    "CSV_STORAGE",
    "S3_BUCKET",
    "S3_REGION",
    "AWS_REGION",
    "AWS_DEFAULT_REGION",
    "S3_ENDPOINT",
    "S3_ACCESS_KEY_ID",
    "S3_SECRET_ACCESS_KEY",
    "AWS_ACCESS_KEY_ID",
    "AWS_SECRET_ACCESS_KEY",
    "AWS_SESSION_TOKEN",
    "AWS_PROFILE",
    "AWS_ROLE_ARN",
    "AWS_WEB_IDENTITY_TOKEN_FILE",
    "AWS_CONTAINER_CREDENTIALS_RELATIVE_URI",
    "AWS_CONTAINER_CREDENTIALS_FULL_URI",
    "AWS_EC2_METADATA_DISABLED",
    "S3_FORCE_PATH_STYLE",
    "S3_READ_ENDPOINT",
    "S3_READ_URL_HOST",
    "S3_READ_URL_PORT",
    "S3_READ_URL_PROTOCOL",
    "S3_READ_URL_DOCKER_GATEWAY",
    "S3_READ_URL_AUTO_DOCKER_GATEWAY",
    "BLOB_READ_WRITE_TOKEN",
    "BLOB_ACCESS",
    "BLOB_KEY_PREFIX",
] as const;

const s3ModuleUrl = new URL("./csv-storage-s3.ts", import.meta.url).href;
const blobModuleUrl = new URL("./csv-storage-vercel-blob.ts", import.meta.url).href;
registerHooks({
    resolve(specifier, context, nextResolve) {
        if (
            specifier === "./csv-key"
            && (context.parentURL === s3ModuleUrl || context.parentURL === blobModuleUrl)
        ) {
            return nextResolve("./csv-key.ts", context);
        }
        return nextResolve(specifier, context);
    },
});

const [{ LocalCsvStorage }, { S3CsvStorage }, { VercelBlobCsvStorage }] = await Promise.all([
    import("./csv-storage-local.ts"),
    import("./csv-storage-s3.ts"),
    import("./csv-storage-vercel-blob.ts"),
]);

// Native ESM tests lack the server-side require that Next supplies here.
const originalRequire = Object.getOwnPropertyDescriptor(globalThis, "require");
Object.defineProperty(globalThis, "require", {
    configurable: true,
    value: (specifier: string) => {
        if (specifier === "./csv-storage-local") return { LocalCsvStorage };
        if (specifier === "./csv-storage-s3") return { S3CsvStorage };
        if (specifier === "./csv-storage-vercel-blob") return { VercelBlobCsvStorage };
        throw new Error(`Unexpected provider module: ${specifier}`);
    },
});

after(() => {
    if (originalRequire) Object.defineProperty(globalThis, "require", originalRequire);
    else Reflect.deleteProperty(globalThis, "require");
});

let originalEnv: Record<string, string | undefined>;

beforeEach(() => {
    originalEnv = Object.fromEntries(STORAGE_ENV.map((name) => [name, process.env[name]]));
    STORAGE_ENV.forEach((name) => delete process.env[name]);
});

afterEach(() => {
    STORAGE_ENV.forEach((name) => {
        const value = originalEnv[name];
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
    });
});

test("automatically selects the available provider", () => {
    const cases = [
        { env: {}, mode: "local", Provider: LocalCsvStorage },
        { env: { S3_BUCKET: "test-bucket" }, mode: "s3", Provider: S3CsvStorage },
        { env: { BLOB_READ_WRITE_TOKEN: "test-token" }, mode: "blob", Provider: VercelBlobCsvStorage },
    ] as const;

    for (const { env, mode, Provider } of cases) {
        Object.assign(process.env, env);
        assert.equal(getResolvedCsvStorageMode(), mode);
        assert.ok(getCsvStorageProvider() instanceof Provider);
        STORAGE_ENV.forEach((name) => delete process.env[name]);
    }
});

test("prefers S3 when both cloud providers are configured", () => {
    process.env.S3_BUCKET = "test-bucket";
    process.env.BLOB_READ_WRITE_TOKEN = "test-token";

    assert.equal(getResolvedCsvStorageMode(), "s3");
    assert.ok(getCsvStorageProvider() instanceof S3CsvStorage);
});

test("normalizes an explicit storage mode over automatic provider selection", () => {
    process.env.CSV_STORAGE = "  BLOB ";
    process.env.S3_BUCKET = "test-bucket";
    process.env.BLOB_READ_WRITE_TOKEN = "test-token";

    assert.equal(getResolvedCsvStorageMode(), "blob");
    assert.ok(getCsvStorageProvider() instanceof VercelBlobCsvStorage);
});

test("rejects invalid and unavailable explicit storage modes", () => {
    process.env.CSV_STORAGE = "remote";
    assert.throws(() => getResolvedCsvStorageMode(), /Invalid CSV_STORAGE value "remote"/);

    process.env.CSV_STORAGE = "s3";
    assert.throws(() => getResolvedCsvStorageMode(), /S3_BUCKET is not configured/);

    process.env.CSV_STORAGE = "blob";
    assert.throws(() => getResolvedCsvStorageMode(), /BLOB_READ_WRITE_TOKEN is not configured/);
});

test("reuses a provider until its configuration changes", () => {
    process.env.CSV_STORAGE = "s3";
    process.env.S3_BUCKET = "test-bucket";
    process.env.AWS_EC2_METADATA_DISABLED = "true";

    const first = getCsvStorageProvider();
    assert.equal(getCsvStorageProvider(), first);

    process.env.S3_REGION = "eu-west-1";
    const updated = getCsvStorageProvider();
    assert.ok(updated instanceof S3CsvStorage);
    assert.notEqual(updated, first);
});
