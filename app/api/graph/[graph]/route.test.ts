import assert from "node:assert/strict";
import test, { after } from "node:test";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { ErrorReply } from "@redis/client";
import { NextRequest, NextResponse } from "next/server.js";

const routeUrl = new URL("./route.ts", import.meta.url).href;
const utilsUrl = new URL("../../utils.ts", import.meta.url).href;
const validateBodyUrl = new URL("../../validate-body.ts", import.meta.url).href;
const queryStreamUrl = new URL("../../query-stream.ts", import.meta.url).href;
const tutorialTtlUrl = new URL("../tutorial-ttl.ts", import.meta.url).href;
const tutorialGraphLockUrl = new URL("../tutorial-demo-graph-lock.ts", import.meta.url).href;
const tutorialGraphCoordinatorUrl = new URL("../tutorial-demo-graph-coordinator.ts", import.meta.url).href;
const tutorialGraphLockResponseUrl = new URL("../tutorial-demo-graph-lock-response.ts", import.meta.url).href;
const tutorialDemoGraphsUrl = new URL("../../../../lib/tutorialDemoGraphs.ts", import.meta.url).href;
const authModule = "data:text/javascript,export async function getClient(request) { return globalThis.__graphPrimaryRouteTest.getClient(request); }";
const runQueryModule = "data:text/javascript,export async function runQuery(graph, query, isReadOnly, options) { return globalThis.__graphPrimaryRouteTest.runQuery(graph, query, isReadOnly, options); }";

type QueryRunCall = {
    graph: GraphStub;
    query: string;
    isReadOnly: boolean;
    options?: { TIMEOUT?: number };
};
type GraphQueryCall = { graphId: string; mode: "query" | "roQuery" | "delete"; query?: string };
type RenameCall = { sourceName: string; destinationName: string };
type GraphStub = {
    query(query: string): Promise<unknown>;
    roQuery(query: string): Promise<unknown>;
    delete(): Promise<void>;
};
type RouteTestState = {
    getClient(request: Request): Promise<unknown>;
    runQuery(graph: GraphStub, query: string, isReadOnly: boolean, options?: { TIMEOUT?: number }): Promise<unknown>;
};

declare global {
    var __graphPrimaryRouteTest: RouteTestState | undefined;
}

registerHooks({
    resolve(specifier, context, nextResolve) {
        if (context.parentURL === routeUrl) {
            if (specifier === "@/app/api/auth/[...nextauth]/options") {
                return { url: authModule, shortCircuit: true };
            }
            if (specifier.endsWith("/utils")) {
                return { url: utilsUrl, shortCircuit: true };
            }
            if (specifier === "../../validate-body") {
                return { url: validateBodyUrl, shortCircuit: true };
            }
            if (specifier.endsWith("/query-stream")) {
                return { url: queryStreamUrl, shortCircuit: true };
            }
            if (specifier === "../tutorial-ttl") return { url: tutorialTtlUrl, shortCircuit: true };
            if (specifier === "../tutorial-demo-graph-lock") return { url: tutorialGraphLockUrl, shortCircuit: true };
            if (specifier === "../tutorial-demo-graph-coordinator") return { url: tutorialGraphCoordinatorUrl, shortCircuit: true };
            if (specifier === "../tutorial-demo-graph-lock-response") return { url: tutorialGraphLockResponseUrl, shortCircuit: true };
            if (specifier === "@/lib/tutorialDemoGraphs") return { url: tutorialDemoGraphsUrl, shortCircuit: true };
            if (specifier === "next/server") return nextResolve("next/server.js", context);
        }
        if (context.parentURL === utilsUrl && specifier === "./run-query.ts") {
            return { url: runQueryModule, shortCircuit: true };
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

const { DELETE, GET, PATCH, POST } = await import("./route.ts");

after(() => {
    delete globalThis.__graphPrimaryRouteTest;
});

function harness(options: {
    role?: string;
    authResponse?: NextResponse;
    sessionError?: Error;
    queryResult?: unknown;
    queryError?: Error;
    graphError?: Error;
    selectGraphError?: Error;
    deleteError?: Error;
    renameResult?: boolean | null;
    renameError?: Error;
    expireResult?: number;
    expireError?: Error;
    pttlResult?: number;
    pttlError?: Error;
    pttlWait?: () => Promise<void>;
    lockCommandError?: Error;
    lockHeld?: boolean;
    loseLockOnRenewal?: boolean;
    queryWait?: () => Promise<void>;
} = {}) {
    const selectedGraphIds: string[] = [];
    const graphCalls: GraphQueryCall[] = [];
    const runQueryCalls: QueryRunCall[] = [];
    const renameCalls: RenameCall[] = [];
    const expireCalls: { key: string; milliseconds: number }[] = [];
    const pttlCalls: string[] = [];
    const lockCommands: string[][] = [];
    const order: string[] = [];
    let renewalCount = 0;
    const graph: GraphStub = {
        async query(query) {
            graphCalls.push({ graphId: selectedGraphIds.at(-1) ?? "", mode: "query", query });
            if (options.graphError) throw options.graphError;
            return { data: [] };
        },
        async roQuery(query) {
            graphCalls.push({ graphId: selectedGraphIds.at(-1) ?? "", mode: "roQuery", query });
            if (options.graphError) throw options.graphError;
            return { data: [] };
        },
        async delete() {
            graphCalls.push({ graphId: selectedGraphIds.at(-1) ?? "", mode: "delete" });
            if (options.deleteError) throw options.deleteError;
        },
    };

    globalThis.__graphPrimaryRouteTest = {
        async getClient() {
            if (options.sessionError) throw options.sessionError;
            if (options.authResponse) return options.authResponse;
            return {
                user: { role: options.role ?? "Admin", host: "database.example", port: 6379, tls: false },
                client: {
                    selectGraph(graphId: string) {
                        if (options.selectGraphError) throw options.selectGraphError;
                        selectedGraphIds.push(graphId);
                        return graph;
                    },
                    connection: Promise.resolve({
                        async pTTL(key: string) {
                            pttlCalls.push(key);
                            order.push("pttl");
                            if (options.pttlWait) await options.pttlWait();
                            if (options.pttlError) throw options.pttlError;
                            return options.pttlResult ?? -2;
                        },
                        async pExpire(key: string, milliseconds: number) {
                            expireCalls.push({ key, milliseconds });
                            order.push("pexpire");
                            if (options.expireError) throw options.expireError;
                            return options.expireResult ?? 1;
                        },
                        duplicate(): object { return { ...this, isOpen: true, on() {}, async connect() {}, destroy() {} }; },
                        async sendCommand(args: string[]) {
                            lockCommands.push([...args]);
                            if (options.lockCommandError) throw options.lockCommandError;
                            if (args[0] === "SET") return options.lockHeld ? null : "OK";
                            if (args[0] === "EVAL" && args[1].includes("PEXPIRE")) {
                                renewalCount += 1;
                                return options.loseLockOnRenewal && renewalCount > 1 ? 0 : 1;
                            }
                            if (args[0] === "EVAL" && args[1].includes("DEL")) return 1;
                            throw new Error(`Unexpected lock command: ${args[0]}`);
                        },
                        async renameNX(sourceName: string, destinationName: string) {
                            renameCalls.push({ sourceName, destinationName });
                            if (options.renameError) throw options.renameError;
                            return options.renameResult === undefined ? true : options.renameResult;
                        },
                    }),
                },
            };
        },
        async runQuery(queryGraph, query, isReadOnly, queryOptions) {
            runQueryCalls.push({ graph: queryGraph, query, isReadOnly, options: queryOptions });
            order.push("query");
            if (options.queryWait) await options.queryWait();
            if (options.queryError) throw options.queryError;
            return options.queryResult ?? { data: [{ n: 1 }] };
        },
    };

    return { selectedGraphIds, graphCalls, runQueryCalls, renameCalls, expireCalls, pttlCalls, lockCommands, order, graph };
}

function request(path: string, init?: ConstructorParameters<typeof NextRequest>[1]): NextRequest {
    return new NextRequest(`http://localhost/api/graph/${path}`, init);
}

function postRequest(path: string, body: unknown, contentType = "application/json"): NextRequest {
    return request(path, {
        method: "POST",
        headers: { "content-type": contentType },
        body: JSON.stringify(body),
    });
}

function patchRequest(path: string, body: unknown): NextRequest {
    return request(path, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
    });
}

function routeParams(graph = "graph-one") {
    return { params: Promise.resolve({ graph }) };
}

async function eventPayload(response: Response, event: "result" | "error"): Promise<unknown> {
    const stream = await response.text();
    const line = stream.split("\n").find((item) => item.startsWith("data: "));
    assert.ok(line, `Expected an SSE ${event} event`);
    assert.ok(stream.startsWith(`event: ${event}\n`));
    return JSON.parse(line.slice("data: ".length));
}

test("GET streams a read-only query with its graph and converted timeout", async () => {
    const state = harness({ queryResult: { data: [{ n: "Ada" }] } });

    const response = await GET(
        request("graph-one?query=MATCH%20(n)%20RETURN%20n&timeout=1.5"),
        routeParams(),
    );

    assert.equal(response.headers.get("content-type"), "text/event-stream");
    assert.deepEqual(await eventPayload(response, "result"), { data: [{ n: "Ada" }] });
    assert.deepEqual(state.selectedGraphIds, ["graph-one"]);
    assert.deepEqual(state.runQueryCalls.map(({ query, isReadOnly, options }) => ({ query, isReadOnly, options })), [{
        query: "MATCH (n) RETURN n",
        isReadOnly: true,
        options: { TIMEOUT: 1500 },
    }]);
});

test("GET reports missing queries and invalid timeouts through SSE errors", async (t) => {
    t.mock.method(console, "error", () => {});
    const state = harness();

    const missingQuery = await GET(request("graph-one"), routeParams());
    assert.deepEqual(await eventPayload(missingQuery, "error"), {
        message: "Missing parameter query",
        status: 400,
    });

    const invalidTimeout = await GET(
        request("graph-one?query=RETURN%201&timeout=not-a-number"),
        routeParams(),
    );
    assert.deepEqual(await eventPayload(invalidTimeout, "error"), {
        message: "Invalid parameter timeout",
        status: 400,
    });
    assert.deepEqual(state.selectedGraphIds, []);
});

test("GET forwards authentication status and code in its SSE error", async () => {
    const state = harness({
        authResponse: NextResponse.json(
            { message: "Connection expired", code: "CONNECTION_EXPIRED" },
            { status: 401 },
        ),
    });

    const response = await GET(request("graph-one?query=RETURN%201"), routeParams());

    assert.deepEqual(await eventPayload(response, "error"), {
        message: "Connection expired",
        code: "CONNECTION_EXPIRED",
        status: 401,
    });
    assert.deepEqual(state.selectedGraphIds, []);
});

test("GET returns an SSE server error when session resolution fails", async (t) => {
    t.mock.method(console, "error", () => {});
    harness({ sessionError: new Error("session unavailable") });

    const response = await GET(request("graph-one?query=RETURN%201"), routeParams());

    assert.deepEqual(await eventPayload(response, "error"), {
        message: "Internal server error",
        status: 500,
    });
});

test("GET reports query execution failures as SSE server errors", async (t) => {
    t.mock.method(console, "error", () => {});
    harness({ queryError: new Error("backend unavailable") });

    const response = await GET(
        request("graph-one?query=RETURN%201"),
        routeParams(),
    );

    assert.deepEqual(await eventPayload(response, "error"), {
        message: "Internal server error",
        status: 500,
    });
});

test("POST streams JSON queries with timeout and requested read-only mode", async () => {
    const state = harness({ queryResult: { data: [{ n: "Ada" }] } });

    const response = await POST(
        postRequest("graph-one?readOnly=true", { query: "MATCH (n) RETURN n", timeout: 2.5 }),
        routeParams(),
    );

    assert.deepEqual(await eventPayload(response, "result"), { data: [{ n: "Ada" }] });
    assert.deepEqual(state.selectedGraphIds, ["graph-one"]);
    assert.deepEqual(state.runQueryCalls.map(({ query, isReadOnly, options }) => ({ query, isReadOnly, options })), [{
        query: "MATCH (n) RETURN n",
        isReadOnly: true,
        options: { TIMEOUT: 2500 },
    }]);
});

test("POST rejects non-string query values before selecting a graph", async () => {
    const state = harness();

    const response = await POST(postRequest("graph-one", { query: 42 }), routeParams());

    assert.equal(response.status, 400);
    assert.deepEqual(await response.json(), { message: "Invalid parameter query" });
    assert.deepEqual(state.selectedGraphIds, []);
});

test("POST reports malformed JSON without selecting a graph", async (t) => {
    t.mock.method(console, "error", () => {});
    const state = harness();

    const response = await POST(
        request("graph-one", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: "{",
        }),
        routeParams(),
    );

    assert.equal(response.status, 400);
    const body = await response.json();
    assert.equal(typeof body.message, "string");
    assert.ok(body.message.length > 0);
    assert.deepEqual(state.selectedGraphIds, []);
});

test("POST create mode uses query for writable roles and roQuery for read-only roles", async () => {
    for (const [role, mode] of [["Admin", "query"], ["Read-Only", "roQuery"]] as const) {
        const state = harness({ role });

        const response = await POST(postRequest("graph-one", {}), routeParams());

        assert.equal(response.status, 200);
        assert.deepEqual(await response.json(), { message: "Graph created successfully" });
        assert.deepEqual(state.selectedGraphIds, ["graph-one"]);
        assert.deepEqual(state.graphCalls, [{ graphId: "graph-one", mode, query: "RETURN 1" }]);
    }
});

test("POST supports graph creation when the request is not JSON", async () => {
    const state = harness();

    const response = await POST(
        postRequest("graph-one", "create", "text/plain"),
        routeParams(),
    );

    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { message: "Graph created successfully" });
    assert.deepEqual(state.graphCalls, [{ graphId: "graph-one", mode: "query", query: "RETURN 1" }]);
});

test("POST reports graph creation query failures", async (t) => {
    t.mock.method(console, "error", () => {});
    const state = harness({ graphError: new Error("creation failed") });

    const response = await POST(postRequest("graph-one", {}), routeParams());

    assert.equal(response.status, 400);
    assert.deepEqual(await response.json(), { message: "creation failed" });
    assert.deepEqual(state.graphCalls, [{ graphId: "graph-one", mode: "query", query: "RETURN 1" }]);
});

test("DELETE removes the selected graph and confirms its name", async () => {
    const state = harness();

    const response = await DELETE(request("graph-one", { method: "DELETE" }), routeParams());

    assert.ok(response);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { message: "graph-one graph deleted" });
    assert.deepEqual(state.selectedGraphIds, ["graph-one"]);
    assert.deepEqual(state.graphCalls, [{ graphId: "graph-one", mode: "delete" }]);
});

test("DELETE reports graph deletion failures as bad requests", async (t) => {
    t.mock.method(console, "error", () => {});
    const state = harness({ deleteError: new Error("delete failed") });

    const response = await DELETE(request("graph-one", { method: "DELETE" }), routeParams());

    assert.ok(response);
    assert.equal(response.status, 400);
    assert.deepEqual(await response.json(), { message: "delete failed" });
    assert.deepEqual(state.selectedGraphIds, ["graph-one"]);
});

test("PATCH and DELETE do not rename or delete a demo graph when lock acquisition fails", async (t) => {
    t.mock.method(console, "error", () => {});
    const source = "tutorial-social-demo-1a2b";
    const destination = "tutorial-social-test-1a2b";
    const patchState = harness({ lockCommandError: new Error("lock unavailable") });

    const patched = await PATCH(
        patchRequest(destination, { sourceName: source }),
        routeParams(destination),
    );

    assert.equal(patched.status, 503);
    assert.deepEqual(await patched.json(), { message: "Tutorial graph operations are temporarily unavailable" });
    assert.deepEqual(patchState.renameCalls, []);
    assert.deepEqual(patchState.pttlCalls, []);

    const deleteState = harness({ lockCommandError: new Error("lock unavailable") });
    const deleted = await DELETE(request(source, { method: "DELETE" }), routeParams(source));

    assert.equal(deleted?.status, 503);
    assert.deepEqual(await deleted?.json(), { message: "Tutorial graph operations are temporarily unavailable" });
    assert.deepEqual(deleteState.graphCalls, []);
});

test("PATCH validates rename input before attempting a rename", async () => {
    const state = harness();

    const response = await PATCH(patchRequest("graph-one", { sourceName: "" }), routeParams());

    assert.equal(response.status, 400);
    assert.deepEqual(await response.json(), { message: "sourceName: Source name cannot be empty" });
    assert.deepEqual(state.renameCalls, []);
});

test("PATCH renames from the validated source to the route graph", async () => {
    const state = harness({ renameResult: true });

    const response = await PATCH(
        patchRequest("graph-one", { sourceName: "source-graph" }),
        routeParams(),
    );

    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { data: true });
    assert.deepEqual(state.renameCalls, [{
        sourceName: "source-graph",
        destinationName: "graph-one",
    }]);
});

test("PATCH reports a destination name conflict", async (t) => {
    t.mock.method(console, "error", () => {});
    const state = harness({ renameResult: null });

    const response = await PATCH(
        patchRequest("graph-one", { sourceName: "source-graph" }),
        routeParams(),
    );

    assert.equal(response.status, 400);
    assert.deepEqual(await response.json(), { message: "graph-one already exists" });
    assert.deepEqual(state.renameCalls, [{
        sourceName: "source-graph",
        destinationName: "graph-one",
    }]);
});

test("handlers return their documented server-error shape when session resolution fails", async (t) => {
    t.mock.method(console, "error", () => {});

    harness({ sessionError: new Error("session unavailable") });
    const deleted = await DELETE(request("graph-one", { method: "DELETE" }), routeParams());
    assert.ok(deleted);
    assert.equal(deleted.status, 500);
    assert.deepEqual(await deleted.json(), { message: "Internal server error" });

    harness({ sessionError: new Error("session unavailable") });
    const posted = await POST(postRequest("graph-one", {}), routeParams());
    assert.equal(posted.status, 500);
    assert.deepEqual(await posted.json(), { message: "Internal server error" });

    harness({ sessionError: new Error("session unavailable") });
    const patched = await PATCH(patchRequest("graph-one", { sourceName: "source-graph" }), routeParams());
    assert.equal(patched.status, 500);
    assert.deepEqual(await patched.json(), { message: "Internal server error" });
});

test("POST sets the expiry of a tutorial demo graph once its create query has run", async () => {
    const state = harness();
    const name = "tutorial-social-demo-1a2b";

    const response = await POST(postRequest(name, { query: "CREATE (:Person)", ttl: 1800 }), routeParams(name));

    assert.deepEqual(await eventPayload(response, "result"), { data: [{ n: 1 }] });
    assert.equal(state.runQueryCalls.length, 1);
    assert.deepEqual(state.expireCalls, [{ key: name, milliseconds: 1_800_000 }]);
    // Whether the graph exists has to be read before the query creates it.
    assert.deepEqual(state.order, ["pttl", "query", "pexpire"]);
});

test("POST returns 409 without running a TTL create when the graph lock is held", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
    t.mock.method(performance, "now", () => Date.now());
    const state = harness({ lockHeld: true });
    const name = "tutorial-social-demo-1a2b";
    const responsePromise = POST(
        postRequest(name, { query: "CREATE (:Person)", ttl: 1800 }),
        routeParams(name),
    );
    await new Promise<void>(resolve => setImmediate(resolve));
    t.mock.timers.tick(5_000);

    const response = await responsePromise;
    assert.equal(response.status, 409);
    assert.deepEqual(await response.json(), { message: "Another tutorial request is modifying this graph; retry shortly" });
    assert.deepEqual(state.pttlCalls, []);
    assert.deepEqual(state.runQueryCalls, []);
    assert.deepEqual(state.expireCalls, []);
});

test("POST returns 503 without mutating when a lock command fails", async (t) => {
    t.mock.method(console, "error", () => {});
    const state = harness({ lockCommandError: new Error("NOPERM EVAL secret") });
    const name = "tutorial-social-demo-1a2b";

    const response = await POST(
        postRequest(name, { query: "CREATE (:Person)", ttl: 1800 }),
        routeParams(name),
    );

    assert.equal(response.status, 503);
    assert.deepEqual(await response.json(), { message: "Tutorial graph operations are temporarily unavailable" });
    assert.deepEqual(state.pttlCalls, []);
    assert.deepEqual(state.runQueryCalls, []);
    assert.deepEqual(state.expireCalls, []);
});

test("POST fails closed when coordinator configuration is invalid", async (t) => {
    t.mock.method(console, "error", () => {});
    const previous = process.env.TUTORIAL_DEMO_GRAPH_COORDINATORS;
    process.env.TUTORIAL_DEMO_GRAPH_COORDINATORS = "invalid";
    try {
        const state = harness();
        const name = "tutorial-social-demo-1a2b";
        const response = await POST(postRequest(name, {}), routeParams(name));
        assert.equal(response.status, 503);
        assert.deepEqual(state.graphCalls, []);
        assert.deepEqual(state.lockCommands, []);
    } finally {
        if (previous === undefined) delete process.env.TUTORIAL_DEMO_GRAPH_COORDINATORS;
        else process.env.TUTORIAL_DEMO_GRAPH_COORDINATORS = previous;
    }
});

test("reports lost ownership as an SSE 409 without applying the TTL", async (t) => {
    t.mock.timers.enable({ apis: ["setInterval", "Date"] });
    t.mock.method(performance, "now", () => Date.now());
    t.mock.method(console, "error", () => {});
    let finishQuery!: () => void;
    let queryStarted!: () => void;
    const queryStart = new Promise<void>(resolve => { queryStarted = resolve; });
    const queryWait = new Promise<void>(resolve => { finishQuery = resolve; });
    const state = harness({
        loseLockOnRenewal: true,
        queryWait: async () => {
            queryStarted();
            await queryWait;
        },
    });
    const name = "tutorial-social-demo-1a2b";

    const response = await POST(
        postRequest(name, { query: "CREATE (:Person)", ttl: 1800 }),
        routeParams(name),
    );
    await queryStart;
    t.mock.timers.tick(10_000);
    await new Promise<void>(resolve => setImmediate(resolve));
    finishQuery();

    assert.deepEqual(await eventPayload(response, "error"), {
        message: "Tutorial graph lock was lost; changes may have been applied. Verify graph state before retrying.",
        status: 409,
    });
    assert.deepEqual(state.expireCalls, []);
});

test("does not execute a tutorial query after ownership is lost during expiry lookup", async (t) => {
    t.mock.timers.enable({ apis: ["setInterval", "Date"] });
    t.mock.method(performance, "now", () => Date.now());
    t.mock.method(console, "error", () => {});
    let finishLookup!: () => void;
    let lookupStarted!: () => void;
    const lookupStart = new Promise<void>(resolve => { lookupStarted = resolve; });
    const lookupWait = new Promise<void>(resolve => { finishLookup = resolve; });
    const state = harness({
        loseLockOnRenewal: true,
        pttlWait: async () => {
            lookupStarted();
            await lookupWait;
        },
    });
    const name = "tutorial-social-demo-1a2b";
    const response = await POST(postRequest(name, { query: "CREATE (:Person)", ttl: 1800 }), routeParams(name));
    await lookupStart;
    t.mock.timers.tick(10_000);
    await new Promise<void>(resolve => setImmediate(resolve));
    finishLookup();

    assert.deepEqual(await eventPayload(response, "error"), {
        message: "Tutorial graph lock was lost; changes may have been applied. Verify graph state before retrying.",
        status: 409,
    });
    assert.deepEqual(state.runQueryCalls, []);
    assert.deepEqual(state.expireCalls, []);
});

test("POST never gives an existing graph an expiry, whatever its name", async () => {
    for (const pttlResult of [-1, 1_500_000]) {
        const state = harness({ pttlResult });
        const name = "tutorial-social-demo-1a2b";

        const response = await POST(postRequest(name, { query: "CREATE (:Person)", ttl: 1800 }), routeParams(name));

        assert.deepEqual(await eventPayload(response, "result"), { data: [{ n: 1 }] });
        assert.equal(state.runQueryCalls.length, 1);
        assert.deepEqual(state.expireCalls, [], `pttl ${pttlResult}`);
        assert.deepEqual(state.order, ["pttl", "query"]);
    }
});

test("POST skips the expiry, and still runs the query, when it cannot tell whether the graph exists", async (t) => {
    const errors = t.mock.method(console, "error", () => {});
    const state = harness({ pttlError: new Error("NOPERM") });
    const name = "tutorial-social-demo-1a2b";

    const response = await POST(postRequest(name, { query: "CREATE (:Person)", ttl: 1800 }), routeParams(name));

    assert.deepEqual(await eventPayload(response, "result"), { data: [{ n: 1 }] });
    assert.deepEqual(state.expireCalls, []);
    assert.equal(errors.mock.calls.length, 1);
});

test("POST does not set an expiry unless a ttl is requested", async () => {
    const state = harness();
    const name = "tutorial-social-demo-1a2b";

    await (await POST(postRequest(name, { query: "RETURN 1" }), routeParams(name))).text();

    assert.deepEqual(state.expireCalls, []);
    assert.deepEqual(state.pttlCalls, []);
});

test("POST refuses writable tutorial graph queries and creation when the lock service is unavailable", async (t) => {
    t.mock.method(console, "error", () => {});
    const name = "tutorial-social-demo-1a2b";
    const requests = [
        postRequest(name, { query: "CREATE (:Person)" }),
        postRequest(name, {}),
    ];

    for (const request of requests) {
        const state = harness({ lockCommandError: new Error("NOPERM EVAL secret") });
        const response = await POST(request, routeParams(name));
        const body = await response.text();

        assert.equal(response.status, 503);
        assert.match(body, /Tutorial graph operations are temporarily unavailable/);
        assert.deepEqual(state.lockCommands.map(([command]) => command), ["SET"]);
        assert.deepEqual(state.runQueryCalls, []);
        assert.deepEqual(state.graphCalls, []);
    }
});

test("POST releases the tutorial graph lock when graph selection fails during create", async (t) => {
    t.mock.method(console, "error", () => {});
    const name = "tutorial-social-demo-1a2b";
    const state = harness({ selectGraphError: new Error("graph selection failed") });

    const response = await POST(postRequest(name, {}), routeParams(name));

    assert.equal(response.status, 400);
    assert.deepEqual(await response.json(), { message: "graph selection failed" });
    assert.ok(state.lockCommands.some(([command, script]) => command === "EVAL" && script.includes("DEL")));
});

test("POST releases the tutorial graph lock when a query request is already aborted", async (t) => {
    t.mock.timers.enable({ apis: ["setInterval"] });
    const name = "tutorial-social-demo-1a2b";
    const state = harness();
    const controller = new AbortController();
    controller.abort();

    const response = await POST(
        request(name, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ query: "CREATE (:Person)" }),
            signal: controller.signal,
        }),
        routeParams(name),
    );

    assert.equal(await response.text(), "");
    assert.deepEqual(state.runQueryCalls, []);
    assert.deepEqual(state.expireCalls, []);
    assert.ok(state.lockCommands.some(([command, script]) => command === "EVAL" && script.includes("DEL")));
});

test("POST rejects a ttl for any graph that is not a tutorial demo graph or any out-of-range ttl", async () => {
    const state = harness();
    const cases: [string, unknown][] = [
        ["graph-one", 1800],
        ["tutorial-social-demo-1a2b", 59],
        ["tutorial-social-demo-1a2b", 86_401],
        ["tutorial-social-demo-1a2b", "1800"],
        ["tutorial-social-demo-1a2b", null],
    ];

    for (const [name, ttl] of cases) {
        const response = await POST(postRequest(name, { query: "CREATE (:Person)", ttl }), routeParams(name));
        assert.equal(response.status, 400, `${name} ${String(ttl)}`);
        assert.deepEqual(await response.json(), { message: "Invalid parameter ttl" });
    }
    assert.deepEqual(state.runQueryCalls, []);
    assert.deepEqual(state.expireCalls, []);
});

test("POST rejects a ttl that is sent without a query instead of ignoring it", async () => {
    const state = harness();

    for (const [name, body] of [
        ["tutorial-social-demo-1a2b", { ttl: 1800 }],
        ["tutorial-social-demo-1a2b", { ttl: 59 }],
        ["graph-one", { ttl: 1800 }],
    ] as const) {
        const response = await POST(postRequest(name, body), routeParams(name));
        assert.equal(response.status, 400, `${name} ${JSON.stringify(body)}`);
        assert.deepEqual(await response.json(), { message: "Invalid parameter ttl" });
    }
    assert.deepEqual(state.selectedGraphIds, []);
    assert.deepEqual(state.expireCalls, []);
});

test("POST still creates a graph from an empty or ttl-free body", async () => {
    const state = harness();

    assert.equal((await POST(postRequest("graph-one", {}), routeParams("graph-one"))).status, 200);
    assert.equal((await POST(request("graph-two", { method: "POST" }), routeParams("graph-two"))).status, 200);
    assert.deepEqual(state.selectedGraphIds, ["graph-one", "graph-two"]);
});

test("POST leaves a read-only user's tutorial query without an expiry", async () => {
    const state = harness({ role: "Read-Only" });
    const name = "tutorial-social-demo-1a2b";

    await (await POST(postRequest(name, { query: "RETURN 1", ttl: 1800 }), routeParams(name))).text();

    assert.equal(state.runQueryCalls[0].isReadOnly, true);
    assert.deepEqual(state.expireCalls, []);
    assert.deepEqual(state.pttlCalls, []);
    assert.deepEqual(state.lockCommands, []);
});

test("POST sets no expiry when the create query fails", async (t) => {
    t.mock.method(console, "error", () => {});
    const state = harness({ queryError: new Error("syntax error") });
    const name = "tutorial-social-demo-1a2b";

    const response = await POST(postRequest(name, { query: "CREATE (", ttl: 1800 }), routeParams(name));

    assert.deepEqual(await eventPayload(response, "error"), { message: "Internal server error", status: 500 });
    assert.deepEqual(state.expireCalls, []);
});

test("POST still returns the query result when the expiry cannot be set", async (t) => {
    const errors = t.mock.method(console, "error", () => {});
    const state = harness({ expireError: new Error("NOPERM no permissions to run the 'pexpire' command") });
    const name = "tutorial-social-demo-1a2b";

    const response = await POST(postRequest(name, { query: "CREATE (:Person)", ttl: 1800 }), routeParams(name));

    assert.deepEqual(await eventPayload(response, "result"), { data: [{ n: 1 }] });
    assert.equal(state.expireCalls.length, 1);
    assert.equal(errors.mock.calls.length, 1);
});

test("PATCH refuses to rename a demo graph that still expires to a non-demo name", async () => {
    const state = harness({ pttlResult: 1_500_000 });

    const response = await PATCH(patchRequest("my-copy", { sourceName: "tutorial-social-demo-1a2b" }), routeParams("my-copy"));

    assert.equal(response.status, 400);
    assert.deepEqual(await response.json(), { message: "Tutorial sample graphs expire and cannot be renamed; duplicate the graph to keep a copy" });
    assert.deepEqual(state.renameCalls, []);
});

test("PATCH never renames a detected non-graph key", async () => {
    for (const message of ["WRONGTYPE Operation against a key holding the wrong kind of value", "Existing key has wrong Redis type"]) {
        for (const destination of ["my-copy", "tutorial-social-test-1a2b"]) {
            const state = harness({ pttlResult: 1_500_000, graphError: new ErrorReply(message) });
            const response = await PATCH(patchRequest(destination, { sourceName: "tutorial-social-demo-1a2b" }), routeParams(destination));
            assert.equal(response.status, 400);
            assert.deepEqual(await response.json(), { message: "Source key is not a graph" });
            assert.deepEqual(state.renameCalls, []);
        }
    }
});

test("PATCH never renames a persistent tutorial-named non-graph key", async () => {
    for (const message of ["WRONGTYPE Operation against a key holding the wrong kind of value", "Existing key has wrong Redis type"]) {
        const state = harness({ pttlResult: -1, graphError: new ErrorReply(message) });
        const response = await PATCH(patchRequest("my-copy", { sourceName: "tutorial-social-demo-1a2b" }), routeParams("my-copy"));
        assert.equal(response.status, 400);
        assert.deepEqual(await response.json(), { message: "Source key is not a graph" });
        assert.deepEqual(state.renameCalls, []);
    }
});

test("PATCH still renames a demo graph without an expiry, a demo graph to a demo name, and any other graph without asking about expiry", async () => {
    const withoutExpiry = harness({ pttlResult: -1 });
    assert.equal((await PATCH(patchRequest("my-copy", { sourceName: "tutorial-social-demo-1a2b" }), routeParams("my-copy"))).status, 200);
    assert.deepEqual(withoutExpiry.renameCalls, [{ sourceName: "tutorial-social-demo-1a2b", destinationName: "my-copy" }]);

    const toDemo = harness({ pttlResult: 1_500_000 });
    assert.equal((await PATCH(patchRequest("tutorial-social-test-1a2b", { sourceName: "tutorial-social-demo-1a2b" }), routeParams("tutorial-social-test-1a2b"))).status, 200);
    assert.equal(toDemo.renameCalls.length, 1);

    const ordinary = harness({ pttlResult: 1_500_000 });
    assert.equal((await PATCH(patchRequest("renamed", { sourceName: "graph-one" }), routeParams("renamed"))).status, 200);
    assert.equal(ordinary.renameCalls.length, 1);
    assert.deepEqual(ordinary.pttlCalls, []);
});
