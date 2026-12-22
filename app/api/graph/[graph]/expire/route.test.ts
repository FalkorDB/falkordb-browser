import assert from "node:assert/strict";
import test, { after } from "node:test";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { ErrorReply } from "@redis/client";
import { NextRequest, NextResponse } from "next/server.js";

const routeUrl = new URL("./route.ts", import.meta.url).href;
const utilsUrl = new URL("../../../utils.ts", import.meta.url).href;
const validateBodyUrl = new URL("../../../validate-body.ts", import.meta.url).href;
const tutorialTtlUrl = new URL("../../tutorial-ttl.ts", import.meta.url).href;
const tutorialGraphLockUrl = new URL("../../tutorial-demo-graph-lock.ts", import.meta.url).href;
const tutorialGraphCoordinatorUrl = new URL("../../tutorial-demo-graph-coordinator.ts", import.meta.url).href;
const tutorialGraphLockResponseUrl = new URL("../../tutorial-demo-graph-lock-response.ts", import.meta.url).href;
const tutorialDemoGraphsUrl = new URL("../../../../../lib/tutorialDemoGraphs.ts", import.meta.url).href;
const authModule = "data:text/javascript,export async function getClient(request) { return globalThis.__graphExpireRouteTest.getClient(request); }";

type RouteTestState = {
    getClient(request: Request): Promise<unknown>;
};

declare global {
    var __graphExpireRouteTest: RouteTestState | undefined;
}

registerHooks({
    resolve(specifier, context, nextResolve) {
        if (context.parentURL === routeUrl) {
            if (specifier === "@/app/api/auth/[...nextauth]/options") return { url: authModule, shortCircuit: true };
            if (specifier === "../../../utils") return { url: utilsUrl, shortCircuit: true };
            if (specifier === "../../../validate-body") return { url: validateBodyUrl, shortCircuit: true };
            if (specifier === "../../tutorial-ttl") return { url: tutorialTtlUrl, shortCircuit: true };
            if (specifier === "../../tutorial-demo-graph-lock") return { url: tutorialGraphLockUrl, shortCircuit: true };
            if (specifier === "../../tutorial-demo-graph-coordinator") return { url: tutorialGraphCoordinatorUrl, shortCircuit: true };
            if (specifier === "../../tutorial-demo-graph-lock-response") return { url: tutorialGraphLockResponseUrl, shortCircuit: true };
            if (specifier === "@/lib/tutorialDemoGraphs") return { url: tutorialDemoGraphsUrl, shortCircuit: true };
            if (specifier === "next/server") return nextResolve("next/server.js", context);
        }
        return nextResolve(specifier, context);
    },
    load(url, context, nextLoad) {
        if (url === routeUrl) {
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

const { POST } = await import("./route.ts");

after(() => {
    delete globalThis.__graphExpireRouteTest;
});

const DEMO = "tutorial-social-demo-1a2b";

function harness(options: {
    role?: string;
    authResponse?: NextResponse;
    sessionError?: Error;
    expireResult?: number;
    expireError?: Error;
    pttlResult?: number;
    pttlResults?: number[];
    foreignKey?: string;
    foreignOnQuery?: number;
    lockCommandError?: Error;
} = {}) {
    const expireCalls: { key: string; milliseconds: number; mode?: string }[] = [];
    const pttlCalls: string[] = [];
    const lockCommands: string[][] = [];
    const pttlReplies = [...(options.pttlResults ?? [])];
    let queries = 0;
    globalThis.__graphExpireRouteTest = {
        async getClient() {
            if (options.sessionError) throw options.sessionError;
            if (options.authResponse) return options.authResponse;
            return {
                user: { role: options.role ?? "Admin", host: "database.example", port: 6379, tls: false },
                client: {
                    selectGraph() {
                        return {
                            async roQuery() {
                                queries += 1;
                                if (options.foreignKey && (!options.foreignOnQuery || queries === options.foreignOnQuery)) throw new ErrorReply(options.foreignKey);
                                return { data: [] };
                            },
                        };
                    },
                    connection: Promise.resolve({
                        async pTTL() {
                            pttlCalls.push(DEMO);
                            return pttlReplies.shift() ?? options.pttlResult ?? 1_500_000;
                        },
                        async pExpire(key: string, milliseconds: number, mode?: string) {
                            expireCalls.push({ key, milliseconds, mode });
                            if (options.expireError) throw options.expireError;
                            return options.expireResult ?? 1;
                        },
                        duplicate(): object { return { ...this, isOpen: true, on() {}, async connect() {}, destroy() {} }; },
                        async sendCommand(args: string[]) {
                            lockCommands.push([...args]);
                            if (options.lockCommandError) throw options.lockCommandError;
                            if (args[0] === "SET") return "OK";
                            if (args[0] === "EVAL") return 1;
                            throw new Error(`Unexpected lock command: ${args[0]}`);
                        },
                    }),
                },
            };
        },
    };
    return { expireCalls, pttlCalls, lockCommands };
}

function postRequest(body: unknown, rawBody?: string): NextRequest {
    return new NextRequest(`http://example.test/api/graph/${DEMO}/expire`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: rawBody ?? JSON.stringify(body),
    });
}

function routeParams(graph = DEMO) {
    return { params: Promise.resolve({ graph }) };
}

test("POST sets the expiry of an existing demo graph in milliseconds", async () => {
    const state = harness();

    const response = await POST(postRequest({ ttl: 600 }), routeParams());

    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { message: `${DEMO} graph expiry updated` });
    assert.deepEqual(state.expireCalls, [{ key: DEMO, milliseconds: 600_000, mode: "XX" }]);
});

test("POST returns 503 when lock commands fail before inspecting or renewing expiry", async (t) => {
    t.mock.method(console, "error", () => {});
    const state = harness({ lockCommandError: new Error("NOPERM EVAL secret") });

    const response = await POST(postRequest({ ttl: 600 }), routeParams());

    assert.equal(response.status, 503);
    assert.deepEqual(await response.json(), { message: "Tutorial graph operations are temporarily unavailable" });
    assert.deepEqual(state.pttlCalls, []);
    assert.deepEqual(state.expireCalls, []);
});

test("POST fails closed on invalid coordinator configuration before inspecting expiry", async (t) => {
    t.mock.method(console, "error", () => {});
    const previous = process.env.TUTORIAL_DEMO_GRAPH_COORDINATORS;
    process.env.TUTORIAL_DEMO_GRAPH_COORDINATORS = "invalid";
    try {
        const state = harness();
        const response = await POST(postRequest({ ttl: 600 }), routeParams());
        assert.equal(response.status, 503);
        assert.deepEqual(state.lockCommands, []);
        assert.deepEqual(state.pttlCalls, []);
        assert.deepEqual(state.expireCalls, []);
    } finally {
        if (previous === undefined) delete process.env.TUTORIAL_DEMO_GRAPH_COORDINATORS;
        else process.env.TUTORIAL_DEMO_GRAPH_COORDINATORS = previous;
    }
});

test("POST maps a renewal that lost its expiry in between to what the graph is now", async () => {
    const gone = harness({ pttlResults: [1_500_000, -2], expireResult: 0 });
    const goneResponse = await POST(postRequest({ ttl: 600 }), routeParams());
    assert.equal(goneResponse.status, 404);
    assert.equal(gone.expireCalls.length, 1);

    const persistent = harness({ pttlResults: [1_500_000, -1], expireResult: 0 });
    const persistentResponse = await POST(postRequest({ ttl: 600 }), routeParams());
    assert.equal(persistentResponse.status, 409);
    assert.equal(persistent.expireCalls.length, 1);
});

test("POST leaves a key that is not a graph alone even when it has an expiry", async () => {
    for (const foreignKey of ["WRONGTYPE Operation against a key holding the wrong kind of value", "Existing key has wrong Redis type"]) {
        const state = harness({ foreignKey });
        const response = await POST(postRequest({ ttl: 600 }), routeParams());
        assert.equal(response.status, 409);
        assert.deepEqual(state.expireCalls, []);
    }
});

test("POST refuses renewal when a key becomes a non-graph during renewal", async () => {
    const state = harness({ foreignKey: "Existing key has wrong Redis type", foreignOnQuery: 2, expireResult: 0 });
    const response = await POST(postRequest({ ttl: 600 }), routeParams());
    assert.equal(response.status, 409);
    assert.equal(state.expireCalls.length, 1);
});

test("POST renews a graph that has no time left on its expiry", async () => {
    const state = harness({ pttlResult: 0 });

    assert.equal((await POST(postRequest({ ttl: 600 }), routeParams())).status, 200);
    assert.equal(state.expireCalls.length, 1);
});

test("POST reports a demo graph that no longer exists, including one that expired a moment ago", async () => {
    for (const options of [{ pttlResult: -2 }, { pttlResults: [1_500_000, -2], expireResult: 0 }]) {
        const state = harness(options);

        const response = await POST(postRequest({ ttl: 600 }), routeParams());

        assert.equal(response.status, 404);
        assert.deepEqual(await response.json(), { message: `${DEMO} graph not found` });
        assert.equal(state.expireCalls.length, options.expireResult === 0 ? 1 : 0);
    }
});

test("POST only renews an expiry: a graph that does not expire is left alone, whatever its name", async () => {
    const state = harness({ pttlResult: -1 });

    const response = await POST(postRequest({ ttl: 600 }), routeParams());

    assert.equal(response.status, 409);
    assert.deepEqual(await response.json(), { message: `${DEMO} graph has no expiry to renew` });
    assert.deepEqual(state.expireCalls, []);
});

test("POST refuses any graph name that is not a tutorial demo graph before touching the server", async () => {
    const state = harness();

    for (const name of ["my-graph", "tutorial-social-demo", "tutorial-social-other-1a2b", "tutorial-social-demo-1a2b\n"]) {
        const response = await POST(postRequest({ ttl: 600 }), routeParams(name));
        assert.equal(response.status, 400, name);
        assert.deepEqual(await response.json(), { message: "Only tutorial demo graphs can expire" });
    }
    assert.deepEqual(state.expireCalls, []);
});

test("POST rejects a missing, malformed or out-of-range ttl", async () => {
    const state = harness();

    for (const body of [{}, { ttl: "600" }, { ttl: 59 }, { ttl: 86_401 }, { ttl: 1.5 }]) {
        assert.equal((await POST(postRequest(body), routeParams())).status, 400, JSON.stringify(body));
    }
    assert.equal((await POST(postRequest(null, "{not json"), routeParams())).status, 400);
    assert.deepEqual(state.expireCalls, []);
});

test("POST refuses read-only users before validating or touching the server", async () => {
    const state = harness({ role: "Read-Only" });

    const response = await POST(postRequest({ ttl: 600 }), routeParams());

    assert.equal(response.status, 403);
    assert.deepEqual(state.expireCalls, []);
});

test("POST returns the authentication response unchanged", async () => {
    harness({ authResponse: NextResponse.json({ message: "Not authenticated" }, { status: 401 }) });

    const response = await POST(postRequest({ ttl: 600 }), routeParams());

    assert.equal(response.status, 401);
});

test("POST reports a server refusal as a bad request but a connection failure as a server error without its details", async (t) => {
    const errors = t.mock.method(console, "error", () => {});
    harness({ expireError: new ErrorReply("NOPERM no permissions to run the 'pexpire' command") });

    const denied = await POST(postRequest({ ttl: 600 }), routeParams());
    assert.equal(denied.status, 400);
    assert.deepEqual(await denied.json(), { message: "NOPERM no permissions to run the 'pexpire' command" });

    harness({ expireError: new Error("connect ECONNREFUSED 10.0.0.5:6379") });
    const unreachable = await POST(postRequest({ ttl: 600 }), routeParams());
    assert.equal(unreachable.status, 500);
    assert.deepEqual(await unreachable.json(), { message: "Internal server error" });

    harness({ sessionError: new Error("boom") });
    const failed = await POST(postRequest({ ttl: 600 }), routeParams());
    assert.equal(failed.status, 500);
    assert.deepEqual(await failed.json(), { message: "Internal server error" });
    assert.equal(errors.mock.calls.length, 3);
});
