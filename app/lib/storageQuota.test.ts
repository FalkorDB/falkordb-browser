import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createWriteStream } from "node:fs";
import test, { type TestContext } from "node:test";
import { StorageQuota, StorageQuotaError, positiveEnv } from "./storageQuota.ts";

async function storage(t: TestContext) {
    const base = await fs.mkdtemp(path.join(os.tmpdir(), "quota-test-"));
    t.after(() => fs.rm(base, { recursive: true }));
    const upload = async (quota: StorageQuota, owner: string, name: string, bytes: number) => {
        await fs.mkdir(path.join(base, owner), { recursive: true });
        const meter = await quota.meter(owner);
        await pipeline(Readable.from([Buffer.alloc(bytes)]), meter, createWriteStream(path.join(base, owner, name)));
    };
    return { base, upload };
}

const refusedWith = (status: number) => (error: unknown) => error instanceof StorageQuotaError && error.status === status;

test("a user may fill their own limit but not exceed it, and deleting a file frees space", async (t) => {
    const { base, upload } = await storage(t);
    const quota = new StorageQuota(base, { userBytes: 10 });
    await upload(quota, "ann", "1", 6);
    await upload(quota, "ann", "2", 4);
    await assert.rejects(upload(quota, "ann", "3", 1), refusedWith(413));
    await upload(quota, "bob", "1", 10);

    await fs.rm(path.join(base, "ann", "1"));
    await upload(quota, "ann", "4", 6);
});

test("nothing is used before the first upload", async (t) => {
    const { base } = await storage(t);
    const meter = await new StorageQuota(path.join(base, "missing"), { userBytes: 1 }).meter("ann");
    meter.end(Buffer.alloc(1));
    assert.equal((await meter.toArray()).length, 1);
});

test("all users together may not exceed the total", async (t) => {
    const { base, upload } = await storage(t);
    const quota = new StorageQuota(base, { userBytes: 10, totalBytes: 15 });
    await upload(quota, "ann", "1", 10);
    await assert.rejects(upload(quota, "bob", "1", 6), refusedWith(507));
});

test("uploads that run at the same time share the limit", async (t) => {
    const { base } = await storage(t);
    const quota = new StorageQuota(base, { userBytes: 10 });
    const [first, second] = await Promise.all([quota.meter("ann"), quota.meter("ann")]);
    const failed = new Promise((resolve) => { second.once("error", resolve); });
    first.write(Buffer.alloc(6));
    second.write(Buffer.alloc(6));
    assert.ok(refusedWith(413)(await failed));
    first.destroy();
});

test("a file deleted while it is measured counts as free, and an unreadable directory fails", async (t) => {
    const { base, upload } = await storage(t);
    const quota = new StorageQuota(base, { userBytes: 10 });
    await upload(quota, "ann", "1", 10);
    const stat = t.mock.method(fs, "stat", async () => { throw new Error("gone"); });
    await quota.meter("ann");
    assert.equal(stat.mock.callCount(), 1);
    stat.mock.restore();

    t.mock.method(fs, "readdir", async () => { throw Object.assign(new Error("denied"), { code: "EACCES" }); });
    await assert.rejects(quota.meter("ann"), /denied/);
});

test("a setting that is not a positive number uses the default", (t) => {
    t.after(() => { delete process.env.QUOTA_TEST; });
    assert.equal(positiveEnv("QUOTA_TEST", 5, 2), 10);
    for (const [value, expected] of [["7", 14], ["0", 10], ["-1", 10], ["many", 10], ["", 10]] as const) {
        process.env.QUOTA_TEST = value;
        assert.equal(positiveEnv("QUOTA_TEST", 5, 2), expected, value);
    }
});
