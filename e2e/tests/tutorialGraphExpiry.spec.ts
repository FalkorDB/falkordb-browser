import { randomUUID } from "node:crypto";
import type { APIRequestContext } from "@playwright/test";
import { createClient } from "@redis/client";
import { expect, test } from "../infra/coverage";
import urls from "../config/urls.json";
import ApiCalls from "../logic/api/apiCalls";
import { getRandomString } from "../infra/utils";
import { tutorialDemoGraphLockKey } from "../../app/api/graph/tutorial-demo-graph-lock";

const headers = { Origin: new URL(urls.localHost).origin };
const graphUrl = (name: string, suffix = "") => `${urls.api.graphUrl}${name}${suffix}`;
const demoName = (label: string) => `tutorial-social-demo-${getRandomString(label).replaceAll("_", "-")}`;

const create = (request: APIRequestContext, name: string, ttl?: unknown) =>
    request.post(graphUrl(name), { headers, data: { query: "CREATE (:Person {name: 'a'})", ...(ttl === undefined ? {} : { ttl }) } });
const expire = (request: APIRequestContext, name: string, ttl: unknown) =>
    request.post(graphUrl(name, "/expire"), { headers, data: { ttl } });

test.describe("Tutorial demo graph expiry (#2387)", () => {
    let apiCall: ApiCalls;
    let graphs: string[];

    test.beforeEach(async () => {
        apiCall = new ApiCalls();
        graphs = [];
    });

    // Every graph is attempted first; a graph that is already gone is fine, any other failure is not.
    test.afterEach(async () => {
        const results = await Promise.allSettled(graphs.map(name => apiCall.removeGraph(name, "admin")));
        const failures = results.flatMap((result, index) => {
            if (result.status === "rejected") return [`${graphs[index]}: ${String(result.reason)}`];
            return /deleted|empty key/.test(result.value.message) ? [] : [`${graphs[index]}: ${result.value.message}`];
        });
        expect(failures, "test graphs that could not be removed").toEqual([]);
    });

    test("@admin a demo graph can be created with an expiry and renewed", async ({ request }) => {
        const name = demoName("expiry");
        graphs.push(name);
        const created = await create(request, name, 1800);
        expect(created.status()).toBe(200);
        expect(await created.text()).toContain("event: result");

        const renewed = await expire(request, name, 600);
        expect(renewed.status()).toBe(200);
        expect(await renewed.json()).toEqual({ message: `${name} graph expiry updated` });
        expect((await apiCall.getGraphs("admin")).opts).toContain(name);
    });

    test("@admin returns 409 while a tutorial demo graph lifecycle lock is held", async ({ request }) => {
        const name = demoName("lockHeld");
        const token = randomUUID();
        const redis = createClient({ socket: { host: "localhost", port: 6379 } });
        graphs.push(name);
        await redis.connect();
        try {
            expect(await redis.sendCommand([
                "SET",
                tutorialDemoGraphLockKey(name),
                token,
                "NX",
                "PX",
                "30000",
            ])).toBe("OK");

            const response = await create(request, name, 1800);

            expect(response.status()).toBe(409);
            expect(await response.json()).toEqual({
                message: "Another tutorial request is modifying this graph; retry shortly",
            });
            expect((await apiCall.getGraphs("admin")).opts).not.toContain(name);
        } finally {
            await redis.sendCommand([
                "EVAL",
                'if redis.call("GET", KEYS[1]) == ARGV[1] then return redis.call("DEL", KEYS[1]) end return 0',
                "1",
                tutorialDemoGraphLockKey(name),
                token,
            ]);
            if (redis.isOpen) await redis.quit();
        }
    });

    test("@admin returns 503 when the authenticated connection cannot run lock commands", async ({ playwright, request }) => {
        const name = demoName("lockAcl");
        const username = `tutorial-lock-${randomUUID().replaceAll("-", "")}`;
        const password = randomUUID().replaceAll("-", "");
        const origin = new URL(urls.localHost).origin;
        const redis = createClient({ socket: { host: "localhost", port: 6379 } });
        let authenticatedRequest: APIRequestContext | undefined;
        graphs.push(name);
        await redis.connect();
        try {
            expect((await create(request, name)).status()).toBe(200);
            expect(Number(await redis.sendCommand(["PTTL", name]))).toBe(-1);
            expect(await redis.sendCommand([
                "ACL",
                "SETUSER",
                username,
                "on",
                `>${password}`,
                "~*",
                "+@all",
                "-EVAL",
            ])).toBe("OK");

            authenticatedRequest = await playwright.request.newContext({
                baseURL: origin,
                storageState: { cookies: [], origins: [] },
                extraHTTPHeaders: { Origin: origin },
            });
            const csrfToken = (await (await authenticatedRequest.get("/api/auth/csrf")).json()).csrfToken;
            const signIn = await authenticatedRequest.post("/api/auth/callback/credentials", {
                headers: { "X-Auth-Return-Redirect": "1" },
                form: {
                    host: "localhost",
                    port: "6379",
                    username,
                    password,
                    tls: "false",
                    csrfToken,
                    callbackUrl: origin,
                },
            });
            expect(signIn.ok()).toBe(true);

            const response = await expire(authenticatedRequest, name, 600);

            expect(response.status()).toBe(503);
            expect(await response.json()).toEqual({
                message: "Tutorial graph operations are temporarily unavailable",
            });
            expect(Number(await redis.sendCommand(["PTTL", name]))).toBe(-1);
        } finally {
            if (authenticatedRequest) await authenticatedRequest.dispose();
            await redis.sendCommand(["DEL", tutorialDemoGraphLockKey(name)]);
            await redis.sendCommand(["ACL", "DELUSER", username]);
            if (redis.isOpen) await redis.quit();
        }
    });

    test("@admin only existing tutorial demo graphs can be given an expiry", async ({ request }) => {
        const userGraph = getRandomString("expiryUser");
        const missing = demoName("expiryMissing");
        graphs.push(userGraph, missing);
        expect((await create(request, userGraph)).status()).toBe(200);

        // A user's graph never expires, whether it is renewed or created with a ttl.
        expect((await expire(request, userGraph, 600)).status()).toBe(400);
        const refused = await create(request, getRandomString("expiryUserTtl"), 600);
        expect(refused.status()).toBe(400);
        expect(await refused.json()).toEqual({ message: "Invalid parameter ttl" });

        // Renewing a demo graph that does not exist reports it and never creates it.
        expect((await expire(request, missing, 600)).status()).toBe(404);
        const { opts } = await apiCall.getGraphs("admin");
        expect(opts).toContain(userGraph);
        expect(opts).not.toContain(missing);
    });

    test("@admin a graph with a demo-looking name that does not expire is never made to expire", async ({ request }) => {
        const persistent = demoName("expiryPersistent");
        graphs.push(persistent);
        expect((await create(request, persistent)).status()).toBe(200);

        // Renewing only works on a running expiry, and a ttl on a create only applies to a graph that create makes.
        const renewed = await expire(request, persistent, 600);
        expect(renewed.status()).toBe(409);
        expect(await renewed.json()).toEqual({ message: `${persistent} graph has no expiry to renew` });
        expect((await create(request, persistent, 600)).status()).toBe(200);
        expect((await expire(request, persistent, 600)).status()).toBe(409);
        expect((await apiCall.getGraphs("admin")).opts).toContain(persistent);
    });

    test("@admin an out-of-range or malformed ttl is rejected", async ({ request }) => {
        const name = demoName("expiryBad");
        graphs.push(name);
        expect((await create(request, name, 1800)).status()).toBe(200);
        for (const ttl of [59, 86_401, 90.5, "600", null]) {
            expect((await expire(request, name, ttl)).status(), `ttl ${String(ttl)}`).toBe(400);
        }
        expect((await create(request, name, 59)).status()).toBe(400);
        expect((await request.post(graphUrl(name, "/expire"), { headers, data: {} })).status()).toBe(400);
    });

    test("@admin a demo graph that still expires cannot be renamed into a normal graph, but can be duplicated", async ({ request }) => {
        const expiring = demoName("expiryRename");
        const plain = demoName("expiryPlain");
        const target = getRandomString("expiryRenamed");
        // Named like a demo graph so /expire can tell whether the copy kept the expiry (409 = it did not).
        const keepCopy = demoName("expiryCopy");
        const other = demoName("expiryRenamedDemo");
        graphs.push(expiring, plain, target, keepCopy, other);
        expect((await create(request, expiring, 1800)).status()).toBe(200);
        expect((await create(request, plain)).status()).toBe(200);

        const rename = (source: string, name: string) =>
            request.patch(graphUrl(name), { headers, data: { sourceName: source } });

        const refused = await rename(expiring, target);
        expect(refused.status()).toBe(400);
        expect(await refused.json()).toEqual({ message: "Tutorial sample graphs expire and cannot be renamed; duplicate the graph to keep a copy" });
        expect((await apiCall.getGraphs("admin")).opts).toEqual(expect.arrayContaining([expiring]));
        expect((await apiCall.getGraphs("admin")).opts).not.toContain(target);

        // A copy never carries the expiry, so it can be kept; a demo graph without an expiry or a rename to
        // another demo name is not at risk and still works.
        const copied = await request.patch(graphUrl(keepCopy, "/duplicate"), { headers, data: { sourceName: expiring } });
        expect(copied.status()).toBe(200);
        const copyExpiry = await expire(request, keepCopy, 600);
        expect(copyExpiry.status()).toBe(409);
        expect(await copyExpiry.json()).toEqual({ message: `${keepCopy} graph has no expiry to renew` });
        expect((await rename(plain, target)).status()).toBe(200);
        expect((await rename(expiring, other)).status()).toBe(200);
        const { opts } = await apiCall.getGraphs("admin");
        expect(opts).toEqual(expect.arrayContaining([keepCopy, target, other]));
    });

    test("@readonly a read-only user cannot change a graph's expiry", async ({ request }) => {
        expect((await expire(request, demoName("expiryRo"), 600)).status()).toBe(403);
    });
});
