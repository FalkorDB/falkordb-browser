import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer, type AddressInfo } from "node:net";
import test from "node:test";
import {
    acquireCoordinatedTutorialDemoGraphLocks,
    buildCoordinatorConnectionOptions,
    connectCoordinatorWithTimeout,
    createCoordinatorCommandClient,
    resolveTutorialDemoGraphCoordinator,
    withTutorialDemoGraphLocks,
} from "./tutorial-demo-graph-coordinator.ts";
import { TutorialDemoGraphLockUnavailableError } from "./tutorial-demo-graph-lock.ts";

const endpoint = { host: "database.example", port: 6379, tls: true, ca: "Y2E=" };
const coordinator = { ...endpoint, username: "lock-user", password: "lock-password" };

type SocketOverrides = { url?: string; socket: { host: string; port: number; reconnectStrategy: unknown } };

/** A user client whose lock connections answer with `handle`; the user's own connection must stay unused. */
function userClient(handle: (args: string[], node: string) => unknown, socket: object = { host: "user.example", port: 6379 }) {
    const opened: SocketOverrides[] = [];
    let destroyed = 0;
    const client = {
        connection: Promise.resolve({
            options: { url: "redis://user:secret@user.example:6379", socket },
            sendCommand() { throw new Error("lock command sent on the user's own connection"); },
            duplicate(overrides: object) {
                const options = overrides as SocketOverrides;
                opened.push(options);
                return {
                    isOpen: true,
                    on() {},
                    async connect() {},
                    destroy() { destroyed += 1; },
                    async sendCommand(args: string[]) { return handle(args, options.socket.host); },
                };
            },
        }),
    };
    return { client, opened, destroyed: () => destroyed };
}
const granted = (args: string[]) => args[0] === "SET" ? "OK" : 1;
const unusedUser = userClient(() => { throw new Error("unexpected user command"); }).client;

test("locks on a connection of its own opened from the user's, and closes it", async () => {
    const commands: string[][] = [];
    const { client, opened, destroyed } = userClient(args => { commands.push(args); return granted(args); });
    assert.equal(await withTutorialDemoGraphLocks(client, endpoint, ["tutorial-social-demo-a1"], async () => "ran"), "ran");
    assert.deepEqual(commands.map(([name]) => name), ["SET", "EVAL", "EVAL"]);
    assert.equal(opened.length, 1);
    assert.equal(opened[0].url, undefined);
    assert.deepEqual(opened[0].socket, { host: "user.example", port: 6379, connectTimeout: 5_000, reconnectStrategy: false });
    assert.equal(destroyed(), 1);
});

test("follows a cluster redirect with the user's connection settings", async () => {
    const calls: string[] = [];
    const { client, opened, destroyed } = userClient((args, node) => {
        calls.push(`${node}:${args[0]}`);
        if (node === "user.example") throw new Error("MOVED 123 owner.example:7000");
        return granted(args);
    }, { host: "user.example", port: 6379, tls: true });
    await withTutorialDemoGraphLocks(client, endpoint, ["tutorial-social-demo-a1"], async () => undefined);
    assert.deepEqual(calls.slice(0, 2), ["user.example:SET", "owner.example:SET"]);
    assert.equal(opened.length, 2);
    assert.deepEqual(opened[1].socket, {
        host: "owner.example", port: 7000, tls: true, connectTimeout: 5_000, reconnectStrategy: false,
    });
    assert.equal(destroyed(), 2);
});

test("names the server's refusal without its message", async () => {
    const { client } = userClient(() => { throw new Error("NOPERM User secret-name has no permissions to run the 'set' command"); });
    await assert.rejects(
        withTutorialDemoGraphLocks(client, endpoint, ["tutorial-social-demo-a1"], async () => undefined),
        (error: unknown) => error instanceof TutorialDemoGraphLockUnavailableError
            && error.message.includes("(NOPERM)") && !error.message.includes("secret-name"),
    );
    const refused = { connection: Promise.reject(Object.assign(new Error("connect failed"), { code: "ECONNREFUSED" })) };
    await assert.rejects(
        withTutorialDemoGraphLocks(refused, endpoint, ["tutorial-social-demo-a1"], async () => undefined),
        /\(ECONNREFUSED\)/,
    );
});

test("keeps the operation's own outcome when the lock cannot be released", async t => {
    const logged = t.mock.method(console, "error", () => {});
    const { client } = userClient(args => {
        if (args[0] === "EVAL" && args[1].includes("DEL")) throw new Error("Socket closed unexpectedly");
        return granted(args);
    });
    assert.equal(await withTutorialDemoGraphLocks(client, endpoint, ["tutorial-social-demo-a1"], async () => "applied"), "applied");
    await assert.rejects(withTutorialDemoGraphLocks(client, endpoint, ["tutorial-social-demo-a1"],
        async () => { throw new Error("syntax error"); }), /syntax error/);
    assert.equal(logged.mock.callCount(), 2);
});

test("selects only the coordinator for the exact endpoint and TLS trust identity", () => {
    const config = JSON.stringify([coordinator]);
    assert.deepEqual(resolveTutorialDemoGraphCoordinator(config, endpoint), coordinator);
    for (const other of [
        { ...endpoint, host: "other.example" },
        { ...endpoint, port: 6380 },
        { ...endpoint, tls: false },
        { ...endpoint, ca: "b3RoZXI=" },
        { ...endpoint, ca: undefined },
    ]) {
        assert.equal(resolveTutorialDemoGraphCoordinator(config, other), undefined);
    }
});

test("does not select a coordinator when none is configured", () => {
    assert.equal(resolveTutorialDemoGraphCoordinator(undefined, endpoint), undefined);
    assert.equal(resolveTutorialDemoGraphCoordinator("[]", endpoint), undefined);
});

test("builds a TLS-verified connection using the coordinator's own credentials", () => {
    assert.deepEqual(buildCoordinatorConnectionOptions({
        ...coordinator, cert: "Y2VydA==", key: "a2V5",
    }), {
        socket: { host: "database.example", port: 6379, tls: true, rejectUnauthorized: true, ca: ["ca"], cert: "cert", key: "key" },
        username: "lock-user",
        password: "lock-password",
    });
    assert.deepEqual(buildCoordinatorConnectionOptions({
        host: "database.example", port: 6379, tls: false, username: "lock-user", password: "lock-password",
    }), {
        socket: { host: "database.example", port: 6379 },
        username: "lock-user",
        password: "lock-password",
    });
});

test("rejects malformed, ambiguous or incomplete coordinator configuration without exposing credentials", () => {
    const invalid = [
        "{",
        "{}",
        JSON.stringify([coordinator, coordinator]),
        JSON.stringify([{ ...coordinator, port: 0 }]),
        JSON.stringify([{ ...coordinator, password: "" }]),
        JSON.stringify([{ ...coordinator, cert: "Y2VydA==" }]),
        JSON.stringify([{ ...coordinator, tls: false }]),
    ];
    for (const config of invalid) {
        assert.throws(
            () => resolveTutorialDemoGraphCoordinator(config, endpoint),
            (error: unknown) => error instanceof Error && !error.message.includes("lock-password"),
        );
    }
});

test("uses and closes the matched coordinator while leaving the user connection untouched", async () => {
    const userCommands: string[][] = [];
    const coordinatorCommands: string[][] = [];
    let closed = 0;
    const makeClient = (commands: string[][]) => ({
        connection: Promise.resolve({
            async sendCommand(args: string[]) {
                commands.push(args);
                return args[0] === "SET" ? "OK" : 1;
            },
        }),
    });
    const lease = await acquireCoordinatedTutorialDemoGraphLocks(
        userClient(args => { userCommands.push(args); return granted(args); }).client, endpoint, ["tutorial-social-demo-a1"], JSON.stringify([coordinator]),
        async config => {
            assert.deepEqual(config, coordinator);
            return { ...makeClient(coordinatorCommands), async close() { closed++; } };
        },
    );
    try {
        assert.deepEqual(userCommands, []);
        assert.equal(coordinatorCommands[0][0], "SET");
    } finally {
        await lease.release();
    }
    assert.equal(coordinatorCommands.at(-1)?.[0], "EVAL");
    assert.equal(closed, 1);
});

test("reads coordinator configuration from the environment by default", async () => {
    const previous = process.env.TUTORIAL_DEMO_GRAPH_COORDINATORS;
    process.env.TUTORIAL_DEMO_GRAPH_COORDINATORS = JSON.stringify([coordinator]);
    const client = {
        connection: Promise.resolve({ async sendCommand(args: string[]) { return args[0] === "SET" ? "OK" : 1; } }),
        async close() {},
    };
    let connected = false;
    try {
        const lease = await acquireCoordinatedTutorialDemoGraphLocks(
            unusedUser, endpoint, ["tutorial-social-demo-a1"], undefined,
            async () => { connected = true; return client; },
        );
        try {
            assert.equal(connected, true);
        } finally {
            await lease.release();
        }
    } finally {
        if (previous === undefined) delete process.env.TUTORIAL_DEMO_GRAPH_COORDINATORS;
        else process.env.TUTORIAL_DEMO_GRAPH_COORDINATORS = previous;
    }
});

test("uses the user's connection for an unmatched endpoint without sending coordinator credentials", async () => {
    const commands: string[][] = [];
    const user = userClient(args => { commands.push(args); return granted(args); }).client;
    const lease = await acquireCoordinatedTutorialDemoGraphLocks(
        user, { ...endpoint, host: "other.example" }, ["tutorial-social-demo-a1"], JSON.stringify([coordinator]),
        async () => { throw new Error("unexpected coordinator connection"); },
    );
    try {
        assert.equal(commands[0][0], "SET");
    } finally {
        await lease.release();
    }
});

test("closes the coordinator and fails closed if lock acquisition fails", async () => {
    let closed = 0;
    const client = { connection: Promise.resolve({ async sendCommand(): Promise<never> {
        throw new Error("access denied");
    } }) };
    await assert.rejects(acquireCoordinatedTutorialDemoGraphLocks(
        unusedUser, endpoint, ["tutorial-social-demo-a1"], JSON.stringify([coordinator]),
        async () => ({ ...client, async close() { closed++; } }),
    ), TutorialDemoGraphLockUnavailableError);
    assert.equal(closed, 1);
});

test("aborts and closes the dedicated coordinator when a lock command stalls", async t => {
    t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
    t.mock.method(performance, "now", () => Date.now());
    let aborted = 0;
    let closed = 0;
    const user = unusedUser;
    const result = acquireCoordinatedTutorialDemoGraphLocks(
        user, endpoint, ["tutorial-social-demo-a1"], JSON.stringify([coordinator]),
        async () => ({
            connection: Promise.resolve({ async sendCommand() { return new Promise(() => {}); } }),
            abort() { aborted++; },
            async close() { closed++; },
        }),
    );
    let settled = false;
    void result.then(() => { settled = true; }, () => { settled = true; });
    await new Promise<void>(resolve => setImmediate(resolve));
    t.mock.timers.tick(5_000);
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.equal(settled, true);
    await assert.rejects(result, TutorialDemoGraphLockUnavailableError);
    assert.equal(aborted, 1);
    assert.equal(closed, 1);
});

test("aborts a coordinator connection whose handshake exceeds the deadline", async t => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    let aborted = 0;
    let settled = false;
    const connection = connectCoordinatorWithTimeout(
        () => new Promise<never>(() => {}),
        () => { aborted += 1; },
    );
    void connection.then(() => { settled = true; }, () => { settled = true; });
    await new Promise<void>(resolve => setImmediate(resolve));
    t.mock.timers.tick(5_000);
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.equal(settled, true);
    await assert.rejects(connection, /connection timed out/);
    assert.equal(aborted, 1);
});

test("clears the coordinator handshake deadline after a successful connection", async t => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    let aborted = 0;
    assert.equal(await connectCoordinatorWithTimeout(async () => "connected", () => { aborted += 1; }), "connected");
    t.mock.timers.tick(5_000);
    assert.equal(aborted, 0);
});

test("aborts a coordinator connection that fails before its deadline", async () => {
    let aborted = 0;
    await assert.rejects(
        connectCoordinatorWithTimeout(async () => { throw new Error("handshake failed"); }, () => { aborted += 1; }),
        /handshake failed/,
    );
    assert.equal(aborted, 1);
});

test("preserves timeout and abort errors when timed-out connection cleanup fails", async t => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const cleanupError = new Error("destroy failed");
    const connection = connectCoordinatorWithTimeout(
        () => new Promise<never>(() => {}),
        () => { throw cleanupError; },
    );
    await new Promise<void>(resolve => setImmediate(resolve));
    t.mock.timers.tick(5_000);
    await assert.rejects(connection, (error: unknown) =>
        error instanceof AggregateError
        && error.errors[0] instanceof Error
        && error.errors[0].message.includes("connection timed out")
        && error.errors[1] === cleanupError,
    );
});

test("preserves connection and abort errors when failed connection cleanup fails", async () => {
    const connectionError = new Error("handshake failed");
    const cleanupError = new Error("destroy failed");
    await assert.rejects(
        connectCoordinatorWithTimeout(
            async () => { throw connectionError; },
            () => { throw cleanupError; },
        ),
        (error: unknown) => error instanceof AggregateError
            && error.errors[0] === connectionError
            && error.errors[1] === cleanupError,
    );
});

test("does not connect a coordinator for an ordinary graph", async () => {
    const client = unusedUser;
    const lease = await acquireCoordinatedTutorialDemoGraphLocks(
        client, endpoint, ["ordinary-graph"], "invalid configuration",
        async () => { throw new Error("unexpected coordinator connection"); },
    );
    try {
        lease.assertOwned();
    } finally {
        await lease.release();
    }
});

test("does not use a lock connection for an ordinary graph", async () => {
    const connection = Promise.reject(new Error("lock connection should not be used"));
    void connection.catch(() => {});
    const lease = await acquireCoordinatedTutorialDemoGraphLocks(
        { connection }, endpoint, ["ordinary-graph"],
    );
    lease.assertOwned();
    await lease.release();
});

test("fails closed when the coordinator connection or configuration is invalid", async () => {
    const client = unusedUser;
    const connect = async (): Promise<never> => { throw new Error("connection failed"); };
    await assert.rejects(acquireCoordinatedTutorialDemoGraphLocks(
        client, endpoint, ["tutorial-social-demo-a1"], JSON.stringify([coordinator]), connect,
    ), TutorialDemoGraphLockUnavailableError);
    await assert.rejects(acquireCoordinatedTutorialDemoGraphLocks(
        client, endpoint, ["tutorial-social-demo-a1"], "invalid configuration", connect,
    ), TutorialDemoGraphLockUnavailableError);
});

test("does not expose coordinator credentials when connecting fails", async () => {
    const client = unusedUser;
    await assert.rejects(acquireCoordinatedTutorialDemoGraphLocks(
        client, endpoint, ["tutorial-social-demo-a1"], JSON.stringify([coordinator]),
        async () => { throw new Error(`AUTH failed for ${coordinator.password}`); },
    ), (error: unknown) => {
        assert.ok(error instanceof TutorialDemoGraphLockUnavailableError);
        assert.equal(error.cause, undefined);
        assert.ok(!error.message.includes(coordinator.password));
        return true;
    });
});

test("refuses a TLS coordinator when the user connection skips server identity verification", async () => {
    const previous = process.env.SKIP_SERVER_IDENTITY_CHECK;
    process.env.SKIP_SERVER_IDENTITY_CHECK = "true";
    const client = unusedUser;
    try {
        await assert.rejects(acquireCoordinatedTutorialDemoGraphLocks(
            client, endpoint, ["tutorial-social-demo-a1"], JSON.stringify([coordinator]),
            async () => { throw new Error("coordinator must not receive credentials"); },
        ), (error: unknown) => error instanceof TutorialDemoGraphLockUnavailableError
            && /server identity verification/.test(error.message));
    } finally {
        if (previous === undefined) delete process.env.SKIP_SERVER_IDENTITY_CHECK;
        else process.env.SKIP_SERVER_IDENTITY_CHECK = previous;
    }
});

test("reports a coordinator close failure while acquiring, but only logs one after the operation", async t => {
    const logged = t.mock.method(console, "error", () => {});
    const makeClient = (failCommands: boolean) => ({
        connection: Promise.resolve({ async sendCommand(args: string[]) {
            if (failCommands) throw new Error("command failed");
            return args[0] === "SET" ? "OK" : 1;
        } }),
        async close(): Promise<never> { throw new Error("close failed"); },
    });
    const user = unusedUser;
    await assert.rejects(acquireCoordinatedTutorialDemoGraphLocks(
        user, endpoint, ["tutorial-social-demo-a1"], JSON.stringify([coordinator]),
        async () => makeClient(true),
    ), TutorialDemoGraphLockUnavailableError);
    const lease = await acquireCoordinatedTutorialDemoGraphLocks(
        user, endpoint, ["tutorial-social-demo-a1"], JSON.stringify([coordinator]),
        async () => makeClient(false),
    );
    await lease.release();
    assert.equal(logged.mock.callCount(), 1);
});

test("holds the tutorial lock around a graph operation and releases it after failure", async () => {
    const commands: string[] = [];
    const { client } = userClient(args => {
        commands.push(args[0] === "SET" ? "acquire" : args[1].includes("PEXPIRE") ? "renew" : "release");
        return granted(args);
    });
    await assert.rejects(withTutorialDemoGraphLocks(client, endpoint, ["tutorial-social-demo-a1"], async () => {
        commands.push("query");
        throw new Error("query failed");
    }), /query failed/);
    assert.deepEqual(commands, ["acquire", "renew", "query", "release"]);
});

test("does not use a lock connection for an ordinary graph operation", async () => {
    const client = unusedUser;
    const result = await withTutorialDemoGraphLocks(client, endpoint, ["ordinary-graph"], async () => "result");
    assert.equal(result, "result");
});

test("follows cluster redirects only to administrator-allowlisted nodes and closes all connections", async () => {
    const calls: string[] = [];
    const config = {
        ...coordinator,
        nodes: [{ host: "node.example", port: 6380, ca: "bm9kZS1jYQ==" }],
    };
    const client = await createCoordinatorCommandClient(config, async node => {
        calls.push(`connect:${node.host}:${node.ca}`);
        return {
            connection: Promise.resolve({ async sendCommand(args: string[]) {
                calls.push(`${node.host}:${args[0]}`);
                if (node.host === "database.example") throw new Error("MOVED 123 node.example:6380");
                return "OK";
            } }),
            async close() { calls.push(`close:${node.host}`); },
        };
    });
    const connection = await client.connection;
    try {
        assert.equal(await connection.sendCommand(["SET", "lock", "token"]), "OK");
    } finally {
        await client.close();
    }
    assert.deepEqual(calls, [
        "connect:database.example:Y2E=",
        "database.example:SET",
        "connect:node.example:bm9kZS1jYQ==",
        "node.example:SET",
        "close:database.example",
        "close:node.example",
    ]);
});

test("never connects to an unallowlisted cluster redirect", async () => {
    const connected: string[] = [];
    const client = await createCoordinatorCommandClient(coordinator, async node => {
        connected.push(node.host);
        return {
            connection: Promise.resolve({ async sendCommand(): Promise<never> {
                throw new Error("MOVED 123 attacker.example:6380");
            } }),
            async close() {},
        };
    });
    try {
        await assert.rejects((await client.connection).sendCommand(["SET", "lock", "token"]), /allowlist/);
        assert.deepEqual(connected, ["database.example"]);
    } finally {
        await client.close();
    }
});

test("sends ASKING before an ask redirect to an allowlisted node", async () => {
    const calls: string[] = [];
    const config = { ...coordinator, nodes: [{ host: "node.example", port: 6380 }] };
    const client = await createCoordinatorCommandClient(config, async node => ({
        connection: Promise.resolve({ async sendCommand(args: string[]) {
            calls.push(`${node.host}:${args[0]}`);
            if (node.host === "database.example") throw new Error("ASK 123 node.example:6380");
            return "OK";
        } }),
        async close() {},
    }));
    try {
        assert.equal(await (await client.connection).sendCommand(["SET", "lock", "token"]), "OK");
        assert.deepEqual(calls, ["database.example:SET", "node.example:ASKING", "node.example:SET"]);
    } finally {
        await client.close();
    }
});

test("aborting a redirected command closes coordinator nodes and prevents a late ASKING reply from sending the command", async () => {
    let resolveAsking!: (result: string) => void;
    const asking = new Promise<string>(resolve => { resolveAsking = resolve; });
    const calls: string[] = [];
    const config = { ...coordinator, nodes: [{ host: "node.example", port: 6380 }] };
    const client = await createCoordinatorCommandClient(config, async node => ({
        connection: Promise.resolve({ async sendCommand(args: string[]) {
            calls.push(`${node.host}:${args[0]}`);
            if (node.host === "database.example") throw new Error("ASK 123 node.example:6380");
            return args[0] === "ASKING" ? asking : "OK";
        } }),
        abort() { calls.push(`abort:${node.host}`); },
        async close() {},
    }));
    const pending = (await client.connection).sendCommand(["SET", "lock", "token"]);
    await new Promise<void>(resolve => setImmediate(resolve));
    client.abort?.();
    resolveAsking("OK");
    await assert.rejects(pending, TutorialDemoGraphLockUnavailableError);
    assert.deepEqual(calls, [
        "database.example:SET", "node.example:ASKING",
        "abort:database.example", "abort:node.example",
    ]);
    await client.close();
});

test("a redirect received after coordinator abort does not open another connection", async () => {
    let rejectCommand!: (error: Error) => void;
    const command = new Promise<never>((_, reject) => { rejectCommand = reject; });
    const connected: string[] = [];
    const client = await createCoordinatorCommandClient({
        ...coordinator, nodes: [{ host: "node.example", port: 6380 }],
    }, async node => {
        connected.push(node.host);
        return {
            connection: Promise.resolve({ async sendCommand() { return command; } }),
            abort() {},
            async close() {},
        };
    });
    const pending = (await client.connection).sendCommand(["SET", "lock", "token"]);
    await new Promise<void>(resolve => setImmediate(resolve));
    client.abort?.();
    rejectCommand(new Error("MOVED 123 node.example:6380"));
    await assert.rejects(pending, TutorialDemoGraphLockUnavailableError);
    assert.deepEqual(connected, ["database.example"]);
    await client.close();
});

test("never issues the redirected command if ASKING does not succeed", async () => {
    const calls: string[] = [];
    const config = { ...coordinator, nodes: [{ host: "node.example", port: 6380 }] };
    const client = await createCoordinatorCommandClient(config, async node => ({
        connection: Promise.resolve({ async sendCommand(args: string[]) {
            calls.push(`${node.host}:${args[0]}`);
            if (node.host === "database.example") throw new Error("ASK 123 node.example:6380");
            return 0;
        } }),
        async close() {},
    }));
    try {
        await assert.rejects((await client.connection).sendCommand(["SET", "lock", "token"]), /ASKING/);
        assert.deepEqual(calls, ["database.example:SET", "node.example:ASKING"]);
    } finally {
        await client.close();
    }
});

test("does not expose credentials in coordinator command or redirected connection errors", async () => {
    for (const redirect of [false, true]) {
        const client = await createCoordinatorCommandClient({
            ...coordinator, nodes: [{ host: "node.example", port: 6380 }],
        }, async node => {
            if (node.host === "node.example") throw new Error(`AUTH ${coordinator.password}`);
            return {
                connection: Promise.resolve({ async sendCommand(): Promise<never> {
                    throw new Error(redirect ? "MOVED 123 node.example:6380" : `AUTH ${coordinator.password}`);
                } }),
                async close() {},
            };
        });
        try {
            await assert.rejects((await client.connection).sendCommand(["SET", "lock", "token"]),
                (error: unknown) => error instanceof Error && !error.message.includes(coordinator.password));
        } finally {
            await client.close();
        }
    }
});

test("closes a redirected connection that finishes opening after the lock was aborted", async () => {
    const cluster = { ...coordinator, nodes: [{ host: "node.example", port: 7000 }] };
    let finishOpening = () => {};
    const events: string[] = [];
    const client = await createCoordinatorCommandClient(cluster, async node => {
        if (node.host === "node.example") await new Promise<void>(resolve => { finishOpening = resolve; });
        return {
            connection: Promise.resolve({ async sendCommand() {
                events.push(`${node.host} command`);
                throw new Error("MOVED 123 node.example:7000");
            } }),
            abort() { events.push(`${node.host} abort`); },
            async close() { events.push(`${node.host} close`); },
        };
    });
    const command = (await client.connection).sendCommand(["SET"]);
    await new Promise<void>(resolve => setImmediate(resolve));
    client.abort?.();
    finishOpening();
    await assert.rejects(command, /connection was aborted/);
    assert.deepEqual(events, [
        "database.example command", "database.example abort", "node.example abort", "node.example close",
    ]);
});

test("gives up on nodes that keep redirecting to each other", async () => {
    const cluster = { ...coordinator, nodes: [{ host: "node.example", port: 7000 }] };
    let commands = 0;
    const client = await createCoordinatorCommandClient(cluster, async node => ({
        connection: Promise.resolve({ async sendCommand() {
            commands += 1;
            throw new Error(node.host === "node.example" ? "MOVED 123 database.example:6379" : "MOVED 123 node.example:7000");
        } }),
        async close() {},
    }));
    await assert.rejects((await client.connection).sendCommand(["SET"]), /Too many .* redirects/);
    assert.equal(commands, 9);
});

test("aborts and closes every node even when one of them fails to", async () => {
    const cluster = { ...coordinator, nodes: [{ host: "node.example", port: 7000 }] };
    const events: string[] = [];
    const client = await createCoordinatorCommandClient(cluster, async node => ({
        connection: Promise.resolve({ async sendCommand() {
            if (node.host !== "node.example") throw new Error("MOVED 123 node.example:7000");
            return "OK";
        } }),
        abort() { events.push(`abort ${node.host}`); if (node.host !== "node.example") throw new Error("abort failed"); },
        async close() { events.push(`close ${node.host}`); if (node.host !== "node.example") throw new Error("close failed"); },
    }));
    assert.equal(await (await client.connection).sendCommand(["SET"]), "OK");
    await assert.rejects(client.close(), /Failed to close/);
    assert.throws(() => client.abort?.(), AggregateError);
    assert.deepEqual(events, [
        "close database.example", "close node.example", "abort database.example", "abort node.example",
    ]);
});

test("reports an unreachable coordinator without falling back to the user's connection", async () => {
    const server = createServer().listen(0, "127.0.0.1");
    await once(server, "listening");
    const { port } = server.address() as AddressInfo;
    server.close();
    await once(server, "close");
    const local = { host: "127.0.0.1", port, tls: false };
    await assert.rejects(acquireCoordinatedTutorialDemoGraphLocks(
        unusedUser, local, ["tutorial-social-demo-a1"],
        JSON.stringify([{ ...local, username: "lock-user", password: "lock-password" }]),
    ), (error: unknown) => error instanceof TutorialDemoGraphLockUnavailableError
        && error.message.includes("(ECONNREFUSED)") && !error.message.includes("lock-password"));
});
