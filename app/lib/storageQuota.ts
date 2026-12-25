import fs from "fs";
import path from "path";
import { Transform } from "stream";

/** Limits how much temporary files may use on this server, per user and in total. */

const MB = 1024 * 1024;

export class StorageQuotaError extends Error {
    readonly status: number;

    constructor(status: 413 | 507, message: string) {
        super(message);
        this.status = status;
    }
}

export interface StorageLimits {
    userBytes: number;
    totalBytes: number;
}

interface StoredFiles {
    total: number;
    byDirectory: Map<string, number>;
    byFile: Map<string, number>;
}

/** The bytes of all files under `base`. */
async function measure(base: string): Promise<StoredFiles> {
    const stored: StoredFiles = { total: 0, byDirectory: new Map(), byFile: new Map() };
    const missing = (error: NodeJS.ErrnoException) => {
        if (error.code !== "ENOENT") throw error;
    };
    const entries = await fs.promises.readdir(base, { recursive: true, withFileTypes: true }).catch(missing) ?? [];
    // Wait for all of them, also when one fails, so that the next measurement does not overlap.
    const results = await Promise.allSettled(entries.filter((entry) => entry.isFile()).map(async (entry) => {
        const file = path.join(entry.parentPath, entry.name);
        // A file may be deleted meanwhile, which only frees space.
        const size = (await fs.promises.stat(file).catch(missing))?.size ?? 0;
        stored.total += size;
        stored.byDirectory.set(entry.parentPath, (stored.byDirectory.get(entry.parentPath) ?? 0) + size);
        stored.byFile.set(file, size);
    }));
    const failed = results.find((result) => result.status === "rejected");
    if (failed) throw failed.reason;
    return stored;
}

type Upload = { owner: string; files: readonly string[]; bytes: number };

/**
 * The stored files are measured once, when an upload starts. The bytes accepted for uploads
 * that this process is still writing, or starts later, are added on top, whether they reached
 * the disk or not, so uploads that run at the same time cannot exceed the limits together.
 * Space freed during an upload counts from the next one.
 */
export class StorageQuota {
    private readonly uploads = new Set<Upload>();
    private lastMeasurement: Promise<unknown> = Promise.resolve();
    private nextMeasurement: Promise<StoredFiles> | null = null;
    /** Bytes accepted since no upload was running. */
    private readonly accepted = { total: 0, by: new Map<string, number>() };
    private readonly base: string;
    private readonly limits: StorageLimits;

    constructor(base: string, limits: StorageLimits) {
        this.base = base;
        this.limits = limits;
    }

    isWriting(file: string): boolean {
        return [...this.uploads].some((upload) => upload.files.includes(file));
    }

    /**
     * Measures the stored files, once at a time: uploads that start during a measurement share
     * the next one, so that many uploads and many files do not multiply.
     */
    private measure(): Promise<StoredFiles> {
        this.nextMeasurement ??= this.lastMeasurement.then(() => {
            this.nextMeasurement = null;
            const measurement = measure(this.base);
            this.lastMeasurement = measurement.catch(() => undefined);
            return measurement;
        });
        return this.nextMeasurement;
    }

    /**
     * Runs `write`, which writes `owner`'s upload through the given stream. The stream fails
     * with StorageQuotaError at a limit. `files` are all paths the upload has meanwhile, such as
     * a temporary one and the one it is renamed to.
     */
    async store<T>(owner: string, files: readonly string[], write: (meter: Transform) => Promise<T>): Promise<T> {
        const { accepted, uploads } = this;
        const { userBytes, totalBytes } = this.limits;
        const by = () => accepted.by.get(owner) ?? 0;
        const running = [...uploads];
        const sum = (list: Upload[]) => list.reduce((bytes, other) => bytes + other.bytes, 0);
        const baseUser = sum(running.filter((other) => other.owner === owner)) - by();
        const baseTotal = sum(running) - accepted.total;
        const upload = { owner, files, bytes: 0 };
        uploads.add(upload);
        // `accepted` counts these, even if they finish before the measurement does. An upload that
        // starts later writes nothing until then.
        const counted = [...uploads].flatMap((other) => other.files);
        try {
            const stored = await this.measure();
            const ownerDir = path.join(this.base, owner);
            const used = { user: stored.byDirectory.get(ownerDir) ?? 0, total: stored.total };
            counted.forEach((file) => {
                const size = stored.byFile.get(file) ?? 0;
                used.total -= size;
                if (path.dirname(file) === ownerDir) used.user -= size;
            });
            return await write(new Transform({
                transform: (chunk: Buffer, _encoding, callback) => {
                    if (used.user + baseUser + by() + chunk.length > userBytes) {
                        callback(new StorageQuotaError(413, `Your uploaded files may use up to ${Math.floor(userBytes / MB)} MB. Unused files are deleted automatically; try again later.`));
                    } else if (used.total + baseTotal + accepted.total + chunk.length > totalBytes) {
                        callback(new StorageQuotaError(507, "The server's storage for uploaded files is full. Try again later."));
                    } else {
                        upload.bytes += chunk.length;
                        accepted.total += chunk.length;
                        accepted.by.set(owner, by() + chunk.length);
                        callback(null, chunk);
                    }
                },
            }));
        } finally {
            uploads.delete(upload);
            if (uploads.size === 0) {
                accepted.total = 0;
                accepted.by.clear();
            }
        }
    }
}

/**
 * Whom an upload belongs to: a database user, not a login session. A session's ID is new on
 * every login, so a limit per session would start over with each one.
 */
export function uploadUserId(user: { username?: string; host: string; port: number }): string {
    return `${user.username || "default"}@${user.host.toLowerCase()}:${user.port}`;
}

/** A positive number of `unit`s from an environment variable, or the default. */
export function positiveEnv(name: string, fallback: number, unit = 1): number {
    const value = Number(process.env[name]);
    return (Number.isFinite(value) && value > 0 ? value : fallback) * unit;
}
