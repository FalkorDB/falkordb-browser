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

export type TutorialDemoGraphCoordinator = z.infer<typeof coordinatorSchema>;
type Endpoint = { host: string; port: number; tls: boolean; ca?: string };
type Node = { host: string; port: number };
type LockConnection = TutorialDemoGraphLockClient & { close(): Promise<void> };
type RedisConnection = {
    isOpen: boolean;
    on(event: "error", listener: () => void): unknown;
    connect(): Promise<unknown>;
    destroy(): void;
    sendCommand(args: string[]): Promise<unknown>;
};
/** The part of the signed-in user's FalkorDB client that a lock connection is opened from. */
export type TutorialDemoGraphUserClient = {
    connection: Promise<{
        options?: { url?: string; socket?: object };
        duplicate(overrides: object): RedisConnection;
    }>;
};

// The server's error code (WRONGPASS, NOPERM) or Node's (ECONNREFUSED); the full message could carry credentials.
function errorCode(error: unknown): string {
    const { code, message } = error as Error & { code?: unknown };
    return typeof code === "string" ? code : /^[A-Z]+\b/.exec(message)?.[0] ?? "unknown error";
}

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
    open: (config: TutorialDemoGraphCoordinator) => Promise<LockConnection>,
): Promise<LockConnection> {
    const nodes = [config, ...(config.nodes ?? []).map(node => ({
        ...config, ...node, ca: node.ca ?? config.ca,
    }))];
    return createRedirectingClient(config, open, target =>
        nodes.find(node => node.host === target.host && node.port === target.port));
}

/** A lock client that follows cluster redirects to the nodes `resolveNode` accepts. */
async function createRedirectingClient<N extends Node>(
    config: N,
    open: (node: N) => Promise<LockConnection>,
    resolveNode: (target: Node) => N | undefined,
): Promise<LockConnection> {
    const clients = new Map<string, LockConnection>();
    let aborted = false;
    const assertActive = () => {
        if (aborted) throw new TutorialDemoGraphLockUnavailableError("Tutorial graph coordinator connection was aborted");
    };
    const key = (node: Node) => JSON.stringify([node.host, node.port]);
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
                        } catch (error) {
                            throw new TutorialDemoGraphLockUnavailableError(`Failed to connect to a redirected lock node (${errorCode(error)})`);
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
                            throw new TutorialDemoGraphLockUnavailableError(`Tutorial graph lock command failed (${errorCode(error)})`);
                        }
                        const host = redirect[3].replace(/^\[(.*)\]$/, "$1");
                        const target = resolveNode({ host, port: Number(redirect[4]) });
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

async function openLockConnection(redis: RedisConnection): Promise<LockConnection> {
    redis.on("error", () => console.error("Tutorial demo graph lock connection error"));
    await connectCoordinatorWithTimeout(() => redis.connect(), () => redis.destroy());
    const abort = () => { if (redis.isOpen) redis.destroy(); };
    return { connection: Promise.resolve(redis), abort, async close() { abort(); } };
}

/**
 * Opens a lock connection with the user's own credentials. It cannot be the user's connection itself:
 * the server answers nothing else on a connection while a graph query runs on it, so a long write would
 * block its own lease renewal. On a cluster it follows redirects, as the user's client does for queries.
 */
export async function connectUserLockClient(client: TutorialDemoGraphUserClient): Promise<LockConnection> {
    const user = await client.connection;
    // The URL is already merged into the socket options, and would override a redirected host and port.
    const { socket } = user.options ?? {};
    return createRedirectingClient<Node>(
        { host: "localhost", port: 6379, ...socket },
        ({ host, port }) => openLockConnection(user.duplicate({
            url: undefined,
            socket: { ...socket, host, port, connectTimeout: 5_000, reconnectStrategy: false },
        })),
        target => ({ host: target.host, port: target.port }),
    );
}

export async function withTutorialDemoGraphLocks<T>(
    client: TutorialDemoGraphUserClient,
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
    client: TutorialDemoGraphUserClient,
    endpoint: Endpoint,
    graphNames: readonly string[],
    configuration: string | undefined = process.env.TUTORIAL_DEMO_GRAPH_COORDINATORS,
    connect: (config: TutorialDemoGraphCoordinator) => Promise<LockConnection> =
        config => createCoordinatorCommandClient(config, async node => {
            const { createClient } = await import("@redis/client");
            const options = buildCoordinatorConnectionOptions(node);
            return openLockConnection(createClient({
                ...options,
                socket: { ...options.socket, connectTimeout: 5_000, reconnectStrategy: false },
            }));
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
    if (config?.tls && process.env.SKIP_SERVER_IDENTITY_CHECK === "true") {
        throw new TutorialDemoGraphLockUnavailableError(
            "Tutorial demo graph coordinator requires server identity verification",
        );
    }

    let coordinator: LockConnection;
    try {
        coordinator = config ? await connect(config) : await connectUserLockClient(client);
    } catch (error) {
        throw new TutorialDemoGraphLockUnavailableError(`Failed to connect to the tutorial demo graph lock service (${errorCode(error)})`);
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
            try {
                await lease.release();
            } finally {
                // The operation is over, so a connection that will not close must not replace its result.
                await coordinator.close().catch(error => console.error("Failed to close the tutorial demo graph lock service", error));
            }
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
