import { describe, it, mock } from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server.js";
import type { Graph } from "falkordb";
import { runQuery } from "./run-query.ts";
import {
    buildFalkorDBConnection,
    corsPreflight,
    enableAutoNextAuthUrl,
    getCorsHeaders,
    getRequestOrigin,
    isOriginAllowed,
    isRequestOriginTrusted,
    rejectUntrustedOrigin,
    resolveGraphReadOnly,
    resolveReadOnly,
    resolveAllowedOrigins,
    shouldUseSecureCookies,
    writeGetClientErrorAsSSE,
} from "./utils.ts";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

type MockResult = { data: string };
const OK: MockResult = { data: "ok" };

function makeGraph({
    queryResult = OK,
    roQueryResult = OK,
    queryError,
}: {
    queryResult?: MockResult;
    roQueryResult?: MockResult;
    queryError?: Error;
} = {}): { graph: Graph; querySpy: ReturnType<typeof mock.fn>; roQuerySpy: ReturnType<typeof mock.fn> } {
    const querySpy = mock.fn(async () => {
        if (queryError) throw queryError;
        return queryResult;
    });
    const roQuerySpy = mock.fn(async () => roQueryResult);

    const graph = { query: querySpy, roQuery: roQuerySpy } as unknown as Graph;
    return { graph, querySpy, roQuerySpy };
}

async function readSSEEvent(response: Response): Promise<string> {
    const chunks: Uint8Array[] = [];
    const writer = new WritableStream<Uint8Array>({
        write(chunk) {
            chunks.push(chunk);
        },
    }).getWriter();
    await writeGetClientErrorAsSSE(response, writer, new TextEncoder());
    await writer.closed;
    return chunks.map((chunk) => new TextDecoder().decode(chunk)).join("");
}

describe("API connection and origin utilities", () => {
    it("preserves explicit connection URLs and encodes credentials for constructed TLS URLs", () => {
        assert.equal(
            buildFalkorDBConnection({ host: "db.example", port: 6380, url: "redis://custom.example:6381" }),
            "redis://custom.example:6381",
        );
        assert.equal(
            buildFalkorDBConnection({
                host: "db.example", port: 6380, username: "user@team", password: "p:/ word", tls: true,
            }),
            "falkors://user%40team:p%3A%2F%20word@db.example:6380",
        );
        assert.equal(
            buildFalkorDBConnection({ host: "db.example", port: 6379, username: "user" }),
            "falkor://db.example:6379",
        );
    });

    it("uses forwarded origin headers only when trusted and rejects unsafe values", (t) => {
        const previous = process.env.TRUST_PROXY_HEADERS;
        t.after(() => {
            if (previous === undefined) delete process.env.TRUST_PROXY_HEADERS;
            else process.env.TRUST_PROXY_HEADERS = previous;
        });
        const request = new Request("http://internal.example/api", {
            headers: {
                host: "internal.example",
                "x-forwarded-host": "public.example, proxy.example",
                "x-forwarded-proto": "https, http",
            },
        });
        delete process.env.TRUST_PROXY_HEADERS;
        assert.equal(getRequestOrigin(request), "http://internal.example");
        process.env.TRUST_PROXY_HEADERS = "true";
        assert.equal(getRequestOrigin(request), "https://public.example");
        assert.equal(getRequestOrigin(new Request("http://internal.example/api", {
            headers: { host: "internal.example", "x-forwarded-host": "attacker.example/path" },
        })), null);
        assert.equal(getRequestOrigin(new Request("http://internal.example/api", {
            headers: { host: "internal.example", "x-forwarded-proto": "ftp" },
        })), null);
        assert.equal(getRequestOrigin(), null);
    });

    it("selects secure cookies from configured URLs or the trusted request origin", (t) => {
        const keys = ["AUTH_URL", "NEXTAUTH_URL", "TRUST_PROXY_HEADERS"] as const;
        const previous = keys.map((key) => process.env[key]);
        t.after(() => {
            keys.forEach((key, index) => {
                const value = previous[index];
                if (value === undefined) delete process.env[key];
                else process.env[key] = value;
            });
        });
        const request = new Request("http://internal.example/api", {
            headers: { host: "internal.example", "x-forwarded-host": "public.example", "x-forwarded-proto": "https" },
        });
        delete process.env.AUTH_URL;
        process.env.NEXTAUTH_URL = "auto";
        delete process.env.TRUST_PROXY_HEADERS;
        assert.equal(shouldUseSecureCookies(request), false);
        process.env.TRUST_PROXY_HEADERS = "true";
        assert.equal(shouldUseSecureCookies(request), true);
        process.env.AUTH_URL = "http://public.example";
        process.env.NEXTAUTH_URL = "http://public.example";
        assert.equal(shouldUseSecureCookies(request), false);
        process.env.AUTH_URL = "https://public.example";
        assert.equal(shouldUseSecureCookies(request), true);
    });

    it("enables host trust only for auto mode without overriding an explicit setting", (t) => {
        const previousUrl = process.env.NEXTAUTH_URL;
        const previousTrust = process.env.AUTH_TRUST_HOST;
        t.after(() => {
            if (previousUrl === undefined) delete process.env.NEXTAUTH_URL;
            else process.env.NEXTAUTH_URL = previousUrl;
            if (previousTrust === undefined) delete process.env.AUTH_TRUST_HOST;
            else process.env.AUTH_TRUST_HOST = previousTrust;
        });
        delete process.env.AUTH_TRUST_HOST;
        process.env.NEXTAUTH_URL = "https://app.example";
        enableAutoNextAuthUrl();
        assert.equal(process.env.AUTH_TRUST_HOST, undefined);
        process.env.NEXTAUTH_URL = "auto";
        enableAutoNextAuthUrl();
        assert.equal(process.env.AUTH_TRUST_HOST, "true");
        process.env.AUTH_TRUST_HOST = "false";
        enableAutoNextAuthUrl();
        assert.equal(process.env.AUTH_TRUST_HOST, "false");
    });

    it("resolves read-only mode from the request, user role, or tutorial graph", () => {
        const writableRequest = new NextRequest("https://app.example/api/graph");
        const readOnlyRequest = new NextRequest("https://app.example/api/graph?readOnly=true");

        assert.equal(resolveReadOnly(writableRequest, "Admin"), false);
        assert.equal(resolveReadOnly(readOnlyRequest, "Admin"), true);
        assert.equal(resolveReadOnly(writableRequest, "Read-Only"), true);
        assert.equal(resolveGraphReadOnly(writableRequest, "Admin", "tutorial-social-demo-example"), true);
        assert.equal(resolveGraphReadOnly(readOnlyRequest, "Admin", "customer-graph"), true);
        assert.equal(resolveGraphReadOnly(writableRequest, "Admin", "customer-graph"), false);
    });

    it("rejects missing, malformed, and non-web request origins", () => {
        assert.equal(isOriginAllowed(undefined), false);
        assert.equal(isOriginAllowed("not an origin"), false);

        const requestWithUrl = (url: string) => new Proxy(
            new Request("http://internal.example/api", { headers: { host: "internal.example" } }),
            {
                get(target, property) {
                    if (property === "url") return url;
                    return Reflect.get(target, property, target);
                },
            },
        );
        assert.equal(getRequestOrigin(requestWithUrl("not a URL")), null);
        assert.equal(getRequestOrigin(requestWithUrl("ftp://internal.example/api")), null);
    });

    it("answers CORS preflights with an empty success response", async (t) => {
        const previous = process.env.ALLOWED_ORIGINS;
        t.after(() => {
            if (previous === undefined) delete process.env.ALLOWED_ORIGINS;
            else process.env.ALLOWED_ORIGINS = previous;
        });
        process.env.ALLOWED_ORIGINS = "https://frontend.example";

        const response = await corsPreflight(new Request("https://api.example/api/graph", {
            method: "OPTIONS",
            headers: { host: "api.example", origin: "https://frontend.example" },
        }));

        assert.equal(response.status, 204);
        assert.equal(await response.text(), "");
        assert.equal(response.headers.get("Access-Control-Allow-Origin"), "https://frontend.example");
        assert.equal(response.headers.get("Access-Control-Allow-Headers"), "Content-Type, Authorization, X-Connection-Id");
    });

    it("returns a JSON 400 for untrusted origins without granting CORS access", async (t) => {
        const previous = process.env.ALLOWED_ORIGINS;
        t.after(() => {
            if (previous === undefined) delete process.env.ALLOWED_ORIGINS;
            else process.env.ALLOWED_ORIGINS = previous;
        });
        process.env.ALLOWED_ORIGINS = "https://frontend.example";

        const response = rejectUntrustedOrigin(new Request("https://api.example/api/graph", {
            method: "POST",
            headers: { host: "api.example", origin: "https://attacker.example" },
        }));

        assert.equal(response.status, 400);
        assert.deepEqual(await response.json(), { message: "Untrusted request origin" });
        assert.equal(response.headers.get("Access-Control-Allow-Origin"), null);
        assert.equal(response.headers.get("Vary"), "Origin");
    });
});

// ---------------------------------------------------------------------------
// runQuery
// ---------------------------------------------------------------------------

describe("runQuery", () => {
    // ------------------------------------------------------------------
    // isReadOnly = true  →  always use roQuery (replica or Read-Only user)
    // ------------------------------------------------------------------
    it("uses roQuery when isReadOnly is true", async () => {
        const { graph, querySpy, roQuerySpy } = makeGraph();
        await runQuery(graph, "MATCH (n) RETURN n", true);
        assert.equal(roQuerySpy.mock.callCount(), 1);
        assert.equal(querySpy.mock.callCount(), 0);
    });

    describe("isRequestOriginTrusted", () => {
        const envKeys = ["ALLOWED_ORIGINS", "AUTH_URL", "NEXTAUTH_URL", "TRUST_PROXY_HEADERS"] as const;

        it("honors explicit origin restrictions even when Host equals Origin in auto mode", (t) => {
            const previous = { ...process.env };
            t.after(() => { process.env = previous; });
            process.env.AUTH_URL = "auto";
            process.env.NEXTAUTH_URL = "auto";
            process.env.ALLOWED_ORIGINS = "https://allowed.example";
            for (const origin of ["https://unlisted.example", "https://allowed.example"]) {
                const request = new Request(`${origin}/api/graph`, {
                    method: "POST", headers: { host: new URL(origin).host, origin },
                });
                assert.equal(isRequestOriginTrusted(request), origin === "https://allowed.example");
            }
        });

        it("allows explicit cross-origin frontends without requiring the API host in the caller list", (t) => {
            const previous = { ...process.env };
            t.after(() => { process.env = previous; });
            process.env.NEXTAUTH_URL = "auto";
            process.env.ALLOWED_ORIGINS = "https://frontend.example";
            const request = new Request("https://api.example/api/graph", {
                method: "POST",
                headers: { host: "api.example", origin: "https://frontend.example" },
            });
            assert.equal(isRequestOriginTrusted(request), true);
            assert.equal(getCorsHeaders(request)["Access-Control-Allow-Origin"], "https://frontend.example");
            assert.equal(isRequestOriginTrusted(new Request(request, {
                headers: { host: "api.example", origin: "https://api.example" },
            })), false);
        });

        it("requires explicit configuration for cross-origin localhost callers in auto mode", (t) => {
            const previous = { ...process.env };
            t.after(() => { process.env = previous; });
            delete process.env.ALLOWED_ORIGINS;
            process.env.NEXTAUTH_URL = "auto";
            for (const origin of ["http://localhost:3000", "http://127.0.0.1:3000", "http://localhost:3001"]) {
                const request = new Request("http://localhost:3001/api/graph", {
                    method: "POST", headers: { host: "localhost:3001", origin, "sec-fetch-site": "same-origin" },
                });
                const sameOrigin = origin === "http://localhost:3001";
                assert.equal(isRequestOriginTrusted(request), sameOrigin);
                assert.equal(isOriginAllowed(origin, request), sameOrigin);
                assert.equal(Boolean(getCorsHeaders(request)["Access-Control-Allow-Origin"]), sameOrigin);
            }
            process.env.ALLOWED_ORIGINS = "http://localhost:3000";
            const request = new Request("http://localhost:3001/api/graph", {
                method: "POST", headers: { host: "localhost:3001", origin: "http://localhost:3000" },
            });
            assert.equal(isRequestOriginTrusted(request), true);
            assert.equal(getCorsHeaders(request)["Access-Control-Allow-Credentials"], "true");
        });

        it("does not override an untrusted or malformed Origin with Fetch Metadata", (t) => {
            const previous = { ...process.env };
            t.after(() => { process.env = previous; });
            process.env.ALLOWED_ORIGINS = "";
            process.env.AUTH_URL = "https://app.example";
            for (const origin of ["https://attacker.example", "null", "malformed"]) {
                assert.equal(isRequestOriginTrusted(new Request("https://app.example/api/graph", {
                    method: "POST",
                    headers: { host: "app.example", origin, "sec-fetch-site": "same-origin" },
                })), false);
            }
        });

        it("trusts the configured app URL origin behind a proxy that rewrites Host", (t) => {
            const previous = { ...process.env };
            t.after(() => { process.env = previous; });
            delete process.env.ALLOWED_ORIGINS;
            delete process.env.NEXTAUTH_URL;
            delete process.env.TRUST_PROXY_HEADERS;
            process.env.AUTH_URL = "https://app.example/browser";
            const request = (origin: string, host = "upstream:3000") => new Request("http://upstream:3000/api/graph", {
                method: "POST", headers: { host, origin },
            });
            assert.equal(isRequestOriginTrusted(request("https://app.example")), true);
            assert.equal(getCorsHeaders(request("https://app.example"))["Access-Control-Allow-Origin"], "https://app.example");
            for (const origin of ["https://attacker.example", "http://app.example", "null", "javascript:alert(1)"]) {
                assert.equal(isRequestOriginTrusted(request(origin)), false);
            }
            assert.equal(isRequestOriginTrusted(request("https://app.example", "evil/host")), false);
            process.env.ALLOWED_ORIGINS = "https://frontend.example";
            assert.equal(isRequestOriginTrusted(request("https://app.example")), true);
            assert.equal(isRequestOriginTrusted(request("https://frontend.example")), true);
        });

        it("keeps origin-less API requests usable without treating the API host as a caller", (t) => {
            const previous = { ...process.env };
            t.after(() => { process.env = previous; });
            process.env.ALLOWED_ORIGINS = "https://frontend.example";
            for (const method of ["GET", "HEAD", "OPTIONS"]) {
                const request = new Request("https://api.example/api/connections", { method });
                assert.equal(isRequestOriginTrusted(request), true);
                assert.equal(getCorsHeaders(request)["Access-Control-Allow-Origin"], undefined);
            }
            const mutation = new Request("https://api.example/api/connections", { method: "POST" });
            assert.equal(isRequestOriginTrusted(mutation), false);
            assert.equal(isRequestOriginTrusted(new Request(mutation, {
                headers: { authorization: "Bearer fixture" },
            })), true);
            assert.equal(isRequestOriginTrusted(new Request(mutation, {
                headers: { origin: "https://unlisted.example", authorization: "Bearer fixture" },
            })), false);
        });

        it("requires a trusted origin for cookie-authenticated mutations", () => {
            const originalEnv = Object.fromEntries(envKeys.map((key) => [key, process.env[key]]));
            try {
                process.env.AUTH_URL = "https://app.example";
                delete process.env.ALLOWED_ORIGINS;
                delete process.env.NEXTAUTH_URL;
                delete process.env.TRUST_PROXY_HEADERS;

                assert.equal(
                    isRequestOriginTrusted(new Request("https://app.example/api/graph", {
                        method: "POST",
                        headers: { host: "app.example", origin: "https://app.example" },
                    })),
                    true,
                );
                assert.equal(
                    isRequestOriginTrusted(new Request("https://app.example/api/graph", {
                        method: "POST",
                        headers: { host: "app.example", origin: "https://attacker.example" },
                    })),
                    false,
                );
                assert.equal(
                    isRequestOriginTrusted(new Request("https://app.example/api/graph", {
                        method: "POST",
                        headers: { host: "app.example" },
                    })),
                    false,
                );
                assert.equal(
                    isRequestOriginTrusted(new Request("https://app.example/api/graph", {
                        method: "POST",
                        headers: { host: "app.example", authorization: "Bearer token" },
                    })),
                    true,
                );
                assert.equal(
                    isRequestOriginTrusted(new Request("https://app.example/api/graph", {
                        method: "GET",
                        headers: { host: "app.example" },
                    })),
                    true,
                );
            } finally {
                for (const key of envKeys) {
                    const value = originalEnv[key];
                    if (value === undefined) delete process.env[key];
                    else process.env[key] = value;
                }
            }
        });
    });

    describe("resolveAllowedOrigins", () => {
        it("adds the configured app URL origin to the valid ALLOWED_ORIGINS entries", () => {
            assert.deepEqual(resolveAllowedOrigins({
                ALLOWED_ORIGINS: " https://a.example/path , ftp://b.example, malformed,",
                AUTH_URL: "https://app.example/browser",
            }), ["https://a.example", "https://app.example"]);
            assert.deepEqual(resolveAllowedOrigins({ NEXTAUTH_URL: "http://localhost:3000" }), ["http://localhost:3000"]);
            assert.deepEqual(resolveAllowedOrigins({ ALLOWED_ORIGINS: "https://app.example", AUTH_URL: "https://app.example" }), ["https://app.example"]);
        });

        it("ignores an auto or invalid app URL", () => {
            assert.deepEqual(resolveAllowedOrigins({}), []);
            assert.deepEqual(resolveAllowedOrigins({ NEXTAUTH_URL: "auto" }), []);
            assert.deepEqual(resolveAllowedOrigins({ AUTH_URL: "auto", NEXTAUTH_URL: "https://app.example" }), []);
            assert.deepEqual(resolveAllowedOrigins({ AUTH_URL: "https://app.example", NEXTAUTH_URL: "auto" }), []);
            assert.deepEqual(resolveAllowedOrigins({ AUTH_URL: "not a url" }), []);
        });
    });

    it("forwards options to roQuery when isReadOnly is true", async () => {
        const { graph, roQuerySpy } = makeGraph();
        const opts = { TIMEOUT: 3000 };
        await runQuery(graph, "MATCH (n) RETURN n", true, opts);
        assert.deepEqual(roQuerySpy.mock.calls[0].arguments[1], opts);
    });

    // ------------------------------------------------------------------
    // isReadOnly = false  →  use graph.query (write-capable instance)
    // ------------------------------------------------------------------
    it("uses graph.query when isReadOnly is false", async () => {
        const { graph, querySpy, roQuerySpy } = makeGraph();
        await runQuery(graph, "CREATE (n)", false);
        assert.equal(querySpy.mock.callCount(), 1);
        assert.equal(roQuerySpy.mock.callCount(), 0);
    });

    it("forwards options to graph.query when isReadOnly is false", async () => {
        const { graph, querySpy } = makeGraph();
        const opts = { TIMEOUT: 1500 };
        await runQuery(graph, "MATCH (n) RETURN n", false, opts);
        assert.deepEqual(querySpy.mock.calls[0].arguments[1], opts);
    });

    it("propagates errors from graph.query without swallowing them", async () => {
        const permErr = new Error("NOPERM this user has no permissions");
        const { graph } = makeGraph({ queryError: permErr });
        await assert.rejects(() => runQuery(graph, "CREATE (n)", false), /NOPERM/);
    });
});

describe("writeGetClientErrorAsSSE", () => {
    it("preserves the getClient error status, message, and code in the SSE event", async () => {
        const response = new Response(JSON.stringify({
            message: "Session is invalid",
            code: "SESSION_INVALID",
        }), { status: 401, headers: { "Content-Type": "application/json" } });

        assert.equal(
            await readSSEEvent(response),
            'event: error\ndata: {"message":"Session is invalid","status":401,"code":"SESSION_INVALID"}\n\n',
        );
    });

    it("uses a non-JSON response body as the error message", async () => {
        const response = new Response("Graph unavailable", { status: 503 });

        assert.equal(
            await readSSEEvent(response),
            'event: error\ndata: {"message":"Graph unavailable","status":503}\n\n',
        );
    });

    it("uses the default message and omits the code when JSON fields are empty", async () => {
        const response = new Response(JSON.stringify({ message: "", code: "" }), { status: 403 });

        assert.equal(
            await readSSEEvent(response),
            'event: error\ndata: {"message":"Unauthorized","status":403}\n\n',
        );
    });

    it("still emits the default error when the response body cannot be read", async () => {
        const body = new ReadableStream<Uint8Array>({
            start(controller) {
                controller.error(new Error("Body unavailable"));
            },
        });
        const response = new Response(body, { status: 401 });

        assert.equal(
            await readSSEEvent(response),
            'event: error\ndata: {"message":"Unauthorized","status":401}\n\n',
        );
    });
});
