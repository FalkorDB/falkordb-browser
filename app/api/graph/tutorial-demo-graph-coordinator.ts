import { z } from "zod";
import {
    acquireTutorialDemoGraphLocks,
    TutorialDemoGraphLockUnavailableError,
    type TutorialDemoGraphLockClient,
    type TutorialDemoGraphLockLease,
} from "./tutorial-demo-graph-lock.ts";
import { isTutorialDemoGraphName } from "../../../lib/tutorialDemoGraphs.ts";

const nodeSchema = z.object({
    host: z.string().min(1).regex(/^[^\s/@?#]+$/),
    port: z.number().int().min(1).max(65535),
    ca: z.string().min(1).optional(),
}).strict();

const coordinatorSchema = nodeSchema.extend({
    tls: z.boolean(),
    username: z.string().min(1),
    password: z.string().min(1),
    cert: z.string().min(1).optional(),
    key: z.string().min(1).optional(),
    nodes: z.array(nodeSchema).optional(),
}).strict().refine(
    entry => Boolean(entry.cert) === Boolean(entry.key)
        && (entry.tls || (!entry.ca && !entry.cert && !entry.key && !entry.nodes?.some(node => node.ca)))
        && new Set([entry, ...(entry.nodes ?? [])].map(node => JSON.stringify([node.host, node.port]))).size
            === 1 + (entry.nodes?.length ?? 0),
);

type Endpoint = { host: string; port: number; tls: boolean; ca?: string };
export type TutorialDemoGraphCoordinator = z.infer<typeof coordinatorSchema>;

export async function connectCoordinatorWithTimeout<T>(
    connect: () => Promise<T>,
    abort: () => void,
    timeoutMs = 5_000,
): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let timedOut = false;
    let aborted = false;
    const abortOnce = () => {
        if (aborted) return;
        aborted = true;
        abort();
    };
    const timeoutError = new Error("Tutorial demo graph coordinator connection timed out");
    const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
            timedOut = true;
            try {
                abortOnce();
            } catch (error) {
                reject(new AggregateError([timeoutError, error], "Failed to abort timed out coordinator connection"));
                return;
            }
            reject(timeoutError);
        }, timeoutMs);
    });
    try {
        return await Promise.race([connect(), timeout]);
    } catch (error) {
        if (!timedOut) {
            try {
                abortOnce();
            } catch (abortError) {
                throw new AggregateError([error, abortError], "Failed to abort coordinator connection");
            }
        }
        throw error;
    } finally {
        if (timer !== undefined) clearTimeout(timer);
    }
}

export async function createCoordinatorCommandClient(
    config: TutorialDemoGraphCoordinator,
    open: (config: TutorialDemoGraphCoordinator) => Promise<TutorialDemoGraphLockClient & { close(): Promise<void> }>,
): Promise<TutorialDemoGraphLockClient & { close(): Promise<void> }> {
    const nodes = [config, ...(config.nodes ?? []).map(node => ({
        ...config, ...node, ca: node.ca ?? config.ca,
    }))];
    const clients = new Map<string, TutorialDemoGraphLockClient & { close(): Promise<void> }>();
    let aborted = false;
    const assertActive = () => {
        if (aborted) throw new TutorialDemoGraphLockUnavailableError("Tutorial graph coordinator connection was aborted");
    };
    const key = (node: { host: string; port: number }) => JSON.stringify([node.host, node.port]);
    const first = await open(config);
    clients.set(key(config), first);

    return {
        connection: Promise.resolve({
            async sendCommand(args: string[]) {
                let current = config;
                let asking = false;
                for (let redirects = 0; redirects <= 8; redirects += 1) {
                    assertActive();
                    let client = clients.get(key(current));
                    if (!client) {
                        try {
                            client = await open(current);
                        } catch {
                            throw new TutorialDemoGraphLockUnavailableError("Failed to connect to an allowlisted coordinator node");
                        }
                        if (aborted) {
                            client.abort?.();
                            await client.close();
                            assertActive();
                        }
                        clients.set(key(current), client);
                    }
                    assertActive();
                    const connection = await client.connection;
                    assertActive();
                    try {
                        if (asking) {
                            const result = await connection.sendCommand(["ASKING"]);
                            assertActive();
                            if (result !== "OK") {
                                throw new TutorialDemoGraphLockUnavailableError("Unexpected ASKING response from coordinator");
                            }
                        }
                        return await connection.sendCommand(args);
                    } catch (error) {
                        if (error instanceof TutorialDemoGraphLockUnavailableError) throw error;
                        const redirect = error instanceof Error
                            ? /^(MOVED|ASK) (\d+) (.+):(\d+)$/.exec(error.message)
                            : null;
                        if (!redirect || Number(redirect[2]) > 16383) {
                            throw new TutorialDemoGraphLockUnavailableError("Tutorial graph coordinator command failed");
                        }
                        const host = redirect[3].replace(/^\[(.*)\]$/, "$1");
                        const target = nodes.find(node => node.host === host && node.port === Number(redirect[4]));
                        if (!target) throw new TutorialDemoGraphLockUnavailableError("Cluster redirect is not in the coordinator allowlist");
                        current = target;
                        asking = redirect[1] === "ASK";
                    }
                }
                throw new TutorialDemoGraphLockUnavailableError("Too many tutorial graph coordinator cluster redirects");
            },
        }),
        abort() {
            aborted = true;
            const errors: unknown[] = [];
            for (const client of clients.values()) {
                try {
                    client.abort?.();
                } catch (error) {
                    errors.push(error);
                }
            }
            if (errors.length) throw new AggregateError(errors, "Failed to abort tutorial graph coordinator connections");
        },
        async close() {
            let failed = false;
            for (const client of clients.values()) {
                try {
                    await client.close();
                } catch {
                    failed = true;
                }
            }
            if (failed) throw new TutorialDemoGraphLockUnavailableError("Failed to close tutorial graph coordinator connections");
        },
    };
}

export async function withTutorialDemoGraphLocks<T>(
    client: TutorialDemoGraphLockClient,
    endpoint: Endpoint,
    graphNames: readonly string[],
    operation: (assertOwned: () => void) => Promise<T>,
): Promise<T> {
    if (!graphNames.some(isTutorialDemoGraphName)) return operation(() => {});
    const lease = await acquireCoordinatedTutorialDemoGraphLocks(client, endpoint, graphNames);
    try {
        lease.assertOwned();
        const result = await operation(() => lease.assertOwned());
        lease.assertOwned();
        return result;
    } finally {
        await lease.release();
    }
}

export function buildCoordinatorConnectionOptions(config: TutorialDemoGraphCoordinator) {
    const decode = (value: string) => Buffer.from(value, "base64").toString("utf8");
    const socket = config.tls
        ? {
            host: config.host,
            port: config.port,
            tls: true as const,
            rejectUnauthorized: true,
            ...(config.ca ? { ca: [decode(config.ca)] } : {}),
            ...(config.cert ? { cert: decode(config.cert) } : {}),
            ...(config.key ? { key: decode(config.key) } : {}),
        }
        : { host: config.host, port: config.port };
    return { socket, username: config.username, password: config.password };
}

export async function acquireCoordinatedTutorialDemoGraphLocks(
    client: TutorialDemoGraphLockClient,
    endpoint: Endpoint,
    graphNames: readonly string[],
    configuration: string | undefined = process.env.TUTORIAL_DEMO_GRAPH_COORDINATORS,
    connect: (config: TutorialDemoGraphCoordinator) => Promise<TutorialDemoGraphLockClient & { close(): Promise<void> }> =
        config => createCoordinatorCommandClient(config, async node => {
            const { createClient } = await import("@redis/client");
            const options = buildCoordinatorConnectionOptions(node);
            const redis = createClient({
                ...options,
                socket: { ...options.socket, connectTimeout: 5_000, reconnectStrategy: false },
            });
            redis.on("error", () => console.error("Tutorial demo graph coordinator connection error"));
            await connectCoordinatorWithTimeout(() => redis.connect(), () => redis.destroy());
            const abort = () => { if (redis.isOpen) redis.destroy(); };
            return { connection: Promise.resolve(redis), abort, async close() { abort(); } };
        }),
): Promise<TutorialDemoGraphLockLease> {
    if (!graphNames.some(isTutorialDemoGraphName)) {
        return { assertOwned() {}, async release() {} };
    }
    let config: TutorialDemoGraphCoordinator | undefined;
    try {
        config = resolveTutorialDemoGraphCoordinator(configuration, endpoint);
    } catch (error) {
        throw new TutorialDemoGraphLockUnavailableError("Invalid tutorial demo graph coordinator configuration", { cause: error });
    }
    if (!config) return acquireTutorialDemoGraphLocks(client, graphNames);
    if (config.tls && process.env.SKIP_SERVER_IDENTITY_CHECK === "true") {
        throw new TutorialDemoGraphLockUnavailableError(
            "Tutorial demo graph coordinator requires server identity verification",
        );
    }

    let coordinator: TutorialDemoGraphLockClient & { close(): Promise<void> };
    try {
        coordinator = await connect(config);
    } catch {
        throw new TutorialDemoGraphLockUnavailableError("Failed to connect to the tutorial demo graph lock service");
    }
    let lease: TutorialDemoGraphLockLease;
    try {
        lease = await acquireTutorialDemoGraphLocks(coordinator, graphNames);
    } catch (error) {
        try {
            await coordinator.close();
        } catch (closeError) {
            throw new TutorialDemoGraphLockUnavailableError("Failed to close the tutorial demo graph lock service", {
                cause: new AggregateError([error, closeError]),
            });
        }
        throw error;
    }
    return {
        assertOwned: () => lease.assertOwned(),
        async release() {
            let releaseError: unknown;
            try {
                await lease.release();
            } catch (error) {
                releaseError = error;
            }
            try {
                await coordinator.close();
            } catch (error) {
                throw new TutorialDemoGraphLockUnavailableError("Failed to close the tutorial demo graph lock service", {
                    cause: releaseError ? new AggregateError([releaseError, error]) : error,
                });
            }
            if (releaseError) throw releaseError;
        },
    };
}

export function resolveTutorialDemoGraphCoordinator(
    configuration: string | undefined,
    endpoint: Endpoint,
): TutorialDemoGraphCoordinator | undefined {
    if (!configuration) return undefined;

    let value: unknown;
    try {
        value = JSON.parse(configuration);
    } catch {
        throw new Error("Invalid tutorial demo graph coordinator configuration");
    }

    const parsed = z.array(coordinatorSchema).safeParse(value);
    if (!parsed.success) throw new Error("Invalid tutorial demo graph coordinator configuration");

    const seen = new Set<string>();
    let match: TutorialDemoGraphCoordinator | undefined;
    for (const entry of parsed.data) {
        const identity = JSON.stringify([entry.host, entry.port, entry.tls, entry.ca ?? null]);
        if (seen.has(identity)) throw new Error("Duplicate tutorial demo graph coordinator endpoint");
        seen.add(identity);
        if (entry.host === endpoint.host && entry.port === endpoint.port
            && entry.tls === endpoint.tls && entry.ca === endpoint.ca) {
            match = entry;
        }
    }
    return match;
}
