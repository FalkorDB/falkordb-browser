import test, { after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { NextRequest, NextResponse } from "next/server.js";
import { BlobError, SimpleError } from "@redis/client";
import { REAUTHENTICATION_HANDOFF_COOKIE } from "../../../lib/reauthentication-handoff.ts";

const rootRoute = new URL("./route.ts", import.meta.url).href;
const userRoute = import.meta.resolve("./[user]/route.ts");
const saveRoute = new URL("./save/route.ts", import.meta.url).href;
const authModule = "data:text/javascript,export async function getClient(request) { return globalThis.__userRouteTestSession(request); } export async function closeCachedConnection(key) { globalThis.__userRouteClosedConnections.push(key); } export function sessionConnectionKey(sessionId, connectionId) { return sessionId + ':' + connectionId; }";
const storageModule = "data:text/javascript,export default { getStorage() { return globalThis.__userRouteStorage; } }";
const credentialModule = "data:text/javascript,export async function storeEncryptedCredential(value) { globalThis.__userRouteHandoffs.push(value); }";
const encryptionModule = "data:text/javascript,export function decrypt() { throw new Error('unexpected encrypted key'); }";

declare global {
    var __userRouteTestSession: ((request: Request) => Promise<unknown>) | undefined;
    var __userRouteStorage: { fetchTokenById: (id: string) => Promise<object>; deleteToken: (id: string) => Promise<boolean> };
    var __userRouteHandoffs: { tokenId: string }[];
    var __userRouteClosedConnections: string[];
}

registerHooks({
    resolve(specifier, context, nextResolve) {
        if (context.parentURL?.includes("/app/api/user/")) {
            if (specifier.includes("auth/[...nextauth]/options")) return { url: authModule, shortCircuit: true };
            if (specifier === "@/lib/aclGetUser") return { url: new URL("../../../lib/aclGetUser.ts", import.meta.url).href, shortCircuit: true };
            if (specifier === "../../auth/encryption") return { url: encryptionModule, shortCircuit: true };
            if (specifier === "../../auth/tokenUtils") return { url: credentialModule, shortCircuit: true };
            if (specifier === "@/lib/token-storage/StorageFactory") return { url: storageModule, shortCircuit: true };
            if (specifier === "@/lib/connectionBinding") return nextResolve(new URL("../../../lib/connectionBinding.ts", import.meta.url).href, context);
            if (specifier === "@/lib/reauthentication-handoff") return nextResolve(new URL("../../../lib/reauthentication-handoff.ts", import.meta.url).href, context);
            if (specifier === "next/server") return nextResolve("next/server.js", context);
            if (specifier.startsWith(".") && !/\.[a-z]+$/i.test(specifier)) return nextResolve(`${specifier}.ts`, context);
        }
        return nextResolve(specifier, context);
    },
    load(url, context, nextLoad) {
        if ([rootRoute, userRoute, saveRoute].includes(url)) {
            const source = ts.transpileModule(readFileSync(new URL(url), "utf8"), {
                fileName: fileURLToPath(url),
                compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022, inlineSourceMap: true, inlineSources: true },
            }).outputText;
            return { format: "module", source, shortCircuit: true };
        }
        return nextLoad(url, context);
    },
});

const root = await import("./route.ts");
const single = await import("./[user]/route.ts");
const save = await import("./save/route.ts");
const params = { params: Promise.resolve({ user: "alice" }) };
const request = (method: string, body?: string) => new NextRequest("http://localhost/api/user", {
    method,
    body,
    headers: { origin: "http://localhost" },
});
const json = (body: unknown) => JSON.stringify(body);

after(() => {
    delete globalThis.__userRouteTestSession;
    Reflect.deleteProperty(globalThis, "__userRouteStorage");
    Reflect.deleteProperty(globalThis, "__userRouteHandoffs");
    Reflect.deleteProperty(globalThis, "__userRouteClosedConnections");
});

function session(overrides: object = {}, role = "Admin", user: object = {}) {
    const calls: unknown[][] = [];
    globalThis.__userRouteTestSession = async () => ({
        user: { role, ...user },
        client: { connection: Promise.resolve({
            configGet: async (key: string) => { calls.push(["configGet", key]); return {}; },
            aclList: async () => [],
            sendCommand: async (args: string[]) => { calls.push(["sendCommand", args]); return null; },
            aclSetUser: async (name: string, rules: string[]) => { calls.push(["aclSetUser", name, rules]); },
            aclDelUser: async (name: string) => { calls.push(["aclDelUser", name]); },
            aclSave: async () => { calls.push(["aclSave"]); },
            ...overrides,
        }) },
    });
    return calls;
}

const mutations = [
    () => root.POST(request("POST", json({ username: "alice", password: "pass", role: "Admin" }))),
    () => root.DELETE(request("DELETE", json({ users: [{ username: "alice" }] }))),
    () => single.PATCH(request("PATCH", json({ role: "Admin" })), params),
    () => save.POST(request("POST")),
];

test("lists users, recognized roles, key patterns and unknown roles", async () => {
    session({ aclList: async () => [
        "user alice on ~app:* ~logs:* &* +@all",
        "user bob on -@all",
        "malformed",
        "other ignored on",
    ] });
    const response = await root.GET(request("GET"));
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("vary"), "Origin");
    assert.deepEqual(await response.json(), { result: [
        { username: "alice", role: "Admin", keys: ["app:*", "logs:*"], selected: false },
        { username: "bob", role: "Unknown", keys: ["*"], selected: false },
    ] });
});

test("authentication responses pass through unchanged on all handlers", async () => {
    const denied = NextResponse.json({ message: "Unauthorized" }, { status: 401 });
    globalThis.__userRouteTestSession = async () => denied;
    for (const operation of [() => root.GET(request("GET")), ...mutations]) {
        assert.strictEqual(await operation(), denied);
    }
});

test("non-admin roles are rejected before probing LDAP or changing users", async () => {
    for (const role of ["Read-Only", "Read-Write"]) {
        const calls = session({}, role);
        for (const operation of mutations) {
            const response = await operation();
            assert.equal(response.status, 403);
            assert.deepEqual(await response.json(), { message: "Forbidden: only Admin users can manage users" });
        }
        assert.deepEqual(calls, []);
    }
});

test("LDAP management and failed LDAP probes block every mutation", async (t) => {
    t.mock.method(console, "error", () => {});
    for (const [configGet, status, message] of [
        [async () => ({ "falkordbe.ldap_servers": "ldap://example.test" }), 403, "Users and roles are managed by LDAP on this connection"],
        [async () => { throw new Error("CONFIG failed"); }, 502, "Failed to read LDAP configuration"],
    ] as const) {
        const calls = session({ configGet });
        for (const operation of mutations) {
            const response = await operation();
            assert.equal(response.status, status);
            assert.deepEqual(await response.json(), { message });
        }
        assert.deepEqual(calls, []);
    }
});

test("creates a user with requested ACL key patterns and password", async () => {
    const calls = session();
    const response = await root.POST(request("POST", json({
        username: "alice", password: "pass", role: "Admin", keys: ["app:*", "logs:*"],
    })));
    assert.equal(response.status, 201);
    assert.equal(response.headers.get("location"), "/api/db/user/alice");
    assert.deepEqual(await response.json(), { message: "Success" });
    assert.deepEqual(calls, [
        ["configGet", "falkordbe.ldap_servers"],
        ["sendCommand", ["ACL", "GETUSER", "alice"]],
        ["aclSetUser", "alice", ["on", "resetkeys", "~app:*", "~logs:*", "clearselectors", "&*", "+@all", ">pass"]],
    ]);
});

test("refuses existing users without writing ACLs", async () => {
    const commands: string[][] = [];
    const calls = session({ sendCommand: async (args: string[]) => {
        commands.push(args);
        return ["flags", ["on"]];
    } });
    const response = await root.POST(request("POST", json({ username: "alice", password: "pass", role: "Admin" })));
    assert.equal(response.status, 409);
    assert.deepEqual(await response.json(), { message: "User alice already exists" });
    assert.deepEqual(commands, [["ACL", "GETUSER", "alice"]]);
    assert.deepEqual(calls, [["configGet", "falkordbe.ldap_servers"]]);
});

test("updates a user with and without a replacement password", async () => {
    const calls = session();
    for (const body of [{ role: "Admin", keys: ["tenant:*"], password: "new-pass" }, { role: "Admin" }]) {
        const response = await single.PATCH(request("PATCH", json(body)), params);
        assert.equal(response.status, 200);
        assert.deepEqual(await response.json(), { message: "User role updated", requiresReauthentication: false });
    }
    assert.deepEqual(calls, [
        ["configGet", "falkordbe.ldap_servers"],
        ["aclSetUser", "alice", ["on", "resetkeys", "~tenant:*", "clearselectors", "&*", "+@all", "resetpass", ">new-pass"]],
        ["configGet", "falkordbe.ldap_servers"],
        ["aclSetUser", "alice", ["on", "resetkeys", "~*", "clearselectors", "&*", "+@all"]],
    ]);
});

test("deletes all requested users", async () => {
    const calls = session();
    const response = await root.DELETE(request("DELETE", json({ users: [{ username: "alice" }, { username: "bob" }] })));
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { message: "Users deleted" });
    assert.deepEqual(calls, [
        ["configGet", "falkordbe.ldap_servers"], ["aclDelUser", "alice"], ["aclDelUser", "bob"],
    ]);
});

test("saves ACL changes to disk for an admin", async () => {
    const calls = session();
    const response = await save.POST(request("POST"));
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { message: "ACL saved to disk" });
    assert.deepEqual(calls, [["configGet", "falkordbe.ldap_servers"], ["aclSave"]]);
});

test("rejects invalid bodies and unknown roles without ACL mutations", async (t) => {
    t.mock.method(console, "error", () => {});
    const cases = [
        [() => root.POST(request("POST", json({ username: "", password: "pass", role: "Admin" }))), /Username cannot be empty/],
        [() => root.POST(request("POST", json({ username: "alice", password: "pass", role: "wrong" }))), /Invalid role/],
        [() => root.DELETE(request("DELETE", json({ users: [] }))), /At least one user is required/],
        [() => single.PATCH(request("PATCH", json({ role: "Admin", keys: [""] })), params), /Key cannot be empty/],
        [() => single.PATCH(request("PATCH", json({ role: "wrong" })), params), /Invalid role/],
        [() => root.POST(request("POST", "{")), /JSON/],
        [() => root.DELETE(request("DELETE", "{")), /JSON/],
        [() => single.PATCH(request("PATCH", "{"), params), /JSON/],
    ] as const;
    for (const [operation, message] of cases) {
        const calls = session();
        const response = await operation();
        assert.equal(response.status, 400);
        assert.match((await response.json()).message, message);
        assert.deepEqual(calls, [["configGet", "falkordbe.ldap_servers"]]);
    }
});

test("reports database failures from listing, writing and deleting", async (t) => {
    t.mock.method(console, "error", () => {});
    const fail = async () => { throw new Error("database failure"); };
    const cases = [
        [{ aclList: fail }, () => root.GET(request("GET"))],
        [{ aclSetUser: fail }, mutations[0]],
        [{ aclDelUser: fail }, mutations[1]],
        [{ aclSetUser: fail }, mutations[2]],
        [{ aclSave: fail }, mutations[3]],
    ] as const;
    for (const [overrides, operation] of cases) {
        session(overrides);
        const response = await operation();
        assert.equal(response.status, 400);
        assert.deepEqual(await response.json(), { message: "database failure" });
    }
});

test("distinguishes confirmed and unknown outcomes when changing the current user's password", async (t) => {
    t.mock.method(console, "error", () => {});
    for (const [failure, expectedStatus] of [
        [new SimpleError("ACL rejected"), 400],
        [new BlobError("ACL rejected"), 400],
        [new Error("connection lost"), 202],
        [null, 200],
    ] as const) {
        const deleted: string[] = [];
        globalThis.__userRouteHandoffs = [];
        globalThis.__userRouteClosedConnections = [];
        globalThis.__userRouteStorage = {
            fetchTokenById: async id => {
                assert.equal(id, "connection-a");
                return {
                    is_active: true, expires_at: -1, kind: "session", name: "connection:alice",
                    user_id: "session-a", username: "alice", role: "Admin",
                    host: "db.example", port: 6379, tls: false,
                };
            },
            deleteToken: async id => { deleted.push(id); return true; },
        };
        const calls = session({
            aclSetUser: async () => { if (failure) throw failure; },
        }, "Admin", {
            id: "session-a", username: "alice", connectionId: "connection-a",
            host: "db.example", port: 6379, tls: false,
        });

        const response = await single.PATCH(request("PATCH", json({ role: "Admin", password: "new-pass" })), params);
        assert.equal(response.status, expectedStatus);
        assert.equal(globalThis.__userRouteHandoffs.length, 1);
        const handoffId = globalThis.__userRouteHandoffs[0].tokenId;
        if (expectedStatus === 400) {
            assert.deepEqual(await response.json(), { message: "ACL rejected" });
            assert.deepEqual(deleted, [handoffId]);
            assert.deepEqual(globalThis.__userRouteClosedConnections, []);
        } else {
            const body = await response.json();
            assert.equal(body.requiresReauthentication, true);
            assert.equal(body.passwordChangeStatus, expectedStatus === 202 ? "unknown" : undefined);
            assert.equal(body.aclSaveStatus, expectedStatus === 202 ? "unknown" : "saved");
            assert.deepEqual(body.reauthenticationConnection, {
                host: "db.example", port: 6379, username: "alice", tls: false,
            });
            const cookie = response.cookies.get(REAUTHENTICATION_HANDOFF_COOKIE);
            assert.ok(cookie);
            assert.equal(cookie.path, "/api/auth");
            assert.equal(cookie.httpOnly, true);
            assert.equal(cookie.sameSite, "lax");
            assert.deepEqual(deleted, ["connection-a"]);
            assert.deepEqual(globalThis.__userRouteClosedConnections, ["session-a:connection-a"]);
        }
        assert.equal(calls.some(([command]) => command === "aclSave"), expectedStatus === 200);
    }
});

test("unexpected authentication failures return generic server errors", async (t) => {
    t.mock.method(console, "error", () => {});
    globalThis.__userRouteTestSession = async () => { throw new Error("private session error"); };
    for (const operation of [() => root.GET(request("GET")), ...mutations]) {
        const response = await operation();
        assert.equal(response.status, 500);
        assert.deepEqual(await response.json(), { message: "Internal server error" });
    }
});
