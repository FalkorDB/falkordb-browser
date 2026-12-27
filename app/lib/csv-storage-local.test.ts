import test from "node:test";
import assert from "node:assert/strict";
import fs from "fs";
import os from "os";
import path from "path";
import { PassThrough, Readable } from "stream";
import { verifyCsvCapability } from "./csv-key.ts";
import { StorageQuotaError } from "./storageQuota.ts";

process.env.CSV_TEMP_SIGNING_SECRET = "unit-test-signing-secret";
process.env.CSV_LOCAL_LOAD_URI_MODE = "file";

const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "csv-local-test-"));
process.env.CSV_LOCAL_TEMP_DIR = tempRoot;

const {
    LocalCsvStorage,
    getCsvImportRoot,
    getCsvTempBaseDir,
    getLocalLoadUriMode,
    getLocalLoadUriScheme,
    openLocalCsvReadStream,
} = await import("./csv-storage-local.ts");

const OWNER_A = "a".repeat(32);
const OWNER_B = "b".repeat(32);
const KEY_1 = "11111111-1111-4111-8111-111111111111";

function streamOf(text: string): Readable {
    return Readable.from(Buffer.from(text, "utf-8"));
}

test("store streams under <base>/<owner>/<key>.csv and it can be read back", async () => {
    const storage = new LocalCsvStorage();
    await storage.store(OWNER_A, KEY_1, streamOf("name,age\nAlice,30\n"));
    const expected = path.join(getCsvTempBaseDir(), OWNER_A, `${KEY_1}.csv`);
    assert.ok(fs.existsSync(expected));
    assert.equal(fs.readFileSync(expected, "utf-8"), "name,age\nAlice,30\n");
});

test("openLocalCsvReadStream is owner-scoped (a different owner cannot read the file)", async () => {
    const storage = new LocalCsvStorage();
    await storage.store(OWNER_A, KEY_1, streamOf("secret\n"));
    assert.equal(openLocalCsvReadStream(OWNER_B, KEY_1), null);
    const stream = openLocalCsvReadStream(OWNER_A, KEY_1);
    assert.ok(stream);
    stream?.destroy();
});

test("resolveReadUrl (file mode) returns a nested owner-scoped file:// URI", async () => {
    const storage = new LocalCsvStorage();
    await storage.store(OWNER_A, KEY_1, streamOf("name,age\n"));
    const url = await storage.resolveReadUrl(OWNER_A, KEY_1);
    assert.equal(url, `file://falkordb-browser-csv-temp/${OWNER_A}/${KEY_1}.csv`);
});

test("resolveReadUrl (HTTP mode) signs a capability for the exact owner and key", async () => {
    const storage = new LocalCsvStorage();
    await storage.store(OWNER_A, KEY_1, streamOf("name,age\n"));

    const originalMode = process.env.CSV_LOCAL_LOAD_URI_MODE;
    const originalBaseUrl = process.env.CSV_SERVE_BASE_URL;
    try {
        process.env.CSV_LOCAL_LOAD_URI_MODE = "http";
        process.env.CSV_SERVE_BASE_URL = "https://browser.example.com/";
        const url = new URL(await storage.resolveReadUrl(OWNER_A, KEY_1));
        const token = url.searchParams.get("t");

        assert.equal(url.origin, "https://browser.example.com");
        assert.equal(url.pathname, `/api/csv-temp/${KEY_1}`);
        assert.equal(url.searchParams.get("o"), OWNER_A);
        assert.ok(token);
        assert.equal(verifyCsvCapability(OWNER_A, KEY_1, token), true);
        assert.equal(verifyCsvCapability(OWNER_B, KEY_1, token), false);
    } finally {
        if (originalMode === undefined) delete process.env.CSV_LOCAL_LOAD_URI_MODE;
        else process.env.CSV_LOCAL_LOAD_URI_MODE = originalMode;
        if (originalBaseUrl === undefined) delete process.env.CSV_SERVE_BASE_URL;
        else process.env.CSV_SERVE_BASE_URL = originalBaseUrl;
    }
});

test("resolveReadUrl throws for a missing object (surfaces as a 404)", async () => {
    const storage = new LocalCsvStorage();
    await assert.rejects(
        () => storage.resolveReadUrl(OWNER_B, "99999999-9999-4999-8999-999999999999"),
        /not found/i
    );
});

test("store rejects an invalid owner or key (path-traversal safe)", async () => {
    const storage = new LocalCsvStorage();
    await assert.rejects(() => storage.store("../evil", KEY_1, streamOf("x")), /Invalid CSV owner/);
    await assert.rejects(() => storage.store(OWNER_A, "../../etc/passwd", streamOf("x")), /Invalid CSV key/);
});

test("local storage does not advertise direct browser uploads", async () => {
    const target = await new LocalCsvStorage().createDirectUploadTarget(OWNER_A, KEY_1, {
        filename: "data.csv",
        contentType: "text/csv",
        sizeBytes: 12,
    });

    assert.equal(target, null);
});

// An explicit mode must win over the Docker/HTTPS guess, and whitespace around
// it is an operator's typo — not a request to fall back to guessing.
test("getLocalLoadUriMode honours an explicit mode whatever its padding and case", () => {
    try {
        process.env.CSV_LOCAL_LOAD_URI_MODE = " File ";
        assert.equal(getLocalLoadUriMode(), "file");
        process.env.CSV_LOCAL_LOAD_URI_MODE = "\tHTTP\n";
        assert.equal(getLocalLoadUriMode(), "http");
    } finally {
        // Back to the file mode the rest of this file is set up with.
        process.env.CSV_LOCAL_LOAD_URI_MODE = "file";
    }
});

test("getCsvImportRoot honors a configured directory and deployment defaults", (t) => {
    const originalRoot = process.env.CSV_LOCAL_TEMP_DIR;
    let isDocker = true;
    t.mock.method(fs, "existsSync", (target: fs.PathLike) => target === "/.dockerenv" && isDocker);
    try {
        process.env.CSV_LOCAL_TEMP_DIR = ` ${tempRoot} `;
        assert.equal(getCsvImportRoot(), path.resolve(tempRoot));

        delete process.env.CSV_LOCAL_TEMP_DIR;
        assert.equal(getCsvImportRoot(), "/var/lib/FalkorDB/import");

        isDocker = false;
        assert.equal(getCsvImportRoot(), path.join(process.cwd(), "uploads", "csv-temp"));
    } finally {
        if (originalRoot === undefined) delete process.env.CSV_LOCAL_TEMP_DIR;
        else process.env.CSV_LOCAL_TEMP_DIR = originalRoot;
    }
});

test("store leaves no .part file behind on success", async () => {
    const storage = new LocalCsvStorage();
    await storage.store(OWNER_A, KEY_1, streamOf("x\n"));
    const dir = path.join(getCsvTempBaseDir(), OWNER_A);
    assert.equal(fs.readdirSync(dir).filter((f) => f.endsWith(".part")).length, 0);
});

test("store removes the partial file and never exposes a failed upload", async () => {
    const storage = new LocalCsvStorage();
    await storage.store(OWNER_A, KEY_1, streamOf("existing complete file\n"));
    const failingStream = Readable.from((async function* () {
        yield "partial\n";
        throw new Error("upload interrupted");
    })());
    const finalPath = path.join(getCsvTempBaseDir(), OWNER_A, `${KEY_1}.csv`);

    await assert.rejects(() => storage.store(OWNER_A, KEY_1, failingStream), /upload interrupted/);

    assert.equal(fs.readFileSync(finalPath, "utf-8"), "existing complete file\n");
    assert.equal(fs.existsSync(`${finalPath}.part`), false);
});

test("store preserves the upload error when partial-file cleanup also fails", async (t) => {
    const isolatedRoot = fs.mkdtempSync(path.join(os.tmpdir(), "csv-local-cleanup-failure-test-"));
    const originalRoot = process.env.CSV_LOCAL_TEMP_DIR;
    try {
        process.env.CSV_LOCAL_TEMP_DIR = isolatedRoot;
        const cleanupAttempts: string[] = [];
        t.mock.method(fs.promises, "unlink", async (filePath: fs.PathLike) => {
            cleanupAttempts.push(filePath.toString());
            throw new Error("cleanup failed");
        });
        const upload = Readable.from((async function* () {
            yield "partial\n";
            throw new Error("upload interrupted");
        })());

        await assert.rejects(
            () => new LocalCsvStorage().store(OWNER_A, KEY_1, upload),
            /upload interrupted/
        );
        assert.deepEqual(cleanupAttempts, [
            path.join(getCsvTempBaseDir(), OWNER_A, `${KEY_1}.csv.part`),
        ]);
    } finally {
        if (originalRoot === undefined) delete process.env.CSV_LOCAL_TEMP_DIR;
        else process.env.CSV_LOCAL_TEMP_DIR = originalRoot;
        fs.rmSync(isolatedRoot, { recursive: true, force: true });
    }
});

test("delete removes only the owner's file", async () => {
    const storage = new LocalCsvStorage();
    await storage.store(OWNER_A, KEY_1, streamOf("x"));
    await storage.delete(OWNER_A, KEY_1);
    assert.ok(!fs.existsSync(path.join(getCsvTempBaseDir(), OWNER_A, `${KEY_1}.csv`)));
});

test("cleanupExpired deletes stale temp files but never user files in the import root", async () => {
    const storage = new LocalCsvStorage();
    const base = getCsvTempBaseDir();

    const userFile = path.join(tempRoot, "user-managed.csv");
    fs.writeFileSync(userFile, "keep me\n");

    fs.mkdirSync(path.join(base, OWNER_A), { recursive: true });
    const foreignInOwner = path.join(base, OWNER_A, "notes.csv");
    fs.writeFileSync(foreignInOwner, "keep me too\n");

    await storage.store(OWNER_A, KEY_1, streamOf("delete me\n"));
    const tempFile = path.join(base, OWNER_A, `${KEY_1}.csv`);

    const old = Date.now() / 1000 - 3600;
    fs.utimesSync(userFile, old, old);
    fs.utimesSync(foreignInOwner, old, old);
    fs.utimesSync(tempFile, old, old);

    const deleted = await storage.cleanupExpired(Date.now());

    assert.equal(deleted, 1);
    assert.ok(!fs.existsSync(tempFile), "our stale temp file is deleted");
    assert.ok(fs.existsSync(userFile), "user file in import root is preserved");
    assert.ok(fs.existsSync(foreignInOwner), "non-UUID file in owner dir is preserved");
});

test("cleanupExpired keeps temp files newer than the cutoff", async () => {
    const storage = new LocalCsvStorage();
    const key = "22222222-2222-4222-8222-222222222222";
    await storage.store(OWNER_B, key, streamOf("fresh\n"));
    assert.equal(await storage.cleanupExpired(Date.now() - 3600_000), 0);
    assert.ok(fs.existsSync(path.join(getCsvTempBaseDir(), OWNER_B, `${key}.csv`)));
});

test("cleanupExpired leaves CSV files in directories that are not valid owners", async () => {
    const isolatedRoot = fs.mkdtempSync(path.join(os.tmpdir(), "csv-local-invalid-owner-test-"));
    const originalRoot = process.env.CSV_LOCAL_TEMP_DIR;
    try {
        process.env.CSV_LOCAL_TEMP_DIR = isolatedRoot;
        const ownerPath = path.join(getCsvTempBaseDir(), "not-an-owner");
        const filePath = path.join(ownerPath, `${KEY_1}.csv`);
        fs.mkdirSync(ownerPath, { recursive: true });
        fs.writeFileSync(filePath, "keep outside the owner namespace\n");
        const old = Date.now() / 1000 - 3600;
        fs.utimesSync(filePath, old, old);

        assert.equal(await new LocalCsvStorage().cleanupExpired(Date.now()), 0);
        assert.equal(fs.readFileSync(filePath, "utf-8"), "keep outside the owner namespace\n");
    } finally {
        if (originalRoot === undefined) delete process.env.CSV_LOCAL_TEMP_DIR;
        else process.env.CSV_LOCAL_TEMP_DIR = originalRoot;
        fs.rmSync(isolatedRoot, { recursive: true, force: true });
    }
});

test("cleanupExpired continues scanning when an owner directory becomes unavailable", async (t) => {
    const isolatedRoot = fs.mkdtempSync(path.join(os.tmpdir(), "csv-local-unavailable-owner-test-"));
    const originalRoot = process.env.CSV_LOCAL_TEMP_DIR;
    try {
        process.env.CSV_LOCAL_TEMP_DIR = isolatedRoot;
        const base = getCsvTempBaseDir();
        const unavailableOwnerPath = path.join(base, OWNER_A);
        const readableOwnerPath = path.join(base, OWNER_B);
        const key = "44444444-4444-4444-8444-444444444444";
        const filePath = path.join(readableOwnerPath, `${key}.csv`);
        fs.mkdirSync(unavailableOwnerPath, { recursive: true });
        fs.mkdirSync(readableOwnerPath, { recursive: true });
        fs.writeFileSync(filePath, "stale\n");
        fs.utimesSync(filePath, 0, 0);

        const readDirectory = fs.promises.readdir.bind(fs.promises);
        t.mock.method(
            fs.promises,
            "readdir",
            async (directory: fs.PathLike, options: { withFileTypes: true }) => {
                if (directory.toString() === unavailableOwnerPath) {
                    throw new Error("owner directory is unavailable");
                }
                return readDirectory(directory, options);
            }
        );

        assert.equal(await new LocalCsvStorage().cleanupExpired(Date.parse("2026-01-01T00:00:00Z")), 1);
        assert.equal(fs.existsSync(filePath), false);
    } finally {
        if (originalRoot === undefined) delete process.env.CSV_LOCAL_TEMP_DIR;
        else process.env.CSV_LOCAL_TEMP_DIR = originalRoot;
        fs.rmSync(isolatedRoot, { recursive: true, force: true });
    }
});

test("uploads that start together share one cleanup", async (t) => {
    const storage = new LocalCsvStorage();
    const { mkdir } = fs.promises;
    const ready = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    let stores = 0;
    t.mock.method(fs.promises, "mkdir", async (...args: Parameters<typeof mkdir>) => {
        const made = await mkdir(...args);
        stores += 1;
        if (stores === 2) ready.resolve();
        return made;
    });
    const cleanupExpired = storage.cleanupExpired.bind(storage);
    const cleanup = t.mock.method(storage, "cleanupExpired", async (cutoff: number) => {
        await release.promise;
        return cleanupExpired(cutoff);
    });
    const keys = ["33333333-3333-4333-8333-333333333333", "44444444-4444-4444-8444-444444444444"];
    const together = Promise.all(keys.map((key) => storage.store(OWNER_B, key, Readable.from(["a\n1\n"]))));
    await ready.promise;
    await new Promise((resolve) => { setImmediate(resolve); });
    release.resolve();
    await together;
    assert.equal(cleanup.mock.callCount(), 1);
    await storage.store(OWNER_B, keys[0], Readable.from(["a\n1\n"]));
    assert.equal(cleanup.mock.callCount(), 2);
    await Promise.all(keys.map((key) => storage.delete(OWNER_B, key)));
});

test("store refuses an upload over the user's quota, after deleting expired files", async (t) => {
    const previous = process.env.CSV_MAX_FILE_SIZE_MB;
    process.env.CSV_MAX_FILE_SIZE_MB = "1";
    process.env.CSV_MAX_USER_MB = "1";
    t.after(() => {
        delete process.env.CSV_MAX_USER_MB;
        if (previous === undefined) delete process.env.CSV_MAX_FILE_SIZE_MB;
        else process.env.CSV_MAX_FILE_SIZE_MB = previous;
    });
    const limited = new LocalCsvStorage();
    const owner = "c".repeat(32);
    const key = KEY_1;
    const dir = path.join(getCsvTempBaseDir(), owner);
    const abandoned = path.join(dir, "22222222-2222-4222-8222-222222222222.csv.part");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(abandoned, Buffer.alloc(1024 * 1024));

    await assert.rejects(limited.store(owner, key, streamOf("a,b")), StorageQuotaError);
    assert.deepEqual(fs.readdirSync(dir), [path.basename(abandoned)]);

    fs.utimesSync(abandoned, 0, 0);
    await limited.store(owner, key, streamOf("a,b"));
    assert.deepEqual(fs.readdirSync(dir), [`${key}.csv`]);
});

test("cleanupExpired keeps the partial file of an upload that is still running", async () => {
    const owner = "d".repeat(32);
    const partial = path.join(getCsvTempBaseDir(), owner, `${KEY_1}.csv.part`);
    const body = new PassThrough();
    body.write("a,b");
    const storage = new LocalCsvStorage();
    const stored = storage.store(owner, KEY_1, body);
    while (!fs.existsSync(partial)) await new Promise((resolve) => { setImmediate(resolve); });

    await storage.cleanupExpired(Date.now() + 60_000);
    assert.ok(fs.existsSync(partial));
    body.end();
    await stored;
    assert.equal(fs.readFileSync(partial.replace(".part", ""), "utf8"), "a,b");
});

test("cleanupExpired treats an uninitialized storage directory as empty", async () => {
    const originalRoot = process.env.CSV_LOCAL_TEMP_DIR;
    try {
        process.env.CSV_LOCAL_TEMP_DIR = path.join(tempRoot, "not-created");
        assert.equal(await new LocalCsvStorage().cleanupExpired(Date.now()), 0);
    } finally {
        if (originalRoot === undefined) delete process.env.CSV_LOCAL_TEMP_DIR;
        else process.env.CSV_LOCAL_TEMP_DIR = originalRoot;
    }
});

test("defaults to HTTPS serving only when the configured base URL is HTTPS", (t) => {
    const originalMode = process.env.CSV_LOCAL_LOAD_URI_MODE;
    const originalBaseUrl = process.env.CSV_SERVE_BASE_URL;
    const originalAuthUrl = process.env.AUTH_URL;
    const originalNextAuthUrl = process.env.NEXTAUTH_URL;
    let isDocker = false;
    t.mock.method(fs, "existsSync", (target: fs.PathLike) => target === "/.dockerenv" && isDocker);
    try {
        delete process.env.CSV_LOCAL_LOAD_URI_MODE;
        process.env.CSV_SERVE_BASE_URL = "https://browser.example.com";
        assert.equal(getLocalLoadUriMode(), "http");
        assert.equal(getLocalLoadUriScheme(), "https");

        process.env.CSV_SERVE_BASE_URL = "http://browser.example.com";
        assert.equal(getLocalLoadUriMode(), "file");
        assert.equal(getLocalLoadUriScheme(), "file");

        process.env.CSV_LOCAL_LOAD_URI_MODE = "http";
        assert.equal(getLocalLoadUriScheme(), "http");

        delete process.env.CSV_SERVE_BASE_URL;
        delete process.env.AUTH_URL;
        delete process.env.NEXTAUTH_URL;
        delete process.env.CSV_LOCAL_LOAD_URI_MODE;
        isDocker = false;
        assert.equal(getLocalLoadUriMode(), "file");
        assert.equal(getLocalLoadUriScheme(), "file");

        delete process.env.CSV_LOCAL_LOAD_URI_MODE;
        process.env.CSV_SERVE_BASE_URL = "https://browser.example.com";
        isDocker = true;
        assert.equal(getLocalLoadUriMode(), "file");
        assert.equal(getLocalLoadUriScheme(), "file");
    } finally {
        if (originalMode === undefined) delete process.env.CSV_LOCAL_LOAD_URI_MODE;
        else process.env.CSV_LOCAL_LOAD_URI_MODE = originalMode;
        if (originalBaseUrl === undefined) delete process.env.CSV_SERVE_BASE_URL;
        else process.env.CSV_SERVE_BASE_URL = originalBaseUrl;
        if (originalAuthUrl === undefined) delete process.env.AUTH_URL;
        else process.env.AUTH_URL = originalAuthUrl;
        if (originalNextAuthUrl === undefined) delete process.env.NEXTAUTH_URL;
        else process.env.NEXTAUTH_URL = originalNextAuthUrl;
    }
});

test("cleanupExpired preserves a file when its metadata becomes unavailable", async (t) => {
    const key = "33333333-3333-4333-8333-333333333333";
    const filePath = path.join(getCsvTempBaseDir(), OWNER_A, `${key}.csv`);
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, "retry\n");
    const old = Date.now() / 1000 - 3600;
    fs.utimesSync(filePath, old, old);
    t.mock.method(fs.promises, "stat", async () => { throw new Error("file is unavailable"); });

    assert.equal(await new LocalCsvStorage().cleanupExpired(Date.now()), 0);
    assert.equal(fs.existsSync(filePath), true);
});

test.after(() => {
    fs.rmSync(tempRoot, { recursive: true, force: true });
});
