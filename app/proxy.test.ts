import assert from "node:assert/strict";
import test, { after } from "node:test";
import { registerHooks } from "node:module";
import { unstable_doesMiddlewareMatch as runsFor } from "next/experimental/testing/server.js";
import { NextRequest } from "next/server.js";
import nextConfig from "../next.config.js";
import { DEFAULT_BODY_LIMIT, QUERY_BODY_LIMIT } from "../lib/requestBodyLimit.ts";
import replaceEnv, { tokenStorageEnv } from "./api/test-env.ts";

const PROXY_URL = new URL("../proxy.ts", import.meta.url).href;
const RATE_LIMIT_KEY_URL = new URL("../lib/rateLimitKey.ts", import.meta.url).href;
const initialEnvironment = {
    cspConnectSrc: process.env.CSP_CONNECT_SRC,
    trustedProxyHops: process.env.TRUSTED_PROXY_HOPS,
    rateLimitMaxRequests: process.env.RATE_LIMIT_MAX_REQUESTS,
    preconfiguredMaxRequests: process.env.PRECONFIGURED_SIGN_IN_MAX_REQUESTS,
    nodeEnv: process.env.NODE_ENV,
};

process.env.CSP_CONNECT_SRC = [
    "https://api.example.test/one",
    "https://api.example.test/two",
    "ftp://unsupported.example",
    "not a url",
].join(",");
process.env.TRUSTED_PROXY_HOPS = "1";
process.env.RATE_LIMIT_MAX_REQUESTS = "0";
process.env.PRECONFIGURED_SIGN_IN_MAX_REQUESTS = "0";

const cspWarnings: string[] = [];
const originalWarn = console.warn;
console.warn = (...args) => {
    cspWarnings.push(String(args[0]));
};

const hooks = registerHooks({
    resolve(specifier, context, nextResolve) {
        if (context.parentURL === PROXY_URL) {
            if (specifier === "@/lib/rateLimitKey") {
                return { url: RATE_LIMIT_KEY_URL, shortCircuit: true };
            }
            if (specifier === "@/lib/rateLimiter") {
                return nextResolve(new URL("../lib/rateLimiter.ts", import.meta.url).href, context);
            }
            if (specifier === "@/lib/tokenStorageGraph") {
                return nextResolve(new URL("../lib/tokenStorageGraph.ts", import.meta.url).href, context);
            }
            if (specifier === "@/lib/requestBodyLimit") {
                return nextResolve(new URL("../lib/requestBodyLimit.ts", import.meta.url).href, context);
            }
            if (specifier === "@/app/api/utils") {
                return nextResolve(new URL("./api/utils.ts", import.meta.url).href, context);
            }
            if (specifier === "next/server") {
                return nextResolve("next/server.js", context);
            }
        }
        return nextResolve(specifier, context);
    },
});

let proxy: typeof import("../proxy.ts")["proxy"];
let config: typeof import("../proxy.ts")["config"];
try {
    ({ proxy, config } = await import("../proxy.ts"));
} finally {
    console.warn = originalWarn;
}

after(() => {
    hooks.deregister();
    if (initialEnvironment.cspConnectSrc === undefined) delete process.env.CSP_CONNECT_SRC;
    else process.env.CSP_CONNECT_SRC = initialEnvironment.cspConnectSrc;
    if (initialEnvironment.trustedProxyHops === undefined) delete process.env.TRUSTED_PROXY_HOPS;
    else process.env.TRUSTED_PROXY_HOPS = initialEnvironment.trustedProxyHops;
    if (initialEnvironment.rateLimitMaxRequests === undefined) delete process.env.RATE_LIMIT_MAX_REQUESTS;
    else process.env.RATE_LIMIT_MAX_REQUESTS = initialEnvironment.rateLimitMaxRequests;
    if (initialEnvironment.preconfiguredMaxRequests === undefined) delete process.env.PRECONFIGURED_SIGN_IN_MAX_REQUESTS;
    else process.env.PRECONFIGURED_SIGN_IN_MAX_REQUESTS = initialEnvironment.preconfiguredMaxRequests;
    if (initialEnvironment.nodeEnv === undefined) Reflect.deleteProperty(process.env, "NODE_ENV");
    else Reflect.set(process.env, "NODE_ENV", initialEnvironment.nodeEnv);
});

function request(
    pathname: string,
    options: { method?: string; headers?: Record<string, string>; body?: string } = {},
): NextRequest {
    return new NextRequest(`https://app.example.test${pathname}`, options);
}

function setRateLimits(general: string, preconfigured: string): void {
    process.env.RATE_LIMIT_MAX_REQUESTS = general;
    process.env.PRECONFIGURED_SIGN_IN_MAX_REQUESTS = preconfigured;
}

function preconfiguredSignIn(ip: string): NextRequest {
    const body = JSON.stringify({ preconfigured: "true" });
    return request("/api/auth/callback/credentials", {
        method: "POST",
        headers: {
            "content-type": "application/json",
            "content-length": String(Buffer.byteLength(body)),
            "x-forwarded-for": ip,
        },
        body,
    });
}

test("proxy rate-limits API requests by the trusted client address and route", async () => {
    setRateLimits("1", "0");

    const first = await proxy(request("/api/v1/items", {
        headers: { "x-forwarded-for": "spoofed-a, 203.0.113.80" },
    }));
    const limited = await proxy(request("/api/v1/items", {
        headers: { "x-forwarded-for": "spoofed-b, 203.0.113.80" },
    }));
    const anotherRoute = await proxy(request("/api/v1/other", {
        headers: { "x-forwarded-for": "spoofed-b, 203.0.113.80" },
    }));

    assert.equal(first.status, 200);
    assert.equal(limited.status, 429);
    assert.equal(limited.headers.get("Retry-After"), "60");
    assert.equal(anotherRoute.status, 200);
});

test("proxy admits requests while they remain below the configured limit", async () => {
    setRateLimits("2", "0");
    const options = { headers: { "x-forwarded-for": "203.0.113.85" } };

    assert.equal((await proxy(request("/api/budget", options))).status, 200);
    assert.equal((await proxy(request("/api/budget", options))).status, 200);
    assert.equal((await proxy(request("/api/budget", options))).status, 429);
});

test("the preconfigured sign-in budget applies when general API limiting is disabled", async () => {
    setRateLimits("0", "1");

    const first = await proxy(preconfiguredSignIn("203.0.113.81"));
    const limited = await proxy(preconfiguredSignIn("203.0.113.81"));

    assert.equal(first.status, 200);
    assert.equal(limited.status, 429);
    assert.equal(limited.headers.get("Retry-After"), "60");
});

test("both API rate limits can be disabled", async () => {
    setRateLimits("0", "0");

    const first = await proxy(preconfiguredSignIn("203.0.113.82"));
    const second = await proxy(preconfiguredSignIn("203.0.113.82"));

    assert.equal(first.status, 200);
    assert.equal(second.status, 200);
});

test("API rate limiting falls back to X-Real-IP and then unknown", async () => {
    setRateLimits("1", "0");

    const realIpFirst = await proxy(request("/api/x-real-ip", {
        headers: { "x-real-ip": "203.0.113.83" },
    }));
    const realIpSecond = await proxy(request("/api/x-real-ip", {
        headers: { "x-real-ip": "203.0.113.83" },
    }));
    const unknownFirst = await proxy(request("/api/unknown-ip"));
    const unknownSecond = await proxy(request("/api/unknown-ip"));

    assert.equal(realIpFirst.status, 200);
    assert.equal(realIpSecond.status, 429);
    assert.equal(unknownFirst.status, 200);
    assert.equal(unknownSecond.status, 429);
});

test("rate-limit timestamps expire once the window has passed", async (t) => {
    setRateLimits("1", "0");
    const path = "/api/cleanup";
    const headers = { "x-forwarded-for": "203.0.113.84" };

    assert.equal((await proxy(request(path, { headers }))).status, 200);
    const future = Date.now() + 60_001;
    t.mock.method(Date, "now", () => future);

    assert.equal((await proxy(request(path, { headers }))).status, 200);
    assert.equal((await proxy(request(path, { headers }))).status, 429);
});

test("proxy skips CSP mutation for API routes", async () => {
    setRateLimits("0", "0");

    const response = await proxy(request("/api/health"));

    assert.equal(response.status, 200);
    assert.equal(response.headers.get("Content-Security-Policy"), null);
});

test("proxy adds nonce-based CSP with development directives and normalized extra origins", async () => {
    Reflect.set(process.env, "NODE_ENV", "development");

    const response = await proxy(request("/dashboard"));
    const csp = response.headers.get("Content-Security-Policy") ?? "";
    const nonce = csp.match(/'nonce-([^']+)'/)?.[1];

    assert.ok(nonce);
    assert.match(csp, /'strict-dynamic' 'unsafe-eval'/);
    assert.match(csp, /default-src 'self'/);
    assert.match(csp, /connect-src .*https:\/\/api\.example\.test/);
    assert.equal(csp.split("https://api.example.test").length - 1, 1);
    assert.equal(cspWarnings.length, 2);
    assert.match(cspWarnings[0], /unsupported protocol/);
    assert.match(cspWarnings[1], /Ignoring invalid CSP_CONNECT_SRC entry/);
});

test("production CSP omits development eval permission and retains security directives", async () => {
    Reflect.set(process.env, "NODE_ENV", "production");

    const response = await proxy(request("/settings"));
    const csp = response.headers.get("Content-Security-Policy") ?? "";

    assert.match(csp, /'strict-dynamic'/);
    assert.doesNotMatch(csp, /unsafe-eval/);
    assert.match(csp, /object-src 'none'/);
    assert.match(csp, /frame-ancestors 'none'/);
    assert.match(csp, /form-action 'self'/);
});

test("proxy answers every route of the token graph with 404 while tokens are stored in FalkorDB", async (t) => {
    setRateLimits("0", "0");

    replaceEnv(t, tokenStorageEnv(false));
    assert.equal((await proxy(request("/api/graph/token_management"))).status, 200);

    process.env.PAT_FALKORDB_HOST = "tokens";
    for (const [path, method] of [
        ["/api/graph/token_management", "GET"],
        ["/api/graph/token_management", "DELETE"],
        ["/api/graph/token%5Fmanagement", "POST"],
        ["/api/graph/token_management/export", "GET"],
        ["/api/graph/token_management/duplicate", "PATCH"],
    ]) {
        const response = await proxy(request(path, { method }));
        assert.equal(response.status, 404, `${method} ${path}`);
        assert.deepEqual(await response.json(), { message: "Graph not found" });
    }
    assert.equal((await proxy(request("/api/graph/people"))).status, 200);
    assert.equal((await proxy(request("/api/graph"))).status, 200);
});

test("the token graph's 404 carries CORS headers, and its preflight reaches the route", async (t) => {
    setRateLimits("0", "0");
    replaceEnv(t, { ...tokenStorageEnv(true), ALLOWED_ORIGINS: "https://trusted.example" });
    const headers = { origin: "https://trusted.example" };

    const rejected = await proxy(request("/api/graph/token_management", { method: "DELETE", headers }));
    assert.equal(rejected.status, 404);
    assert.equal(rejected.headers.get("Access-Control-Allow-Origin"), "https://trusted.example");

    const preflight = await proxy(request("/api/graph/token_management", { method: "OPTIONS", headers }));
    assert.equal(preflight.status, 200);
    assert.equal(preflight.headers.get("x-middleware-next"), "1");
});

test("proxy refuses an API body over its route's limit, with or without Content-Length", async () => {
    setRateLimits("0", "0");
    const overDefault = "a".repeat(DEFAULT_BODY_LIMIT + 1);
    const post = (pathname: string, headers: Record<string, string> = {}) =>
        proxy(request(pathname, { method: "POST", headers, body: overDefault }));

    const lengths: Record<string, string>[] = [{}, { "content-length": String(overDefault.length) }];
    for (const headers of lengths) {
        const refused = await post("/api/auth/tokens/credentials", headers);
        assert.equal(refused.status, 413);
        const message = "The request is too large. The limit is 1 MB.";
        assert.deepEqual(await refused.json(), { message, error: message });
        assert.equal((await post("/api/graph/social", headers)).status, 200);
        assert.equal((await post("/api/csv-temp", headers)).status, 200);
    }
    const query = await post("/api/graph/social", { "content-length": String(QUERY_BODY_LIMIT + 1) });
    assert.equal(query.status, 413);
});

test("Next.js keeps enough of a body for the proxy to see that it is too large", () => {
    const size = /^(\d+)mb$/.exec(String(nextConfig.experimental?.proxyClientMaxBodySize));
    assert.ok(size && Number(size[1]) * 1024 * 1024 > QUERY_BODY_LIMIT);
});

test("the proxy runs for every route but the CSV upload, whose body it would cut", () => {
    for (const url of ["/api/csv-temp", "/api/csv-temp/"]) {
        assert.equal(runsFor({ config, url }), false, url);
    }
    for (const url of ["/", "/graph", "/api/graph/social", "/api/upload", "/api/csv-temp/direct", "/api/csv-temp/cleanup", "/api/csv-temporary", "/api/csv-temp/a/csv-temp"]) {
        assert.equal(runsFor({ config, url }), true, url);
    }
    // Prefetches skip the page rule, but not the API one.
    assert.equal(runsFor({ config, url: "/api/graph", headers: { purpose: "prefetch" } }), true);
});
