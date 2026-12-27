import test, { after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { NextRequest, NextResponse } from "next/server.js";

const routeUrl = import.meta.resolve("./route.ts");
const authModule = "data:text/javascript,export async function getClient(request) { return globalThis.__modelRouteSession(request); }";
const catalogModule = "data:text/javascript,export class TextToCypher { constructor(options) { this.options = options; } async listModelsByProvider(provider) { return globalThis.__modelRouteCatalog(this.options, provider); } }";

declare global {
    var __modelRouteSession: ((request: Request) => Promise<unknown>) | undefined;
    var __modelRouteCatalog: ((options: { model: string; apiKey: string }, provider: string) => string[]) | undefined;
}

registerHooks({
    resolve(specifier, context, nextResolve) {
        if (context.parentURL === routeUrl) {
            if (specifier === "../../auth/[...nextauth]/options") return { url: authModule, shortCircuit: true };
            if (specifier === "@falkordb/text-to-cypher") return { url: catalogModule, shortCircuit: true };
            if (specifier === "next/server") return nextResolve("next/server.js", context);
            if (specifier === "../../utils") return nextResolve(new URL("../../utils.ts", import.meta.url).href, context);
            if (specifier === "@/lib/ai-provider-utils") return nextResolve(new URL("../../../../lib/ai-provider-utils.ts", import.meta.url).href, context);
            if (specifier === "@/lib/local-llm-utils") return nextResolve(new URL("../../../../lib/local-llm-utils.ts", import.meta.url).href, context);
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

const { GET, POST } = await import("./route.ts");
const session = () => { globalThis.__modelRouteSession = async () => ({ user: { host: "localhost", port: 6379 } }); };
const post = (body: object, signal?: AbortSignal) => new NextRequest("http://localhost/api/chat/models", {
    method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json" }, signal,
});
after(() => {
    delete globalThis.__modelRouteSession;
    delete globalThis.__modelRouteCatalog;
});

test("lists the catalog, optionally filtered by provider", async () => {
    session();
    globalThis.__modelRouteCatalog = ({ model, apiKey }, provider) => {
        // Otherwise the library would use the server's own key for the provider.
        assert.deepEqual({ model, apiKey }, { model: `${provider.toLowerCase()}::catalog`, apiKey: "" });
        if (provider === "ollama") throw new Error("not running");
        return [`${provider}-model`];
    };
    assert.deepEqual(await (await GET(new NextRequest("http://localhost/api/chat/models"))).json(), { models: [
        "openai-model", "gemini::gemini-model", "anthropic::anthropic-model", "groq::groq-model",
        "cohere::cohere-model", "deepseek::deepseek-model", "xai::xai-model",
    ] });
    assert.deepEqual(await (await GET(new NextRequest("http://localhost/api/chat/models?provider=Groq"))).json(), { models: ["Groq-model"] });
});

test("rejects unauthenticated catalog and live model requests", async () => {
    globalThis.__modelRouteSession = async () => NextResponse.json({ message: "Unauthorized" }, { status: 401 });
    for (const response of [await GET(new NextRequest("http://localhost/api/chat/models")), await POST(post({ key: "sk-test" }))]) {
        assert.equal(response.status, 401);
        assert.deepEqual(await response.json(), { error: "Unauthorized" });
    }
});

test("fetches, filters, sorts and prefixes live provider models", async (t) => {
    session();
    const cases = [
        { key: "sk-test", url: "https://api.openai.com/v1/models", headers: { authorization: "Bearer sk-test" }, payload: { data: [{ id: "z" }, {}, { id: "a" }] }, expected: ["openai::a", "openai::z"] },
        { key: "gsk_test", url: "https://api.groq.com/openai/v1/models", headers: { authorization: "Bearer gsk_test" }, payload: { data: [{ id: "z" }, { id: "a" }] }, expected: ["groq::a", "groq::z"] },
        { key: "xai-test", url: "https://api.x.ai/v1/models", headers: { authorization: "Bearer xai-test" }, payload: { data: [{ id: "z" }, { id: "a" }] }, expected: ["xai::a", "xai::z"] },
        { key: "sk-ant-test", url: "https://api.anthropic.com/v1/models", headers: { "x-api-key": "sk-ant-test", "anthropic-version": "2023-06-01" }, payload: { data: [{ id: "z" }, {}, { id: "a" }] }, expected: ["anthropic::a", "anthropic::z"] },
        { key: "AIza-test", url: "https://generativelanguage.googleapis.com/v1beta/models", headers: { "x-goog-api-key": "AIza-test" }, payload: { models: [{ name: "models/z", supportedGenerationMethods: ["generateContent"] }, { name: "models/ignored", supportedGenerationMethods: ["embedContent"] }, { name: "models/a", supportedGenerationMethods: ["generateContent"] }] }, expected: ["gemini::a", "gemini::z"] },
    ];
    let responsePayload: object = {};
    let requestedUrl = "";
    let requestInit: RequestInit | undefined;
    t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
        requestedUrl = String(input);
        requestInit = init;
        return Response.json(responsePayload);
    });
    for (const item of cases) {
        responsePayload = item.payload;
        const response = await POST(post({ key: ` ${item.key} ` }));
        assert.equal(response.status, 200);
        assert.equal(requestedUrl, item.url);
        assert.equal(requestInit?.method, "GET");
        assert.equal(requestInit?.cache, "no-store");
        for (const [name, value] of Object.entries(item.headers)) {
            assert.equal(new Headers(requestInit?.headers).get(name), value);
        }
        assert.deepEqual(await response.json(), { models: item.expected });
    }
});

test("fetches local models from normalized loopback endpoints", async (t) => {
    session();
    let requestedUrl = "";
    let payload: object = {};
    t.mock.method(globalThis, "fetch", async (input: string | URL | Request) => {
        requestedUrl = String(input);
        return Response.json(payload);
    });
    payload = { models: [{ name: "z" }, {}, { name: "a" }] };
    const ollama = await POST(post({ source: "local", endpoint: "http://127.0.0.1:11434/" }));
    assert.equal(requestedUrl, "http://127.0.0.1:11434/api/tags");
    assert.deepEqual(await ollama.json(), { models: ["ollama::a", "ollama::z"], providerName: "Ollama" });
    payload = { data: [{ id: "z" }, { id: "a" }] };
    const lmstudio = await POST(post({ source: "local", localProvider: "lmstudio", endpoint: "http://localhost:1234" }));
    assert.equal(requestedUrl, "http://localhost:1234/v1/models");
    assert.deepEqual(await lmstudio.json(), { models: ["openai::a", "openai::z"], providerName: "LM Studio" });
});

test("refuses to follow a redirect off a local endpoint, with redirect: manual", async (t) => {
    session();
    // A failed cancel still gives the fixed refusal, not the cancel's error.
    for (const failing of [false, true]) {
        t.mock.method(console, "error", () => {});
        let init: RequestInit | undefined;
        let cancelled = false;
        t.mock.method(globalThis, "fetch", async (_input: string | URL | Request, opts?: RequestInit) => {
            init = opts;
            const body = new ReadableStream({
                cancel() {
                    cancelled = true;
                    if (failing) throw new Error("socket already closed");
                },
            });
            return new Response(body, { status: 302, headers: { Location: "http://169.254.169.254/" } });
        });
        const response = await POST(post({ source: "local", endpoint: "http://127.0.0.1:18080" }));
        assert.equal(init?.redirect, "manual", String(failing));
        assert.equal(response.status, 502, String(failing));
        assert.match((await response.json()).error, /tried to redirect; refusing to follow/, String(failing));
        // The refused response's body is released rather than left holding the connection.
        assert.equal(cancelled, true, String(failing));
        t.mock.restoreAll();
    }
});

test("validates keys and rejects non-loopback local endpoints", async (t) => {
    session();
    t.mock.method(console, "error", () => {});
    const missing = await POST(post({ key: " " }));
    assert.equal(missing.status, 400);
    assert.deepEqual(await missing.json(), { error: "API key is required to load live models" });
    const unknown = await POST(post({ key: "unsupported" }));
    assert.equal(unknown.status, 500);
    assert.match((await unknown.json()).error, /Could not detect the provider/);
    const invalid = await POST(post({ source: "local", endpoint: "http://example.com" }));
    assert.equal(invalid.status, 500);
    assert.match((await invalid.json()).error, /localhost or 127\.0\.0\.1/);
});

test("reports session failures for catalog and live requests", async (t) => {
    t.mock.method(console, "error", () => {});
    globalThis.__modelRouteSession = async () => { throw new Error("session unavailable"); };
    const catalog = await GET(new NextRequest("http://localhost/api/chat/models"));
    assert.equal(catalog.status, 500);
    assert.deepEqual(await catalog.json(), { error: "Internal server error" });
    const live = await POST(post({ key: "sk-test" }));
    assert.equal(live.status, 500);
    assert.deepEqual(await live.json(), { error: "session unavailable" });
});

test("maps upstream failures without exposing provider response bodies", async (t) => {
    session();
    t.mock.method(console, "error", () => {});
    let upstreamStatus = 401;
    t.mock.method(globalThis, "fetch", async () => new Response("private upstream body", { status: upstreamStatus }));
    for (const [status, expected, message] of [[401, 400, /rejected this API key/], [403, 400, /rejected this API key/], [429, 429, /Could not load live/], [503, 502, /Could not load live/]] as const) {
        upstreamStatus = status;
        const response = await POST(post({ key: "sk-test" }));
        assert.equal(response.status, expected);
        const body = await response.json();
        assert.match(body.error, message);
        assert.doesNotMatch(body.error, /private upstream body/);
    }
    upstreamStatus = 502;
    const local = await POST(post({ source: "local" }));
    assert.equal(local.status, 500);
    assert.match((await local.json()).error, /Could not load local Ollama models \(502\)/);
});

test("reports local connection failures and cancelled requests", async (t) => {
    session();
    const controller = new AbortController();
    t.mock.method(globalThis, "fetch", async (_input: string | URL | Request, init?: RequestInit) => {
        if (init?.signal) {
            return await new Promise<Response>((_resolve, reject) => {
                init.signal?.addEventListener("abort", () => reject(init.signal?.reason), { once: true });
                controller.abort();
            });
        }
        throw new Error("unreachable");
    });
    const cancelled = await POST(post({ key: "sk-test" }, controller.signal));
    assert.equal(cancelled.status, 499);
    assert.deepEqual(await cancelled.json(), { error: "Model request was cancelled." });
    t.mock.method(globalThis, "fetch", async () => { throw new Error("connection refused"); });
    const unavailable = await POST(post({ source: "local" }));
    assert.equal(unavailable.status, 503);
    assert.match((await unavailable.json()).error, /Could not connect to Ollama at http:\/\/localhost:11434/);
});

test("times out stalled live model requests", async (t) => {
    session();
    t.mock.method(console, "error", () => {});
    t.mock.timers.enable({ apis: ["setTimeout"] });
    let markFetchStarted!: () => void;
    const fetchStarted = new Promise<void>(resolve => { markFetchStarted = resolve; });
    let fetchSignal: AbortSignal | null | undefined;
    t.mock.method(globalThis, "fetch", async (_input: string | URL | Request, init?: RequestInit) => {
        fetchSignal = init?.signal;
        markFetchStarted();
        return await new Promise<Response>((_resolve, reject) => {
            fetchSignal?.addEventListener("abort", () => reject(fetchSignal?.reason), { once: true });
        });
    });

    const pending = POST(post({ key: "sk-test" }));
    await fetchStarted;
    t.mock.timers.tick(3_999);
    let settled = false;
    void pending.then(() => { settled = true; });
    await Promise.resolve();
    assert.equal(settled, false);

    t.mock.timers.tick(1);
    const response = await pending;
    assert.equal(response.status, 504);
    assert.deepEqual(await response.json(), {
        error: "Timed out loading live OpenAI models. Check the endpoint and try again.",
    });
});

test("passes on a temporary refusal as 503 instead of calling it unauthorized", async () => {
    globalThis.__modelRouteSession = async () => NextResponse.json({ message: "Please try again." }, { status: 503 });
    for (const response of [await GET(new NextRequest("http://localhost/api/chat/models")), await POST(post({ source: "local" }))]) {
        assert.equal(response.status, 503);
        assert.deepEqual(await response.json(), { error: "Please try again." });
    }
});

test("passes on the empty answer to an abandoned request", async () => {
    globalThis.__modelRouteSession = async () => new NextResponse(null, { status: 499 });
    for (const response of [await GET(new NextRequest("http://localhost/api/chat/models")), await POST(post({ source: "local" }))]) {
        assert.equal(response.status, 499);
        assert.equal(await response.text(), "");
    }
});
