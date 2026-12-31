import assert from "node:assert/strict";
import test, { after } from "node:test";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { fileURLToPath } from "node:url";
import { NextRequest, NextResponse } from "next/server.js";
import ts from "typescript";
import replaceEnv, { tokenStorageEnv } from "../test-env.ts";

type ChatFixture = {
    session: unknown;
    authError?: Error;
    constructorCalls: unknown[];
    calls: Array<{ mode: string; graph: string; question: string }>;
    result: Record<string, unknown>;
};

declare global {
    var __chatRouteFixture: ChatFixture;
}

const routeUrl = import.meta.resolve("./route.tsx");
const authModule = "data:text/javascript,export async function getClient() { const f = globalThis.__chatRouteFixture; if (f.authError) throw f.authError; return f.session; }";
const textModule = "data:text/javascript,export class TextToCypher { constructor(options) { globalThis.__chatRouteFixture.constructorCalls.push(options); } async cypherOnly(graph, question) { const f = globalThis.__chatRouteFixture; f.calls.push({ mode: 'cypher', graph, question }); return f.result; } async textToCypher(graph, question) { const f = globalThis.__chatRouteFixture; f.calls.push({ mode: 'answer', graph, question }); return f.result; } }";
const hooks = registerHooks({
    resolve(specifier, context, nextResolve) {
        if (context.parentURL === routeUrl) {
            if (specifier === "../auth/[...nextauth]/options") return { url: authModule, shortCircuit: true };
            if (specifier === "@falkordb/text-to-cypher") return { url: textModule, shortCircuit: true };
            if (specifier === "next/server") return nextResolve("next/server.js", context);
            const aliases: Record<string, string> = {
                "@/lib/ai-provider-utils": "../../../lib/ai-provider-utils.ts",
                "@/lib/local-llm-utils": "../../../lib/local-llm-utils.ts",
                "@/lib/tokenStorageGraph": "../../../lib/tokenStorageGraph.ts",
                "@/app/utils": "../../utils.ts",
                "../validate-body": "../validate-body.ts",
                "../utils": "../utils.ts",
                "./errorMessage": "./errorMessage.ts",
            };
            if (aliases[specifier]) return nextResolve(new URL(aliases[specifier], import.meta.url).href, context);
        }
        return nextResolve(specifier, context);
    },
    load(url, context, nextLoad) {
        if (url === routeUrl) {
            const source = ts.transpileModule(readFileSync(new URL(url), "utf8"), {
                fileName: fileURLToPath(url),
                compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022, inlineSourceMap: true, inlineSources: true },
            }).outputText;
            return { format: "module", source, shortCircuit: true };
        }
        return nextLoad(url, context);
    },
});
const { POST } = await import("./route.tsx");
after(() => { Reflect.deleteProperty(globalThis, "__chatRouteFixture"); hooks.deregister(); });

const body = {
    messages: [{ role: "user", content: "Show people" }],
    graphName: "people",
    model: "openai::gpt-4o",
    key: "sk-test",
};
const request = (value: string) => new NextRequest("https://app.example/api/chat", {
    method: "POST",
    headers: { "content-type": "application/json", origin: "https://app.example", host: "app.example" },
    body: value,
});
const post = (value: unknown) => POST(request(JSON.stringify(value)));

function fixture(options: { graphs?: readonly string[]; rows?: readonly unknown[]; moduleVersion?: number; modules?: readonly { name: string; ver?: number }[]; moduleError?: boolean } = {}) {
    const graphQueries: string[] = [];
    const client = {
        connection: Promise.resolve({
            moduleList: async () => {
                if (options.moduleError) throw new Error("module list failed");
                if (options.modules) return options.modules;
                return options.moduleVersion === undefined ? [] : [{ name: "graph", ver: options.moduleVersion }];
            },
        }),
        list: async () => options.graphs ?? ["people"],
        selectGraph: (name: string) => {
            assert.equal(name, "people");
            return { roQuery: async (query: string) => { graphQueries.push(query); return { data: options.rows ?? [{ value: 1 }] }; } };
        },
    };
    const current: ChatFixture = {
        session: { user: { host: "db.example", port: 6379 }, client },
        constructorCalls: [],
        calls: [],
        result: { status: "success", cypherQuery: "MATCH (n) RETURN n", answer: "People", confidence: 0 },
    };
    globalThis.__chatRouteFixture = current;
    return { current, graphQueries };
}

test("chat rejects authentication failures and malformed or invalid request bodies", async (t) => {
    t.mock.method(console, "error", () => {});
    const { current } = fixture();
    const denied = NextResponse.json({ message: "Unauthorized" }, { status: 401 });
    current.session = denied;
    assert.strictEqual(await post(body), denied);
    current.authError = new Error("auth unavailable");
    const authFailure = await post(body);
    assert.equal(authFailure.status, 500);
    assert.deepEqual(await authFailure.json(), { error: "Internal server error" });
    delete current.authError;
    current.session = { user: { host: "db.example", port: 6379 } };
    const invalidJson = await POST(request("{"));
    assert.equal(invalidJson.status, 400);
    assert.equal(await invalidJson.text(), "Invalid JSON body");
    for (const invalid of [{}, { ...body, messages: [] }, { ...body, graphName: "" }]) {
        const response = await post(invalid);
        assert.equal(response.status, 400);
        assert.ok((await response.json()).error);
    }
    assert.equal(current.constructorCalls.length, 0);
});

test("chat rejects missing and mismatched hosted credentials before creating an AI client", async (t) => {
    t.mock.method(console, "error", () => {});
    const { current } = fixture();
    for (const [input, expected] of [
        [{ ...body, key: "" }, /API key error/],
        [{ ...body, model: "anthropic::claude", key: "sk-test" }, /Model\/API key mismatch/],
        [{ ...body, modelSource: "local", localEndpoint: "http://example.com" }, /localhost|127\.0\.0\.1/],
    ] as const) {
        const response = await post(input);
        assert.equal(response.status, 400);
        assert.match((await response.json()).error, expected);
    }
    assert.equal(current.constructorCalls.length, 0);
});

test("chat reports missing user messages, absent graphs, and empty graphs without calling the model", async (t) => {
    t.mock.method(console, "error", () => {});
    for (const [input, setup, expected] of [
        [{ ...body, messages: [{ role: "assistant", content: "answer" }] }, {}, /No user messages found/],
        [body, { graphs: [] }, /Graph not found/],
        [body, { rows: [] }, /graph is empty/i],
    ] as const) {
        const { current } = fixture(setup);
        const response = await post(input);
        assert.equal(response.status, 400);
        assert.match((await response.json()).error, expected);
        assert.deepEqual(current.calls, []);
    }
});

test("chat maps model authentication and generation errors to distinct HTTP statuses", async (t) => {
    t.mock.method(console, "error", () => {});
    for (const [message, status, expected] of [
        ["invalid_api_key", 401, /Invalid OpenAI API key/],
        ["Text-to-Cypher failed", 422, /Unable to generate/],
    ] as const) {
        const { current } = fixture();
        current.result = { status: "error", error: message };
        const response = await post(body);
        assert.equal(response.status, status);
        assert.match((await response.json()).error, expected);
        assert.equal(current.calls.length, 1);
    }
});

test("chat uses the last user message, read-only graph check, and preserves zero confidence", async () => {
    const { current, graphQueries } = fixture();
    const response = await post({
        ...body,
        cypherOnly: true,
        messages: [{ role: "user", content: "old" }, { role: "assistant", content: "reply" }, { role: "user", content: "latest" }],
    });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), {
        cypherQuery: "MATCH (n) RETURN n", cypherResult: null, answer: "People", confidence: 0, tokenUsage: null,
    });
    assert.deepEqual(graphQueries, ["MATCH (n) RETURN 1 LIMIT 1"]);
    assert.deepEqual(current.calls, [{ mode: "cypher", graph: "people", question: "latest" }]);
});

test("chat forwards UDF context only when the graph module supports it", async () => {
    const udfs = [{ name: "library", functions: [{ name: "fn" }] }, { name: "empty", functions: [] }];
    for (const [setup, expected] of [
        [{ moduleVersion: 41600 }, [udfs[0]]],
        [{ moduleVersion: 41599 }, undefined],
        [{ modules: [{ name: "search", ver: 99999 }] }, undefined],
        [{ moduleError: true }, undefined],
    ] as const) {
        const { current } = fixture(setup);
        const response = await post({ ...body, udfs });
        assert.equal(response.status, 200);
        assert.equal(current.calls[0].mode, "answer");
        assert.deepEqual((current.constructorCalls[0] as { udfs?: unknown }).udfs, expected);
    }
});

test("chat treats the token graph as missing while tokens are stored in FalkorDB", async (t) => {
    t.mock.method(console, "error", () => {});
    replaceEnv(t, tokenStorageEnv(true));
    const { current, graphQueries } = fixture({ graphs: ["people", "token_management"] });

    const response = await post({ ...body, graphName: "token_management" });

    assert.equal(response.status, 400);
    assert.match((await response.json()).error, /Graph not found/);
    assert.deepEqual(graphQueries, []);
    assert.deepEqual(current.calls, []);
});
