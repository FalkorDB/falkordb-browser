import assert from "node:assert/strict";
import test, { after } from "node:test";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { fileURLToPath } from "node:url";
import { ErrorReply } from "@redis/client";
import { NextRequest, NextResponse } from "next/server.js";
import ts from "typescript";

type Role = "Admin" | "Read-Write" | "Read-Only";

type TokenRecord = {
    token_id: string;
    user_id: string;
    name: string;
    username: string;
    role: Role;
    host: string;
    port: number;
    tls?: boolean;
    ca?: string;
    cert?: string;
    encrypted_password: string;
    encrypted_key?: string;
    is_active?: boolean;
    expires_at?: number;
    kind?: string;
};

type FakeConnection = {
    ping(): Promise<void>;
    sendCommand(command: string[]): Promise<unknown>;
};

type FakeClient = {
    connection: Promise<FakeConnection>;
    on(event: string, listener: (error: Error) => void): void;
    errorListener?: (error: Error) => void;
    close(): Promise<void>;
    closeCount: number;
};

type StoredCredential = {
    tokenHash: string;
    tokenId: string;
    userId: string;
    name: string;
    username: string;
    role: Role;
    host: string;
    port: number;
    kind: string;
    password: string;
    tls?: boolean;
    ca?: string;
    cert?: string;
    key?: string;
    expiresAtUnix?: number;
};

type OptionsTestState = {
    provider?: {
        authorize(credentials?: Record<string, unknown>, request?: Request): Promise<unknown>;
    };
    clients: Array<{ options: unknown; client: FakeClient }>;
    tokens: TokenRecord[];
    credentials: StoredCredential[];
    deletedTokens: string[];
    headers: Headers;
    jwtToken: Record<string, unknown> | null;
    jwtPayload: Record<string, unknown>;
    /** What the fake server answers an admin's role probe with. */
    invalidAclRule: Error;
    /** What it answers a writer's with. */
    missingQuery: Error;
    commands: string[];
    aclError?: Error;
    commandError?: Error;
    pingError?: Error;
    connectError?: Error;
    passwordError?: Error;
    decryptError?: Error;
    tokenActive: boolean;
    storageError?: Error;
    fetchError?: Error;
    originTrusted: boolean;
    preconfigured?: Record<string, string>;
    preconfiguredError?: Error;
    sessionSecret?: string;
    uuidCounter: number;
};

declare global {
    var __optionsTest: OptionsTestState | undefined;
}

const optionsUrl = new URL("./options.ts", import.meta.url).href;
const providersModule = "data:text/javascript,export default (provider) => { globalThis.__optionsTest.provider = provider; return provider; };";
const nextAuthModule = "data:text/javascript,export class CredentialsSignin extends Error { constructor() { super('CredentialsSignin'); this.code = 'credentials'; } }";
const falkordbModule = "data:text/javascript,export class FalkorDB { static async connect(options) { const state = globalThis.__optionsTest; if (state.connectError) throw state.connectError; const client = { closeCount: 0, on(event, listener) { if (event === 'error') this.errorListener = listener; }, async close() { this.closeCount++; }, connection: Promise.resolve({ async ping() { if (state.pingError) throw state.pingError; }, async sendCommand(command) { state.commands.push(command[0]); if (command[0] === 'ACL') throw state.aclError ?? state.invalidAclRule; throw state.commandError ?? state.missingQuery; } }) }; state.clients.push({ options, client }); return client; } }";
const uuidModule = "data:text/javascript,export function v4() { return 'uuid-' + (++globalThis.__optionsTest.uuidCounter); }";
const jwtModule = "data:text/javascript,export async function getToken() { return globalThis.__optionsTest.jwtToken; }";
const storageModule = "data:text/javascript,export default { getStorage() { const state = globalThis.__optionsTest; return { async fetchTokensByUserId(id) { if (state.fetchError) throw state.fetchError; return state.tokens.filter((token) => token.user_id === id); }, async fetchTokenById(id) { if (state.fetchError) throw state.fetchError; return state.tokens.find((token) => token.token_id === id) ?? null; }, async deleteToken(id) { state.deletedTokens.push(id); return true; }, async cleanupExpiredTokens() {} }; } };";
const serverStateModule = "data:text/javascript,export function readServerState() { return 'stateful'; } export class NoConnectionCache extends Map {}";
const preconfiguredModule = "data:text/javascript,export function preconfiguredLoginCredentials() { const state = globalThis.__optionsTest; if (state.preconfiguredError) throw state.preconfiguredError; return state.preconfigured; } export function readPreconfiguredConnection() { return {}; } export function warnIfAutoConnectExposesCredentials() {}";
const utilsModule = "data:text/javascript,export function enableAutoNextAuthUrl() {} export function getCorsHeaders() { return {}; } export function isRequestOriginTrusted() { return globalThis.__optionsTest.originTrusted; } export function rejectUntrustedOrigin() { return Response.json({ message: 'Untrusted request origin' }, { status: 400 }); } export function shouldUseSecureCookies(request) { return new URL(request.url).protocol === 'https:'; }";
const tokenUtilsModule = "data:text/javascript,export async function isTokenActive() { return globalThis.__optionsTest.tokenActive; } export async function getPasswordFromTokenDB() { const state = globalThis.__optionsTest; if (state.passwordError) throw state.passwordError; return 'stored-password'; } export async function storeEncryptedCredential(value) { const state = globalThis.__optionsTest; if (state.storageError) throw state.storageError; state.credentials.push(value); } export function getAuthSecret() { return globalThis.__optionsTest.sessionSecret; }";
const headersModule = "data:text/javascript,export async function headers() { return globalThis.__optionsTest.headers; }";
const joseModule = "data:text/javascript,export async function jwtVerify() { return { payload: globalThis.__optionsTest.jwtPayload }; }";
const encryptionModule = "data:text/javascript,export function decrypt(value) { const error = globalThis.__optionsTest.decryptError; if (error) throw error; return value === 'empty' ? '' : 'decrypted:' + value; }";
const connectionBindingUrl = new URL("../../../../lib/connectionBinding.ts", import.meta.url).href;
const validateBodyUrl = new URL("../../validate-body.ts", import.meta.url).href;
const loginErrorsUrl = new URL("../../../../lib/login-errors.ts", import.meta.url).href;
const reauthenticationHandoffUrl = new URL("../../../../lib/reauthentication-handoff.ts", import.meta.url).href;
const connectionHostPolicyUrl = new URL("../../../../lib/connectionHostPolicy.ts", import.meta.url).href;

globalThis.__optionsTest = {
    invalidAclRule: new ErrorReply("ERR Error in ACL SETUSER modifier 'probe': Syntax error"),
    missingQuery: new ErrorReply("ERR wrong number of arguments for 'graph.query' command"),
    commands: [],
    clients: [],
    tokens: [],
    credentials: [],
    deletedTokens: [],
    headers: new Headers(),
    jwtToken: null,
    jwtPayload: {},
    originTrusted: true,
    sessionSecret: "test-secret",
    uuidCounter: 0,
    tokenActive: true,
};

const hooks = registerHooks({
    resolve(specifier, context, nextResolve) {
        if (context.parentURL === optionsUrl) {
            const modules: Record<string, string> = {
                "next-auth/providers/credentials": providersModule,
                "next-auth": nextAuthModule,
                falkordb: falkordbModule,
                uuid: uuidModule,
                "next-auth/jwt": jwtModule,
                "@/lib/token-storage/StorageFactory": storageModule,
                "@/lib/serverState": serverStateModule,
                "@/lib/preconfiguredConnection": preconfiguredModule,
                "../../utils": utilsModule,
                "../tokenUtils": tokenUtilsModule,
                "next/headers": headersModule,
                jose: joseModule,
                "../encryption": encryptionModule,
            };
            const source = modules[specifier];
            if (source) return { url: `data:text/javascript,${encodeURIComponent(source.slice("data:text/javascript,".length))}`, shortCircuit: true };
            if (specifier === "@/lib/connectionRole") return nextResolve(new URL("../../../../lib/connectionRole.ts", import.meta.url).href, context);
            if (specifier === "@/lib/connectionBinding") return nextResolve(connectionBindingUrl, context);
            if (specifier === "../../validate-body") return nextResolve(validateBodyUrl, context);
            if (specifier === "@/lib/login-errors") return nextResolve(loginErrorsUrl, context);
            if (specifier === "@/lib/reauthentication-handoff") return nextResolve(reauthenticationHandoffUrl, context);
            if (specifier === "@/lib/connectionHostPolicy") return nextResolve(connectionHostPolicyUrl, context);
            if (specifier === "next/server") return nextResolve("next/server.js", context);
        }
        return nextResolve(specifier, context);
    },
    load(url, context, nextLoad) {
        if (url === optionsUrl) {
            const source = ts.transpileModule(readFileSync(new URL(url), "utf8"), {
                fileName: fileURLToPath(url),
                compilerOptions: {
                    module: ts.ModuleKind.ESNext,
                    target: ts.ScriptTarget.ES2022,
                    inlineSourceMap: true,
                    inlineSources: true,
                },
            }).outputText;
            return { format: "module", source, shortCircuit: true };
        }
        return nextLoad(url, context);
    },
});

const options = await import("./options.ts");
const authOptions = options.default;

after(() => {
    delete globalThis.__optionsTest;
    hooks.deregister();
});

function state(): OptionsTestState {
    const current = globalThis.__optionsTest;
    assert.ok(current);
    return current;
}

function reset(): OptionsTestState {
    const current = state();
    current.clients.length = 0;
    current.commands.length = 0;
    current.tokens.length = 0;
    current.credentials.length = 0;
    current.deletedTokens.length = 0;
    current.headers = new Headers();
    current.jwtToken = null;
    current.jwtPayload = {};
    current.aclError = undefined;
    current.commandError = undefined;
    current.pingError = undefined;
    current.connectError = undefined;
    current.passwordError = undefined;
    current.decryptError = undefined;
    current.storageError = undefined;
    current.fetchError = undefined;
    current.originTrusted = true;
    current.preconfigured = undefined;
    current.preconfiguredError = undefined;
    current.sessionSecret = "test-secret";
    current.uuidCounter = 0;
    current.tokenActive = true;
    return current;
}

function connectionRecord(
    overrides: Partial<TokenRecord> = {},
): TokenRecord {
    return {
        token_id: "connection-1",
        user_id: "session-1",
        name: "connection:connection-1",
        username: "db-user",
        role: "Read-Only",
        host: "db.example",
        port: 6380,
        encrypted_password: "ciphertext",
        is_active: true,
        expires_at: -1,
        kind: "session",
        ...overrides,
    };
}

test("generates stable connection identities and timestamped UUIDs", (t) => {
    reset();
    t.mock.method(Date, "now", () => 1234);

    assert.equal(options.generateTimeUUID(), "1234-uuid-1");
    assert.equal(
        options.generateConsistentUserId("alice", "db.example", 6379),
        options.generateConsistentUserId("alice", "db.example", 6379),
    );
    assert.notEqual(
        options.generateConsistentUserId("", "db.example", 6379),
        options.generateConsistentUserId("alice", "db.example", 6379),
    );
});

test("newClient validates credentials before opening a client", async () => {
    const current = reset();

    await assert.rejects(options.newClient({
        cert: Buffer.from("client certificate").toString("base64"),
        tls: "true",
    }, "invalid"), /Client certificate and client key must be provided together/);
    assert.equal(current.clients.length, 0);
});

test("newClient enforces FALKORDB_ALLOWED_HOSTS before opening a client", async () => {
    const current = reset();
    const previous = process.env.FALKORDB_ALLOWED_HOSTS;
    process.env.FALKORDB_ALLOWED_HOSTS = "allowed.example:6379";
    try {
        // A host not on the list is refused, with the same message as an unreachable one,
        // and no connection is opened.
        await assert.rejects(
            options.newClient({ host: "internal.example", port: "6379" }, "blocked"),
            /Invalid credentials or connection failed/
        );
        // The URL form is checked too.
        await assert.rejects(
            options.newClient({ url: "falkor://169.254.169.254:6379" }, "blocked-url"),
            /Invalid credentials or connection failed/
        );
        assert.equal(current.clients.length, 0);

        // An allowlisted host connects.
        const result = await options.newClient({ host: "allowed.example", port: "6379" }, "allowed");
        assert.equal(result.role, "Admin");
        assert.equal(current.clients.length, 1);

        // A malformed allowlist fails closed: every connection is refused with the generic message.
        for (const value of ["allowed.example:99999", " , "]) {
            process.env.FALKORDB_ALLOWED_HOSTS = value;
            await assert.rejects(
                options.newClient({ host: "allowed.example", port: "6379" }, `misconfigured-${value}`),
                { message: "Invalid credentials or connection failed" }
            );
        }
        assert.equal(current.clients.length, 1);
    } finally {
        if (previous === undefined) delete process.env.FALKORDB_ALLOWED_HOSTS;
        else process.env.FALKORDB_ALLOWED_HOSTS = previous;
    }
});

test("newClient surfaces connection failures and non-NOPERM ACL failures", async () => {
    const current = reset();
    current.connectError = new Error("unavailable");
    await assert.rejects(options.newClient({}, "connect-failure"), /unavailable/);
    current.connectError = undefined;

    current.aclError = new Error("ACL service failed");
    await assert.rejects(options.newClient({}, "acl-failure"), /ACL service failed/);
});

test("newClient uses URL credentials and returns Admin when ACL inspection succeeds", async () => {
    const current = reset();

    const result = await options.newClient({
        url: "falkor://db.example:6380",
        host: "ignored.example",
        password: "secret",
    }, "url-client");

    assert.deepEqual(result, { role: "Admin", client: current.clients[0].client });
    assert.deepEqual(current.clients[0].options, { url: "falkor://db.example:6380" });
});

test("newClient decodes TLS material and detects read-only graph permissions", async () => {
    const current = reset();
    current.aclError = new ErrorReply("NOPERM no permissions to run acl|setuser");
    current.commandError = new ErrorReply("NOPERM no permissions to run graph.query");

    const result = await options.newClient({
        host: "secure.example",
        port: "6381",
        username: "reader",
        tls: "true",
        ca: Buffer.from("CA PEM").toString("base64"),
        cert: Buffer.from("CERT PEM").toString("base64"),
        key: Buffer.from("KEY PEM").toString("base64"),
    }, "tls-client");

    assert.equal(result.role, "Read-Only");
    assert.deepEqual(current.clients[0].options, {
        socket: {
            host: "secure.example",
            port: 6381,
            tls: true,
            ca: ["CA PEM"],
            cert: "CERT PEM",
            key: "KEY PEM",
        },
        password: undefined,
        username: "reader",
    });
});

test("newClient treats non-permission graph errors as Read-Write", async () => {
    const current = reset();
    current.aclError = new ErrorReply("NOPERM no permissions to run acl|setuser");
    current.commandError = new ErrorReply("ERR wrong number of arguments");

    const result = await options.newClient({}, "rw-client");

    assert.equal(result.role, "Read-Write");
});

test("newClient does not take write access for Admin when the ACL probe is denied", async () => {
    const current = reset();
    current.aclError = new ErrorReply("NOPERM no permissions to run acl|setuser");

    const result = await options.newClient({}, "not-admin");

    assert.equal(result.role, "Read-Write");
});

test("closeCachedConnection closes and removes only a cached client", async () => {
    const current = reset();
    await options.newClient({}, "cached-client");
    const client = current.clients[0].client;

    await options.closeCachedConnection("missing-client");
    assert.equal(client.closeCount, 0);
    await options.closeCachedConnection("cached-client");
    await options.closeCachedConnection("cached-client");
    assert.equal(client.closeCount, 1);
});

test("closeCachedConnection removes a cached client even when closing it fails", async (t) => {
    const warn = t.mock.method(console, "warn", () => {});
    const current = reset();
    await options.newClient({}, "failing-close");
    const client = current.clients[0].client;
    const closeError = new Error("socket already closed");
    client.close = async () => {
        client.closeCount += 1;
        throw closeError;
    };

    await options.closeCachedConnection("failing-close");
    await options.closeCachedConnection("failing-close");

    assert.equal(client.closeCount, 1);
    assert.deepEqual(warn.mock.calls.map((call) => call.arguments), [["Failed to close temporary authentication connection:", closeError]]);
});

test("a stale socket error does not close a replacement cached connection", async (t) => {
    t.mock.method(console, "error", () => {});
    const current = reset();
    await options.newClient({}, "shared-key");
    const staleClient = current.clients[0].client;
    await options.newClient({}, "shared-key");
    const replacementClient = current.clients[1].client;
    assert.ok(staleClient.errorListener);
    assert.ok(replacementClient.errorListener);

    staleClient.errorListener(new Error("stale socket"));
    assert.equal(staleClient.closeCount, 0);
    assert.equal(replacementClient.closeCount, 0);

    replacementClient.errorListener(new Error("replacement socket"));
    assert.equal(replacementClient.closeCount, 1);
    await options.closeCachedConnection("shared-key");
    assert.equal(replacementClient.closeCount, 1);
});

test("addSessionConnection persists the new connection and returns its endpoint", async () => {
    const current = reset();

    const info = await options.addSessionConnection("session-1", {
        host: "db.example",
        port: "6380",
        username: "alice",
        password: "secret",
        tls: "true",
    });

    assert.deepEqual(info, {
        id: "uuid-1",
        username: "alice",
        role: "Admin",
        host: "db.example",
        port: 6380,
        tls: true,
        ca: undefined,
        cert: undefined,
    });
    assert.match(current.credentials[0].tokenHash, /^[a-f0-9]{64}$/);
    assert.deepEqual(current.credentials[0], {
        tokenHash: current.credentials[0].tokenHash,
        tokenId: "uuid-1",
        userId: "session-1",
        username: "alice",
        name: "connection:uuid-1",
        role: "Admin",
        host: "db.example",
        port: 6380,
        password: "secret",
        kind: "session",
        tls: true,
        ca: undefined,
        cert: undefined,
        key: undefined,
        expiresAtUnix: current.credentials[0].expiresAtUnix,
    });
    assert.equal(typeof current.credentials[0].expiresAtUnix, "number");
});

test("addSessionConnection closes its client when persistence fails", async () => {
    const current = reset();
    current.storageError = new Error("storage unavailable");

    await assert.rejects(options.addSessionConnection("session-1", {}), /storage unavailable/);
    assert.equal(current.clients[0].client.closeCount, 1);
});

test("listSessionConnections includes only session connection records", async () => {
    const current = reset();
    current.tokens.push(
        connectionRecord({ token_id: "connection-1", ca: "", cert: "" }),
        connectionRecord({ token_id: "pat-1", kind: "pat", name: "personal token" }),
        connectionRecord({ token_id: "another-user", user_id: "other-session" }),
    );

    assert.deepEqual(await options.listSessionConnections("session-1"), [{
        id: "connection-1",
        username: "db-user",
        role: "Read-Only",
        host: "db.example",
        port: 6380,
        tls: false,
        ca: undefined,
        cert: undefined,
    }]);
});

test("removeSessionConnection protects other users and closes an owned client", async () => {
    const current = reset();
    current.tokens.push(connectionRecord({ user_id: "other-session" }));

    assert.equal(await options.removeSessionConnection("session-1", "connection-1"), false);
    assert.deepEqual(current.deletedTokens, []);

    current.tokens[0] = connectionRecord();
    await options.newClient({}, "session-1:connection-1");
    const client = current.clients[0].client;

    assert.equal(await options.removeSessionConnection("session-1", "connection-1"), true);
    assert.equal(client.closeCount, 1);
    assert.deepEqual(current.deletedTokens, ["connection-1"]);
});

test("removeSessionConnection refuses non-connection token records", async () => {
    const current = reset();
    current.tokens.push(connectionRecord({ kind: "pat", name: "personal token" }));

    assert.equal(await options.removeSessionConnection("session-1", "connection-1"), false);
    assert.deepEqual(current.deletedTokens, []);
});

test("removeSessionConnection deletes the owned record even if closing its cached client fails", async () => {
    const current = reset();
    current.tokens.push(connectionRecord());
    await options.newClient({}, "session-1:connection-1");
    const client = current.clients[0].client;
    let closeAttempts = 0;
    client.close = async () => {
        closeAttempts++;
        throw new Error("socket close failed");
    };

    assert.equal(await options.removeSessionConnection("session-1", "connection-1"), true);
    assert.deepEqual(current.deletedTokens, ["connection-1"]);
    assert.equal(closeAttempts, 1);
    await options.closeCachedConnection("session-1:connection-1");
    assert.equal(closeAttempts, 1);
});

test("getSessionFromRequest rejects absent and endpoint-unbound tokens", async () => {
    const current = reset();
    const request = new Request("https://example.test/api");

    assert.equal(await options.getSessionFromRequest(request), null);
    current.jwtToken = { sub: "legacy-user", host: "wrong.example" };
    assert.equal(await options.getSessionFromRequest(request), null);
});

test("getSessionFromRequest maps a bound JWT to the session identity", async () => {
    const current = reset();
    current.jwtToken = {
        sub: "subject-1",
        id: "user-1",
        bv: 2,
        activeConnectionId: "connection-1",
        role: "Read-Write",
        host: "db.example",
        port: "6380",
        username: "alice",
        tls: true,
    };

    assert.deepEqual(await options.getSessionFromRequest(new Request("https://example.test/api")), {
        user: {
            id: "user-1",
            role: "Read-Write",
            host: "db.example",
            port: 6380,
            username: "alice",
            tls: true,
            url: "",
        },
        activeConnectionId: "connection-1",
    });
    assert.equal(current.headers.get("unused"), null);
});

test("credentials authorize resolves URL endpoint fields without returning its password", async () => {
    const current = reset();
    const provider = current.provider;
    assert.ok(provider);

    const result = await provider.authorize({
        url: "falkors://alice:secret@db.example:6381",
        host: "ignored.example",
        port: "6379",
    }) as Record<string, unknown>;

    assert.equal(result.host, "db.example");
    assert.equal(result.port, 6381);
    assert.equal(result.username, "alice");
    assert.equal(result.password, undefined);
    assert.equal(current.credentials[0].password, "secret");
    assert.equal(current.credentials[0].host, "db.example");
    assert.equal(current.credentials[0].kind, "session");
});

test("credentials authorize rejects missing and disabled preconfigured credentials", async () => {
    const current = reset();
    const provider = current.provider;
    assert.ok(provider);

    assert.equal(await provider.authorize(), null);
    assert.equal(await provider.authorize({ preconfigured: "true", password: "untrusted" }), null);
    assert.equal(current.clients.length, 0);
});

test("credentials authorize replaces client input with the server preconfigured endpoint", async () => {
    const current = reset();
    current.preconfigured = {
        host: "operator.example",
        port: "6382",
        username: "operator",
        password: "operator-secret",
        tls: "false",
    };
    const provider = current.provider;
    assert.ok(provider);

    const result = await provider.authorize({
        preconfigured: "true",
        host: "attacker.example",
        password: "attacker-secret",
        cert: "unpaired-cert",
        key: "untrusted-key",
    }) as Record<string, unknown>;

    assert.equal(result.host, "operator.example");
    assert.equal(result.username, "operator");
    assert.equal(current.credentials[0].password, "operator-secret");
    assert.equal(current.credentials[0].host, "operator.example");
    assert.equal(current.credentials[0].cert, undefined);
    assert.equal(current.credentials[0].key, undefined);
});

test("credentials authorize rejects invalid preconfigured server settings", async (t) => {
    t.mock.method(console, "error", () => {});
    const current = reset();
    current.preconfiguredError = new Error("invalid operator settings");
    const provider = current.provider;
    assert.ok(provider);

    assert.equal(await provider.authorize({ preconfigured: "true" }), null);
    assert.equal(current.clients.length, 0);
});

test("credentials authorize classifies connection errors", async (t) => {
    const logged = t.mock.method(console, "error", () => {});
    const current = reset();
    current.connectError = new Error("unavailable");
    const provider = current.provider;
    assert.ok(provider);

    await assert.rejects(
        provider.authorize(
            { host: "db.example" },
            new Request("https://example.test/api/auth/callback/credentials"),
        ),
        { code: "connection_failed" },
    );
    // The configured failure is what was classified, not an error on the way to it.
    assert.ok(logged.mock.calls.some(({ arguments: args }) => (args as unknown[]).includes(current.connectError)));
});

test("credentials authorize rejects URL endpoints that cannot be rebound", async (t) => {
    t.mock.method(console, "error", () => {});
    reset();
    const provider = state().provider;
    assert.ok(provider);

    const result = await provider.authorize({ url: "falkor:///run/graph.sock" });

    assert.equal(result, null);
});

test("credentials authorize closes the client when credential persistence fails", async (t) => {
    t.mock.method(console, "error", () => {});
    const current = reset();
    current.storageError = new Error("storage unavailable");
    const provider = current.provider;
    assert.ok(provider);

    // A sign-in request without a reauthentication handoff cookie.
    const result = await provider.authorize(
        { host: "db.example", password: "secret" },
        new Request("https://example.test/api/auth/callback/credentials"),
    );

    assert.equal(result, null);
    assert.equal(current.clients[0].client.closeCount, 1);
});

test("JWT callback creates a minimal endpoint-bound token and retires old tokens", async () => {
    reset();
    const callbacks = authOptions.callbacks;
    const jwt = callbacks?.jwt;
    assert.ok(jwt);

    const token = await jwt({
        token: { name: "discarded" },
        user: {
            id: "user-1",
            connId: "connection-1",
            host: "db.example",
            port: 6380,
            username: "alice",
            role: "Read-Only",
            tls: false,
        },
    } as never);
    assert.deepEqual(token, {
        sub: "user-1",
        id: "user-1",
        activeConnectionId: "connection-1",
        host: "db.example",
        port: 6380,
        username: "alice",
        role: "Read-Only",
        tls: false,
        bv: 2,
    });
    assert.equal(await jwt({ token: { sub: "old-token" } } as never), null);
});

test("JWT callback switches endpoint metadata only for an owned usable connection", async () => {
    const current = reset();
    const callbacks = authOptions.callbacks;
    const jwt = callbacks?.jwt;
    assert.ok(jwt);
    current.tokens.push(connectionRecord({ token_id: "connection-2", host: "next.example" }));
    const token = {
        id: "session-1",
        bv: 2,
        activeConnectionId: "connection-1",
        host: "db.example",
        connections: [{ id: "connection-1", host: "old.example", port: 6379, role: "Read-Only", tls: false }],
        ca: "large",
        key: "private",
    };

    const updated = await jwt({
        token,
        trigger: "update",
        session: { activeConnectionId: "connection-2" },
    } as never);

    assert.equal(updated?.activeConnectionId, "connection-2");
    assert.equal(updated?.host, "next.example");
    assert.equal(updated?.ca, undefined);
    assert.equal(updated?.key, undefined);
    assert.equal(updated?.connections, undefined);
});

test("JWT callback preserves the current binding when a requested connection is not owned", async (t) => {
    t.mock.method(console, "warn", () => {});
    const current = reset();
    const jwt = authOptions.callbacks?.jwt;
    assert.ok(jwt);
    current.tokens.push(connectionRecord({ token_id: "connection-2", user_id: "other-session" }));
    const token = {
        id: "session-1",
        bv: 2,
        activeConnectionId: "connection-1",
        host: "db.example",
        connections: [{ id: "connection-1", host: "old.example", port: 6379, role: "Read-Only", tls: false }],
    };

    const updated = await jwt({
        token,
        trigger: "update",
        session: { activeConnectionId: "connection-2" },
    } as never);

    assert.equal(updated?.activeConnectionId, "connection-1");
    assert.equal(updated?.host, "old.example");
});

test("JWT callback preserves the complete connection binding when Token DB lookup fails", async (t) => {
    t.mock.method(console, "warn", () => {});
    const current = reset();
    current.fetchError = new Error("storage unavailable");
    const jwt = authOptions.callbacks?.jwt;
    assert.ok(jwt);
    const token = {
        id: "session-1",
        bv: 2,
        activeConnectionId: "connection-1",
        host: "db.example",
        port: 6380,
        username: "alice",
        role: "Read-Only",
        tls: true,
    };
    const previousBinding = { ...token };

    const updated = await jwt({
        token,
        trigger: "update",
        session: { activeConnectionId: "connection-2" },
    } as never);

    assert.deepEqual(updated, { ...previousBinding, connectionUpdateAccepted: false });
});

test("JWT callback adopts the first legacy connection when there is no active ID", async () => {
    const jwt = authOptions.callbacks?.jwt;
    assert.ok(jwt);
    const token = {
        id: "session-1",
        bv: 2,
        connections: [{ id: "connection-1", host: "db.example", port: 6379, role: "Read-Only", tls: false }],
    };

    const updated = await jwt({ token } as never);

    assert.equal(updated?.activeConnectionId, "connection-1");
    assert.equal(updated?.host, "db.example");
    assert.equal(updated?.connections, undefined);
});

test("redirect and session callbacks constrain destinations and expose connection metadata", async () => {
    reset();
    const callbacks = authOptions.callbacks;
    const redirect = callbacks?.redirect;
    const sessionCallback = callbacks?.session;
    assert.ok(redirect);
    assert.ok(sessionCallback);

    assert.equal(
        await redirect({ url: "/graph", baseUrl: "https://app.example" }),
        "https://app.example/graph",
    );
    assert.equal(
        await redirect({ url: "https://outside.example", baseUrl: "https://app.example" }),
        "https://app.example",
    );
    const session = await sessionCallback({
        session: { user: { name: "Alice" } },
        token: { id: "user-1", activeConnectionId: "connection-1", host: "db.example", port: "6380" },
    } as never);
    assert.deepEqual(session.user, {
        name: "Alice",
        id: "user-1",
        host: "db.example",
        port: 6380,
        username: "default",
        tls: false,
        role: "Read-Only",
    });
    const emptySession = { expires: "later" };
    assert.strictEqual(await sessionCallback({
        session: emptySession,
        token: {},
    } as never), emptySession);
});

test("getClient resolves an authorized cached session connection with its stored role", async (t) => {
    // reset() clears the fakes, not options.ts's connection cache.
    t.after(() => options.closeCachedConnection("session-1:connection-1"));
    const current = reset();
    current.jwtToken = {
        sub: "session-1",
        id: "session-1",
        bv: 2,
        activeConnectionId: "connection-1",
    };
    current.tokens.push(connectionRecord());
    await options.newClient({}, "session-1:connection-1");
    const client = current.clients[0].client;

    const result = await options.getClient(new NextRequest("https://example.test/api/graph", {
        headers: { "X-Connection-Id": "connection-1" },
    }));

    assert.ok("client" in result);
    assert.strictEqual(result.client, client);
    assert.deepEqual(result.user, {
        id: "session-1",
        username: "db-user",
        role: "Read-Only",
        host: "db.example",
        port: 6380,
        tls: false,
        ca: undefined,
        password: "decrypted:ciphertext",
        connectionId: "connection-1",
    });
});

test("getClient fails closed when the session has no Token DB connection", async (t) => {
    t.mock.method(console, "warn", () => {});
    const current = reset();
    current.jwtToken = { sub: "session-1", id: "session-1", bv: 2 };

    const result = await options.getClient(new NextRequest("https://example.test/api/graph"));

    assert.ok(result instanceof NextResponse);
    assert.equal(result.status, 401);
    assert.equal(result.headers.get("X-Session-Invalid"), "1");
    assert.deepEqual(await result.json(), {
        message: "No active connection. Please sign in again.",
        code: "SESSION_INVALID",
    });
});

test("getClient reconnects an unhealthy cached session connection from its owned record", async (t) => {
    t.mock.method(console, "warn", () => {});
    t.after(() => options.closeCachedConnection("session-1:connection-1"));
    const current = reset();
    current.jwtToken = {
        sub: "session-1",
        id: "session-1",
        bv: 2,
        activeConnectionId: "connection-1",
    };
    current.tokens.push(connectionRecord());
    await options.newClient({}, "session-1:connection-1");
    const staleClient = current.clients[0].client;
    current.pingError = new Error("socket ended");
    current.aclError = new ErrorReply("NOPERM no permissions to run acl|setuser");
    current.commandError = new ErrorReply("NOPERM no permissions to run graph.query");

    const result = await options.getClient(new NextRequest("https://example.test/api/graph", {
        headers: { "X-Connection-Id": "connection-1" },
    }));

    assert.ok("client" in result);
    assert.notStrictEqual(result.client, staleClient);
    assert.equal(result.user.role, "Read-Only");
    assert.equal(result.user.password, "decrypted:ciphertext");
    assert.equal(current.clients.length, 2);
});

test("getClient returns a configuration error when reconnect decryption is unavailable", async (t) => {
    t.mock.method(console, "warn", () => {});
    const current = reset();
    current.jwtToken = {
        sub: "session-1",
        id: "session-1",
        bv: 2,
        activeConnectionId: "connection-1",
    };
    current.tokens.push(connectionRecord());
    current.decryptError = new Error("ENCRYPTION_KEY is required");

    const result = await options.getClient(new NextRequest("https://example.test/api/graph", {
        headers: { "X-Connection-Id": "connection-1" },
    }));

    assert.ok(result instanceof NextResponse);
    assert.equal(result.status, 500);
    assert.deepEqual(await result.json(), { message: "Server configuration error" });
});

test("getClient reconnects a passwordless session without sending database credentials", async (t) => {
    const current = reset();
    current.jwtToken = { sub: "session-1", id: "session-1", bv: 2 };
    current.tokens.push(connectionRecord({ token_id: "passwordless-connection", encrypted_password: "empty" }));
    current.aclError = new ErrorReply("NOPERM no permissions to run acl|setuser");
    current.commandError = new ErrorReply("NOPERM no permissions to run graph.query");
    t.after(() => options.closeCachedConnection("session-1:passwordless-connection"));

    const result = await options.getClient(new NextRequest("https://example.test/api/graph", {
        headers: { "X-Connection-Id": "passwordless-connection" },
    }));

    assert.ok("client" in result);
    assert.equal(result.user.username, "db-user");
    assert.equal(result.user.role, "Read-Only");
    assert.equal(result.user.password, undefined);
    assert.deepEqual(current.clients[0].options, {
        socket: { host: "db.example", port: 6380 },
        username: undefined,
        password: undefined,
    });
});

test("getClient requires bearer auth for JWT-only requests", async () => {
    const current = reset();
    current.headers = new Headers({ "X-JWT-Only": "true" });

    const result = await options.getClient(new NextRequest("https://example.test/api/graph"));

    assert.ok(result instanceof NextResponse);
    assert.equal(result.status, 401);
    assert.match((await result.json()).message, /JWT authentication required/);
});

test("getClient rejects pre-binding bearer tokens with the renewal message", async () => {
    const current = reset();
    current.headers = new Headers({ Authorization: "Bearer legacy-token" });
    current.jwtPayload = {
        sub: "legacy-user",
        jti: "legacy-pat",
        host: "db.example",
        port: 6379,
    };

    const result = await options.getClient(new NextRequest("https://example.test/api/graph"));

    assert.ok(result instanceof NextResponse);
    assert.equal(result.status, 401);
    assert.deepEqual(await result.json(), {
        message: "Access token predates endpoint binding; create a new token",
    });
});

test("getClient falls back to the cookie session for a session JWT in the bearer header", async (t) => {
    t.after(() => options.closeCachedConnection("session-1:connection-1"));
    const current = reset();
    current.headers = new Headers({ Authorization: "Bearer session-jwt" });
    current.jwtPayload = { sub: "session-1", bv: 2 };
    current.jwtToken = { sub: "session-1", id: "session-1", bv: 2 };
    current.tokens.push(connectionRecord());
    await options.newClient({}, "session-1:connection-1");

    const result = await options.getClient(new NextRequest("https://example.test/api/graph", {
        headers: { "X-Connection-Id": "connection-1" },
    }));

    assert.ok("client" in result);
    assert.equal(result.user.id, "session-1");
});

test("getClient propagates missing signing-secret configuration", async () => {
    const current = reset();
    current.headers = new Headers({ Authorization: "Bearer personal-token" });
    current.sessionSecret = undefined;

    await assert.rejects(
        options.getClient(new NextRequest("https://example.test/api/graph")),
        /AUTH_SECRET or NEXTAUTH_SECRET must be set/,
    );
});

test("getClient rejects a bearer token when its stored password cannot be resolved", async (t) => {
    t.mock.method(console, "warn", () => {});
    const current = reset();
    current.headers = new Headers({ Authorization: "Bearer personal-token" });
    current.jwtPayload = {
        sub: "pat-user",
        jti: "pat-password-error",
        pbv: 1,
        host: "db.example",
        port: 6379,
        tls: false,
    };
    current.passwordError = new Error("token storage unavailable");

    const result = await options.getClient(new NextRequest("https://example.test/api/graph"));

    assert.ok(result instanceof NextResponse);
    assert.equal(result.status, 401);
    assert.deepEqual(await result.json(), { message: "Invalid or revoked access token" });
});

test("getClient surfaces a missing encryption key when resolving bearer credentials", async () => {
    const current = reset();
    current.headers = new Headers({ Authorization: "Bearer example" });
    current.jwtPayload = {
        sub: "pat-user", jti: "pat-key-error", pbv: 1, host: "db.example", port: 6379, tls: false,
    };
    current.passwordError = new Error("ENCRYPTION_KEY is required");

    await assert.rejects(
        options.getClient(new NextRequest("https://example.test/api/graph")),
        /ENCRYPTION_KEY is required/,
    );
    assert.equal(current.clients.length, 0);
});

test("getClient reconnects a bearer client after its cached socket fails health checks", async (t) => {
    t.mock.method(console, "warn", () => {});
    const current = reset();
    current.headers = new Headers({ Authorization: "Bearer personal-token" });
    current.jwtPayload = {
        sub: "pat-user",
        jti: "pat-reconnect",
        pbv: 1,
        username: "alice",
        role: "Read-Write",
        host: "db.example",
        port: 6380,
        tls: false,
    };
    await options.newClient({}, "pat:pat-reconnect");
    const staleClient = current.clients[0].client;
    current.pingError = new Error("socket ended");

    const result = await options.getClient(new NextRequest("https://example.test/api/graph"));

    assert.ok("client" in result);
    assert.notStrictEqual(result.client, staleClient);
    assert.equal(staleClient.closeCount, 1);
    assert.equal(current.clients.length, 2);
    await options.closeCachedConnection("pat:pat-reconnect");
});

test("getClient keeps an API token when its database is unavailable, and refuses one the database rejects", async (t) => {
    t.mock.method(console, "error", () => {});
    t.mock.method(console, "warn", () => {});
    const current = reset();
    current.headers = new Headers({ Authorization: "Bearer personal-token" });
    current.jwtPayload = {
        sub: "pat-user", jti: "pat-connect-failure", pbv: 1, role: "Read-Write", host: "db.example", port: 6379, tls: false,
    };
    const request = () => options.getClient(new NextRequest("https://example.test/api/graph"));

    current.connectError = new Error("connection refused");
    await assertUnavailable(await request(), /Could not connect/);

    current.connectError = new Error("WRONGPASS invalid username-password pair");
    const rejected = await request();
    assert.ok(rejected instanceof NextResponse);
    assert.equal(rejected.status, 401);
    assert.match((await rejected.json()).message, /Invalid or revoked/);
});

test("getClient keeps the session when its database is unavailable or no longer allowed", async (t) => {
    t.mock.method(console, "error", () => {});
    t.mock.method(console, "warn", () => {});
    const previous = process.env.FALKORDB_ALLOWED_HOSTS;
    t.after(() => {
        if (previous === undefined) delete process.env.FALKORDB_ALLOWED_HOSTS;
        else process.env.FALKORDB_ALLOWED_HOSTS = previous;
        return options.closeCachedConnection("session-1:connection-1");
    });
    const current = reset();
    current.jwtToken = { sub: "session-1", id: "session-1", bv: 2, activeConnectionId: "connection-1" };
    current.tokens.push(connectionRecord());
    const request = () => options.getClient(new NextRequest("https://example.test/api/graph"));

    current.connectError = new Error("connect ECONNREFUSED");
    await assertUnavailable(await request(), /Could not connect/);
    current.connectError = undefined;
    process.env.FALKORDB_ALLOWED_HOSTS = "other.example";
    await assertUnavailable(await request(), /Could not connect/);
    assert.equal(current.clients.length, 0);

    // The same session works again once the database does.
    delete process.env.FALKORDB_ALLOWED_HOSTS;
    assert.ok("client" in await request());
});

test("getClient keeps the session when the connection drops during the role check", async (t) => {
    t.mock.method(console, "error", () => {});
    t.mock.method(console, "warn", () => {});
    const current = reset();
    current.jwtToken = { sub: "session-1", id: "session-1", bv: 2, activeConnectionId: "connection-1" };
    current.tokens.push(connectionRecord({ role: "Read-Write" }));
    const request = () => options.getClient(new NextRequest("https://example.test/api/graph", {
        headers: { "X-Connection-Id": "connection-1" },
    }));
    assert.ok("client" in await request());
    t.after(() => options.closeCachedConnection("session-1:connection-1"));

    // The first Token DB read fails, so the cached client is checked again under the lock.
    // The fake storage reads `fetchError` twice to throw it: once to test it, once to throw.
    let reads = 0;
    Object.defineProperty(current, "fetchError", {
        configurable: true,
        get: () => (reads++ < 2 ? new Error("storage unavailable") : undefined),
    });
    t.after(() => { delete current.fetchError; });
    current.commandError = new Error("Socket closed unexpectedly");

    await assertUnavailable(await request(), /Could not connect/);
    assert.equal(current.clients.length, 1);
});

test("getClient ends the session when the database rejects its stored credentials", async (t) => {
    t.mock.method(console, "warn", () => {});
    const current = reset();
    current.jwtToken = { sub: "session-1", id: "session-1", bv: 2, activeConnectionId: "connection-1" };
    current.tokens.push(connectionRecord());
    current.connectError = new Error("WRONGPASS invalid username-password pair");

    const result = await options.getClient(new NextRequest("https://example.test/api/graph"));

    assert.ok(result instanceof NextResponse);
    assert.equal(result.status, 401);
    assert.equal(result.headers.get("X-Session-Invalid"), "1");
});

test("getClient prefers the session's active Token DB connection without a request pin", async () => {
    const current = reset();
    current.jwtToken = {
        sub: "session-1",
        id: "session-1",
        bv: 2,
        activeConnectionId: "connection-active",
    };
    current.tokens.push(
        connectionRecord({ token_id: "connection-first" }),
        connectionRecord({ token_id: "connection-active", host: "active.example" }),
    );
    await options.newClient({}, "session-1:connection-active");
    const activeClient = current.clients[0].client;

    const result = await options.getClient(new NextRequest("https://example.test/api/graph"));

    assert.ok("client" in result);
    assert.strictEqual(result.client, activeClient);
    assert.equal(result.user.host, "active.example");
});

test("getClient skips an expired active connection and selects an owned usable record", async (t) => {
    const current = reset();
    current.jwtToken = {
        sub: "session-1",
        id: "session-1",
        bv: 2,
        activeConnectionId: "expired-connection",
    };
    current.tokens.push(
        connectionRecord({ token_id: "expired-connection", expires_at: 1, host: "expired.example" }),
        connectionRecord({ token_id: "fallback-connection", host: "fallback.example" }),
    );
    await options.newClient({}, "session-1:fallback-connection");
    t.after(() => options.closeCachedConnection("session-1:fallback-connection"));
    const fallbackClient = current.clients[0].client;

    const result = await options.getClient(new NextRequest("https://example.test/api/graph"));

    assert.ok("client" in result);
    assert.strictEqual(result.client, fallbackClient);
    assert.equal(result.user.host, "fallback.example");
    assert.equal(result.user.role, "Read-Only");
    assert.equal(current.clients.length, 1);
});

test("getClient fails closed on Token DB list failure even with an active cached connection", async (t) => {
    const log = t.mock.method(console, "warn", () => {});
    const current = reset();
    current.jwtToken = {
        sub: "session-1",
        id: "session-1",
        bv: 2,
        activeConnectionId: "lookup-failure",
        host: "untrusted-session.example",
    };
    current.tokens.push(connectionRecord({ token_id: "lookup-failure" }));
    await options.newClient({}, "session-1:lookup-failure");
    t.after(() => options.closeCachedConnection("session-1:lookup-failure"));
    current.fetchError = new Error("storage unavailable");

    const result = await options.getClient(new NextRequest("https://example.test/api/graph"));

    assert.ok(result instanceof NextResponse);
    assert.equal(result.status, 401);
    assert.equal(result.headers.get("X-Session-Invalid"), "1");
    assert.deepEqual(await result.json(), {
        message: "No active connection. Please sign in again.",
        code: "SESSION_INVALID",
    });
    assert.equal(current.clients.length, 1);
    assert.ok(log.mock.calls.some((call) => call.arguments[0] === "Failed to look up session connections from Token DB:"));
});

test("getClient refuses a healthy cached socket when its Token DB row is missing", async (t) => {
    t.after(() => options.closeCachedConnection("session-1:connection-1"));
    t.mock.method(console, "warn", () => {});
    const current = reset();
    current.jwtToken = {
        sub: "session-1",
        id: "session-1",
        bv: 2,
        activeConnectionId: "connection-1",
    };
    await options.newClient({}, "session-1:connection-1");

    const result = await options.getClient(new NextRequest("https://example.test/api/graph", {
        headers: { "X-Connection-Id": "connection-1" },
    }));

    assert.ok(result instanceof NextResponse);
    assert.equal(result.status, 401);
    assert.equal(result.headers.get("X-Session-Invalid"), "1");
    await options.closeCachedConnection("session-1:connection-1");
});

test("getClient authenticates an active bearer token using its cached client", async () => {
    const current = reset();
    current.headers = new Headers({ Authorization: "Bearer personal-token" });
    current.jwtPayload = {
        sub: "pat-user",
        jti: "pat-1",
        pbv: 1,
        username: "alice",
        role: "Read-Write",
        host: "db.example",
        port: 6380,
        tls: false,
    };
    await options.newClient({}, "pat:pat-1");
    const client = current.clients[0].client;

    const result = await options.getClient(new NextRequest("https://example.test/api/graph"));

    assert.ok("client" in result);
    assert.strictEqual(result.client, client);
    assert.deepEqual(result.user, {
        id: "pat-user",
        username: "alice",
        role: "Read-Write",
        host: "db.example",
        port: 6380,
        tls: false,
        ca: undefined,
        cert: undefined,
        key: undefined,
        url: undefined,
        password: "stored-password",
    });
});

test("getClient rejects a revoked bearer token instead of falling back to a session", async (t) => {
    t.mock.method(console, "warn", () => {});
    const current = reset();
    current.headers = new Headers({ Authorization: "Bearer revoked-token" });
    current.jwtPayload = {
        sub: "pat-user",
        jti: "pat-1",
        pbv: 1,
        username: "alice",
        role: "Read-Write",
        host: "db.example",
        port: 6380,
        tls: false,
    };
    current.tokenActive = false;
    await options.newClient({}, "pat:pat-1");
    const client = current.clients[0].client;

    const result = await options.getClient(new NextRequest("https://example.test/api/graph"));

    assert.ok(result instanceof NextResponse);
    assert.equal(result.status, 401);
    assert.equal(client.closeCount, 1);
    assert.deepEqual(await result.json(), { message: "Invalid or revoked access token" });
});

test("getClient rejects revoked bearer credentials even if the cached client cannot close", async (t) => {
    const warnings: unknown[][] = [];
    t.mock.method(console, "warn", (...args: unknown[]) => { warnings.push(args); });
    const current = reset();
    current.headers = new Headers({ Authorization: "Bearer example" });
    current.jwtPayload = {
        sub: "pat-user", jti: "pat-close-error", pbv: 1, host: "db.example", port: 6379, tls: false,
    };
    current.jwtToken = { sub: "session-1", id: "session-1", bv: 2 };
    current.tokens.push(connectionRecord());
    current.tokenActive = false;
    await options.newClient({}, "pat:pat-close-error");
    let closeAttempts = 0;
    current.clients[0].client.close = async () => {
        closeAttempts++;
        throw new Error("socket close failed");
    };

    const result = await options.getClient(new NextRequest("https://example.test/api/graph"));

    assert.ok(result instanceof NextResponse);
    assert.equal(result.status, 401);
    assert.deepEqual(await result.json(), { message: "Invalid or revoked access token" });
    assert.equal(closeAttempts, 1);
    assert.ok(warnings.some((args) => args[0] === "Failed to close revoked JWT connection"));
    await options.closeCachedConnection("pat:pat-close-error");
    assert.equal(closeAttempts, 1);
});

test("signOut closes and deletes only the session's connection records", async () => {
    const current = reset();
    current.tokens.push(connectionRecord());
    await options.newClient({}, "session-1:connection-1");
    const client = current.clients[0].client;
    const signOut = authOptions.events?.signOut;
    assert.ok(signOut);

    await signOut({ token: { id: "session-1" } } as never);

    assert.equal(client.closeCount, 1);
    assert.deepEqual(current.deletedTokens, ["connection-1"]);
});

test("a previously issued session cookie cannot restore access after sign-out", async () => {
    const current = reset();
    current.tokens.push(connectionRecord());
    const jwt = authOptions.callbacks?.jwt;
    const signOut = authOptions.events?.signOut;
    assert.ok(jwt);
    assert.ok(signOut);

    const token = await jwt({
        token: {},
        user: {
            id: "session-1",
            connId: "connection-1",
            host: "db.example",
            port: 6379,
            username: "alice",
            role: "Read-Only",
            tls: false,
        },
    } as never);
    assert.ok(token);
    current.jwtToken = { ...token };
    const request = new Request("https://example.test/api");
    assert.ok(await options.getSessionFromRequest(request));

    await signOut({ token } as never);

    assert.equal(await options.getSessionFromRequest(request), null);
    assert.equal(await jwt({ token: { ...token } } as never), null);
});

test("getClient rejects untrusted origins and unauthenticated sessions before DB access", async (t) => {
    t.mock.method(console, "warn", () => {});
    const current = reset();
    const request = new NextRequest("https://example.test/api/graph");
    current.originTrusted = false;
    const rejected = await options.getClient(request);
    assert.ok(rejected instanceof Response);
    assert.equal(rejected.status, 400);

    current.originTrusted = true;
    const unauthenticated = await options.getClient(request);
    assert.ok(unauthenticated instanceof NextResponse);
    assert.equal(unauthenticated.status, 401);
});

const denyAdmin = new ErrorReply("NOPERM no permissions to run acl|setuser");
const denyWrites = new ErrorReply("NOPERM no permissions to run graph.query");

test("getClient lowers a stored role as soon as the database user is downgraded", async (t) => {
    t.after(() => options.closeCachedConnection("session-1:connection-1"));
    const current = reset();
    current.jwtToken = { sub: "session-1", id: "session-1", bv: 2, activeConnectionId: "connection-1" };
    current.tokens.push(connectionRecord({ role: "Admin" }));
    await options.newClient({}, "session-1:connection-1");
    const role = async () => {
        const result = await options.getClient(new NextRequest("https://example.test/api/graph"));
        assert.ok("client" in result);
        return result.user.role;
    };

    assert.equal(await role(), "Admin");
    current.aclError = denyAdmin;
    assert.equal(await role(), "Read-Write");
    current.commandError = denyWrites;
    assert.equal(await role(), "Read-Only");
    // The same connection throughout: a downgrade needs no reconnect.
    assert.equal(current.clients.length, 1);
});

test("getClient lowers an API token's role after a downgrade, on a cached and on a new connection", async (t) => {
    t.mock.method(console, "warn", () => {});
    t.after(() => options.closeCachedConnection("pat:pat-downgraded"));
    const current = reset();
    current.headers = new Headers({ Authorization: "Bearer personal-token" });
    current.jwtPayload = {
        sub: "pat-user", jti: "pat-downgraded", pbv: 1, username: "alice", role: "Admin", host: "db.example", port: 6380, tls: false,
    };
    current.aclError = denyAdmin;
    current.commandError = denyWrites;

    for (const connection of ["new", "cached"]) {
        const result = await options.getClient(new NextRequest("https://example.test/api/graph"));
        assert.ok("client" in result);
        assert.equal(result.user.role, "Read-Only", connection);
        assert.equal(current.clients.length, 1, connection);
    }
});

test("getClient does not raise a stored role when the database user is upgraded", async (t) => {
    t.after(() => options.closeCachedConnection("session-1:connection-1"));
    const current = reset();
    current.jwtToken = { sub: "session-1", id: "session-1", bv: 2, activeConnectionId: "connection-1" };
    current.tokens.push(connectionRecord({ role: "Read-Only" }));
    await options.newClient({}, "session-1:connection-1");
    current.commands.length = 0;

    const result = await options.getClient(new NextRequest("https://example.test/api/graph"));

    assert.ok("client" in result);
    assert.equal(result.user.role, "Read-Only");
    assert.deepEqual(current.commands, []);
});

test("getClient does not raise a stored role when it has to reconnect", async (t) => {
    t.after(() => options.closeCachedConnection("session-1:connection-1"));
    const current = reset();
    current.jwtToken = { sub: "session-1", id: "session-1", bv: 2, activeConnectionId: "connection-1" };
    current.tokens.push(connectionRecord({ role: "Read-Only" }));

    // Nothing is cached, and the new connection's user is an admin by now.
    const result = await options.getClient(new NextRequest("https://example.test/api/graph"));

    assert.ok("client" in result);
    assert.equal(current.clients.length, 1);
    assert.equal(result.user.role, "Read-Only");
});

const unclearReply = new ErrorReply("ERR unknown command 'ACL'");

async function assertUnavailable(result: unknown, message: RegExp) {
    assert.ok(result instanceof NextResponse);
    assert.equal(result.status, 503);
    // The browser signs out on this header, which would drop every saved connection.
    assert.equal(result.headers.get("X-Session-Invalid"), null);
    const body = await result.json();
    assert.match(body.message, message);
    assert.match(body.message, /try again/);
}

test("newClient closes and forgets a client whose role it cannot detect", async () => {
    const current = reset();
    current.aclError = unclearReply;

    await assert.rejects(options.newClient({}, "unknown-role"), /Could not determine/);

    assert.equal(current.clients[0].client.closeCount, 1);
    await options.closeCachedConnection("unknown-role");
    assert.equal(current.clients[0].client.closeCount, 1);
});

test("getClient keeps the session and the healthy client when the role check is unclear", async (t) => {
    t.mock.method(console, "error", () => {});
    t.after(() => options.closeCachedConnection("session-1:connection-1"));
    const current = reset();
    current.jwtToken = { sub: "session-1", id: "session-1", bv: 2, activeConnectionId: "connection-1" };
    current.tokens.push(connectionRecord({ role: "Admin" }));
    const request = () => options.getClient(new NextRequest("https://example.test/api/graph"));

    // While reconnecting: the new client is closed.
    current.aclError = unclearReply;
    await assertUnavailable(await request(), /database permissions/);
    assert.equal(current.clients[0].client.closeCount, 1);

    // On a cached client: it is kept, and works again once the check does.
    current.aclError = undefined;
    assert.ok("client" in await request());
    current.aclError = unclearReply;
    await assertUnavailable(await request(), /database permissions/);
    current.aclError = undefined;
    const recovered = await request();
    assert.ok("client" in recovered);
    assert.strictEqual(recovered.client, current.clients[1].client);
    assert.equal(current.clients[1].client.closeCount, 0);
    assert.equal(current.clients.length, 2);
});

test("getClient does not report an API token as revoked when the role check is unclear", async (t) => {
    t.mock.method(console, "error", () => {});
    t.after(() => options.closeCachedConnection("pat:pat-unclear"));
    const current = reset();
    current.headers = new Headers({ Authorization: "Bearer personal-token" });
    current.jwtPayload = {
        sub: "pat-user", jti: "pat-unclear", pbv: 1, username: "alice", role: "Admin", host: "db.example", port: 6380, tls: false,
    };
    const request = () => options.getClient(new NextRequest("https://example.test/api/graph"));

    current.aclError = unclearReply;
    await assertUnavailable(await request(), /database permissions/);
    assert.equal(current.clients[0].client.closeCount, 1);
    current.aclError = undefined;
    assert.ok("client" in await request());
    current.aclError = unclearReply;
    await assertUnavailable(await request(), /database permissions/);
    assert.equal(current.clients[1].client.closeCount, 0);
    assert.equal(current.clients.length, 2);
});
