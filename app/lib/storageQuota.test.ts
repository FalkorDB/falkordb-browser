import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Readable, type Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createWriteStream } from "node:fs";
import test, { type TestContext } from "node:test";
import { StorageQuota, StorageQuotaError, positiveEnv, uploadUserId, type StorageLimits } from "./storageQuota.ts";

async function storage(t: TestContext, limits: Partial<StorageLimits> = {}) {
    const base = await fs.mkdtemp(path.join(os.tmpdir(), "quota-test-"));
    t.after(() => fs.rm(base, { recursive: true }));
    const quota = new StorageQuota(base, { userBytes: 10, totalBytes: 100, ...limits });
    const upload = async (owner: string, name: string, bytes: number) => {
        const file = path.join(base, owner, name);
        await fs.mkdir(path.dirname(file), { recursive: true });
        await quota.store(owner, [file], (meter) => pipeline(Readable.from([Buffer.alloc(bytes)]), meter, createWriteStream(file)));
    };
    /** An upload whose accepted bytes are not on the disk, as with a slow disk. */
    const start = async (owner: string, name: string) => {
        const started = Promise.withResolvers<Transform>();
        const finished = Promise.withResolvers<void>();
        const done = quota.store(owner, [path.join(base, owner, name)], (meter) => {
            started.resolve(meter);
            return finished.promise;
        });
        const meter = await started.promise;
        const send = (bytes: number) => new Promise<Error | null | undefined>((resolve) => {
            meter.once("error", () => {});
            meter.write(Buffer.alloc(bytes), resolve);
        });
        return { send, finish: () => { finished.resolve(); return done; } };
    };
    return { base, quota, upload, start };
}

const refusedWith = (status: number) => (error: unknown) => error instanceof StorageQuotaError && error.status === status;

test("a user may fill their own limit but not exceed it, and deleting a file frees space", async (t) => {
    const { base, upload } = await storage(t);
    await upload("ann", "1", 6);
    await upload("ann", "2", 4);
    await assert.rejects(upload("ann", "3", 1), refusedWith(413));
    await upload("bob", "1", 10);

    await fs.rm(path.join(base, "ann", "1"));
    await upload("ann", "4", 6);
});

test("all users together may not exceed the total", async (t) => {
    const { upload } = await storage(t, { totalBytes: 15 });
    await upload("ann", "1", 10);
    await assert.rejects(upload("bob", "1", 6), refusedWith(507));
});

test("uploads that run at the same time share the limit, also before their bytes reach the disk", async (t) => {
    const { start } = await storage(t);
    const first = await start("ann", "1");
    assert.ok(!await first.send(6));
    const second = await start("ann", "2");
    const other = await start("bob", "1");
    assert.ok(refusedWith(413)(await second.send(5)));
    assert.ok(!await other.send(10));
    assert.ok(!await first.send(4));
    await Promise.all([first.finish(), second.finish(), other.finish()]);
});

test("a refused chunk does not use up the limit", async (t) => {
    const { start } = await storage(t);
    const [first, second] = [await start("ann", "1"), await start("ann", "2")];
    assert.ok(refusedWith(413)(await first.send(11)));
    assert.ok(!await second.send(10));
    await Promise.all([first.finish(), second.finish()]);
});

test("a running upload's file is not counted a second time", async (t) => {
    const { base, start } = await storage(t);
    const first = await start("ann", "1");
    await first.send(5);
    await fs.mkdir(path.join(base, "ann"));
    await fs.writeFile(path.join(base, "ann", "1"), Buffer.alloc(5));
    const second = await start("ann", "2");
    assert.ok(!await second.send(5));
    await Promise.all([first.finish(), second.finish()]);
});

test("an upload that finishes while another one is measured counts once", async (t) => {
    const { base, quota } = await storage(t);
    const dir = path.join(base, "ann");
    await fs.mkdir(dir);
    const store = (name: string, bytes: number, beforeRename?: () => Promise<void>) => {
        const [part, file] = [path.join(dir, `${name}.part`), path.join(dir, name)];
        return quota.store("ann", [part, file], async (meter) => {
            await pipeline(Readable.from([Buffer.alloc(bytes)]), meter, createWriteStream(part));
            await beforeRename?.();
            await fs.rename(part, file);
        });
    };
    const written = Promise.withResolvers<void>();
    const rename = Promise.withResolvers<void>();
    const running = store("1", 4, () => { written.resolve(); return rename.promise; });
    await written.promise;

    const { readdir } = fs;
    const measured = t.mock.method(fs, "readdir", async (...args: Parameters<typeof readdir>) => {
        measured.mock.restore();
        rename.resolve();
        await running;
        return readdir(...args);
    });
    await store("2", 6);
    assert.deepEqual((await fs.readdir(dir)).sort(), ["1", "2"]);
    await assert.rejects(store("3", 1), refusedWith(413));
});

test("uploads that start during a measurement share the next one, and a failed one does not stop later uploads", async (t) => {
    const { base, quota, upload } = await storage(t);
    await upload("bob", "old", 5);
    const { readdir } = fs;
    // The first and the third measurement wait, so that other uploads start meanwhile.
    const started = [1, 3].map(() => Promise.withResolvers<void>());
    const release = [1, 3].map(() => Promise.withResolvers<void>());
    let measurements = 0;
    t.mock.method(fs, "readdir", async (...args: Parameters<typeof readdir>) => {
        measurements += 1;
        if (measurements === 2) throw Object.assign(new Error("denied"), { code: "EACCES" });
        const held = [1, 3].indexOf(measurements);
        if (held >= 0) {
            started[held].resolve();
            await release[held].promise;
        }
        return readdir(...args);
    });
    const store = (name: string) => quota.store("ann", [path.join(base, "ann", name)], async () => name);
    const first = store("first");
    await started[0].promise;
    const others = Promise.allSettled(Array.from({ length: 20 }, (_, index) => store(`other-${index}`)));
    release[0].resolve();
    assert.equal(await first, "first");
    for (const result of await others) assert.equal(result.status, "rejected");
    assert.equal(measurements, 2);

    // Together again: the limits hold for uploads that share a measurement.
    await fs.mkdir(path.join(base, "cat"));
    const write = (owner: string, name: string, bytes: number) => {
        const file = path.join(base, owner, name);
        return quota.store(owner, [file], (meter) => pipeline(Readable.from([Buffer.alloc(bytes)]), meter, createWriteStream(file)));
    };
    const third = store("third");
    await started[1].promise;
    const together = Promise.allSettled([write("bob", "1", 3), write("bob", "2", 3), write("cat", "1", 10)]);
    release[1].resolve();
    await third;
    const results = await together;
    assert.deepEqual(results.map(({ status }) => status).sort(), ["fulfilled", "fulfilled", "rejected"]);
    assert.equal(measurements, 4);
    assert.equal((await fs.stat(path.join(base, "cat", "1"))).size, 10);
});

test("a file deleted while it is measured counts as free, and an unreadable directory fails", async (t) => {
    const { upload } = await storage(t);
    await upload("ann", "1", 10);
    const stat = t.mock.method(fs, "stat", async () => { throw Object.assign(new Error("gone"), { code: "ENOENT" }); });
    await upload("ann", "2", 10);
    assert.equal(stat.mock.callCount(), 1);
    stat.mock.restore();

    const unreadable = t.mock.method(fs, "stat", async () => { throw Object.assign(new Error("broken"), { code: "EIO" }); });
    await assert.rejects(upload("ann", "3", 1), /broken/);
    unreadable.mock.restore();

    t.mock.method(fs, "readdir", async () => { throw Object.assign(new Error("denied"), { code: "EACCES" }); });
    await assert.rejects(upload("ann", "3", 1), /denied/);
});

test("a failed measurement reads its other files to the end before the next one starts", async (t) => {
    const { base, quota, upload } = await storage(t);
    await upload("ann", "broken", 1);
    await upload("ann", "slow", 1);
    const { readdir, stat } = fs;
    const reading = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const failing = t.mock.method(fs, "stat", async (...args: Parameters<typeof stat>) => {
        if (String(args[0]).endsWith("broken")) throw Object.assign(new Error("broken"), { code: "EIO" });
        reading.resolve();
        await release.promise;
        return stat(...args);
    });
    const measured = t.mock.method(fs, "readdir", (...args: Parameters<typeof readdir>) => readdir(...args));
    const store = (name: string) => quota.store("ann", [path.join(base, "ann", name)], async () => name);
    const first = assert.rejects(store("1"), /broken/);
    await reading.promise;
    const next = assert.rejects(store("2"), /broken/);
    await new Promise((resolve) => { setImmediate(resolve); });
    assert.equal(measured.mock.callCount(), 1);
    release.resolve();
    await Promise.all([first, next]);
    assert.equal(measured.mock.callCount(), 2);
    failing.mock.restore();
    assert.equal(await store("3"), "3");
});

test("nothing is used before the first upload", async (t) => {
    const { base } = await storage(t);
    const quota = new StorageQuota(path.join(base, "missing"), { userBytes: 1, totalBytes: 1 });
    assert.equal(await quota.store("ann", ["file"], async () => "stored"), "stored");
});

test("uploads belong to a database user, whatever the login", () => {
    assert.equal(uploadUserId({ username: "ann", host: "DB.example", port: 6379 }), "ann@db.example:6379");
    assert.equal(uploadUserId({ host: "db.example", port: 6379 }), "default@db.example:6379");
});

test("a setting that is not a positive number uses the default", (t) => {
    t.after(() => { delete process.env.QUOTA_TEST; });
    assert.equal(positiveEnv("QUOTA_TEST", 5, 2), 10);
    for (const [value, expected] of [["7", 14], ["0", 10], ["-1", 10], ["many", 10], ["", 10]] as const) {
        process.env.QUOTA_TEST = value;
        assert.equal(positiveEnv("QUOTA_TEST", 5, 2), expected, value);
    }
});
