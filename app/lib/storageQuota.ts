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
    totalBytes?: number;
}

/** Bytes of all files in `<base>/<owner>/`, for one owner and for all of them. */
async function measure(base: string, owner: string): Promise<{ user: number; total: number }> {
    const usage = { user: 0, total: 0 };
    const entries = await fs.promises.readdir(base, { recursive: true, withFileTypes: true })
        .catch((error: NodeJS.ErrnoException) => {
            if (error.code === "ENOENT") return [];
            throw error;
        });
    const ownerDir = path.join(base, owner);
    await Promise.all(entries.filter((entry) => entry.isFile()).map(async (entry) => {
        // A file may be deleted meanwhile, which only frees space.
        const size = await fs.promises.stat(path.join(entry.parentPath, entry.name)).then((stat) => stat.size, () => 0);
        usage.total += size;
        if (entry.parentPath === ownerDir) usage.user += size;
    }));
    return usage;
}

/**
 * The files are measured once, when an upload starts. What this process has written since is
 * added on top, so uploads that run at the same time cannot exceed the limits together. Space
 * freed during an upload counts from the next one.
 */
export class StorageQuota {
    private written = 0;
    private readonly writtenBy = new Map<string, number>();
    private readonly base: string;
    private readonly limits: StorageLimits;

    constructor(base: string, limits: StorageLimits) {
        this.base = base;
        this.limits = limits;
    }

    private by(owner: string): number {
        return this.writtenBy.get(owner) ?? 0;
    }

    /** A stream that passes `owner`'s upload on, and fails with StorageQuotaError at a limit. */
    async meter(owner: string): Promise<Transform> {
        // Read before measuring: a chunk written meanwhile counts twice, never zero times.
        const writtenBefore = this.written;
        const writtenByBefore = this.by(owner);
        const used = await measure(this.base, owner);
        const { userBytes, totalBytes = Infinity } = this.limits;

        return new Transform({
            transform: (chunk: Buffer, _encoding, callback) => {
                this.written += chunk.length;
                this.writtenBy.set(owner, this.by(owner) + chunk.length);
                if (used.user + this.by(owner) - writtenByBefore > userBytes) {
                    callback(new StorageQuotaError(413, `Your uploaded files may use up to ${Math.floor(userBytes / MB)} MB. Unused files are deleted automatically; try again later.`));
                } else if (used.total + this.written - writtenBefore > totalBytes) {
                    callback(new StorageQuotaError(507, "The server's storage for uploaded files is full. Try again later."));
                } else {
                    callback(null, chunk);
                }
            },
        });
    }
}

/** A positive number of `unit`s from an environment variable, or the default. */
export function positiveEnv(name: string, fallback: number, unit = 1): number {
    const value = Number(process.env[name]);
    return (Number.isFinite(value) && value > 0 ? value : fallback) * unit;
}
