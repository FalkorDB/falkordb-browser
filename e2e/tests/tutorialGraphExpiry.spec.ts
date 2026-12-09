import type { APIRequestContext } from "@playwright/test";
import { expect, test } from "../infra/coverage";
import urls from "../config/urls.json";
import ApiCalls from "../logic/api/apiCalls";
import { getRandomString } from "../infra/utils";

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

    // Best-effort, so a cleanup failure never replaces the error that failed the test.
    test.afterEach(async () => {
        await Promise.all(graphs.map(name => apiCall.removeGraph(name, "admin").catch(() => undefined)));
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

    test("@readonly a read-only user cannot change a graph's expiry", async ({ request }) => {
        expect((await expire(request, demoName("expiryRo"), 600)).status()).toBe(403);
    });
});
