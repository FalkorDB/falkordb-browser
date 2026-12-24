import { expect, type APIResponse } from "@playwright/test";
import { test } from "../infra/coverage";
import ApiCalls from "../logic/api/apiCalls";
import { getRandomString, softCleanup } from "../infra/utils";
import urls from "../config/urls.json";

// CI stores API tokens in FalkorDB (PAT_FALKORDB_HOST). That graph is never the user's:
// every graph route answers as if it did not exist (lib/tokenStorageGraph.ts, enforced in
// proxy.ts and in the routes that take a graph name from the body). The server and this
// process share the environment, so the name comes from it, with the server's default.
const TOKEN_GRAPH = process.env.PAT_FALKORDB_GRAPH_NAME || "token_management";
const graphUrl = (name: string, path = "") => `${urls.api.graphUrl}${encodeURIComponent(name)}${path}`;
// The same name with every UTF-8 byte percent-encoded, which the routes decode.
const encodedTokenGraph = [...new TextEncoder().encode(TOKEN_GRAPH)]
  .map((byte) => `%${byte.toString(16).toUpperCase().padStart(2, "0")}`)
  .join("");
// /api/graph/config, /api/graph/config/<name> and /api/graph/stubs are fixed routes: a URL
// of that shape naming a token graph called config or stubs never reaches a graph, so it
// has nothing to refuse. Same rule as lib/tokenStorageGraph.ts (segments after the name).
const FIXED_ROUTE_DEPTH: Record<string, number> = { config: 1, stubs: 0 };
const reachesFixedRoute = (path: string) => Object.hasOwn(FIXED_ROUTE_DEPTH, TOKEN_GRAPH)
  && path.split("/").filter(Boolean).length <= FIXED_ROUTE_DEPTH[TOKEN_GRAPH];

/**
 * Sends each request and expects the token graph's 404, except one whose URL names the token
 * graph (`path`: what follows the name) in a shape a fixed route answers.
 */
async function expectNotFound(cases: { name: string; path?: string; send: () => Promise<APIResponse> }[]) {
  for (const { name, path, send } of cases) {
    if (path !== undefined && reachesFixedRoute(path)) continue;
    const response = await send();
    expect(response.status(), name).toBe(404);
    expect(await response.json(), name).toEqual(NOT_FOUND);
  }
}
const NOT_FOUND = { message: "Graph not found" };
const origin = new URL(urls.api.graphUrl).origin;

test.describe("Token storage graph", () => {
  test.skip(
    process.env.PAT_FALKORDB_HOST === undefined && process.env.API_TOKEN_FALKORDB_URL === undefined,
    "the server under test stores API tokens in a file, so it has no token graph",
  );

  test("@admin every route for the token graph answers 404", async ({ request }) => {
    const url = graphUrl(TOKEN_GRAPH);
    const headers = { Origin: origin };
    await expectNotFound([
      { name: "GET query", path: "", send: () => request.get(url, { params: { query: "MATCH (t:Token) RETURN t" } }) },
      { name: "POST query", path: "", send: () => request.post(url, { data: { query: "MATCH (t:Token) RETURN t" }, headers }) },
      { name: "DELETE", path: "", send: () => request.delete(url, { headers }) },
      { name: "GET export", path: "/export", send: () => request.get(`${url}/export`) },
      { name: "GET info", path: "/info", send: () => request.get(`${url}/info`, { params: { type: "(label)" } }) },
      { name: "GET node count", path: "/count/nodes", send: () => request.get(`${url}/count/nodes`) },
      // The proxy's page matcher skips prefetches; its API matcher must not.
      { name: "prefetch header", path: "/count/nodes", send: () => request.get(`${url}/count/nodes`, { headers: { Purpose: "prefetch", "Next-Router-Prefetch": "1" } }) },
    ]);
  });

  test("@admin an encoded token graph name answers 404 too", async ({ request }) => {
    // Next.js matches fixed segments before decoding, so an encoded config or stubs reaches
    // the graph routes as well: this one is never a fixed route, whatever the name.
    const response = await request.get(`${urls.api.graphUrl}${encodedTokenGraph}/count`);
    expect(response.status()).toBe(404);
    expect(await response.json()).toEqual(NOT_FOUND);
  });

  test("@admin the token graph cannot be a rename or duplicate source or target", async ({ request }) => {
    const api = new ApiCalls();
    const graph = getRandomString("tokenGraphSource");
    await api.addGraph(graph);
    try {
      const headers = { Origin: origin };
      // The "from" cases send the name in the body; their URL names another graph.
      await expectNotFound([
        { name: "rename from", send: () => request.patch(graphUrl(`${graph}-renamed`), { data: { sourceName: TOKEN_GRAPH }, headers }) },
        { name: "duplicate from", send: () => request.patch(graphUrl(`${graph}-copy`, "/duplicate"), { data: { sourceName: TOKEN_GRAPH }, headers }) },
        { name: "rename to", path: "", send: () => request.patch(graphUrl(TOKEN_GRAPH), { data: { sourceName: graph }, headers }) },
        { name: "duplicate to", path: "/duplicate", send: () => request.patch(graphUrl(TOKEN_GRAPH, "/duplicate"), { data: { sourceName: graph }, headers }) },
      ]);
      // The source graph is untouched and still listed; the token graph is not.
      const list = await request.get(urls.api.graphUrl.replace(/\/$/, ""));
      const { opts } = await list.json() as { opts: string[] };
      expect(opts).toContain(graph);
      expect(opts).not.toContain(TOKEN_GRAPH);
    } finally {
      await softCleanup(`remove graph ${graph}`, async () => (await api.removeGraph(graph, "admin")).status < 400);
    }
  });

  test("@admin the optimizer refuses the token graph before reading its plan", async ({ request }) => {
    // The check runs before any model call, so a placeholder key is never used.
    const response = await request.post(`${origin}/api/chat/optimize`, {
      data: { query: "MATCH (t:Token) RETURN t", graphName: TOKEN_GRAPH, model: "openai::gpt-4o", key: "sk-placeholder" },
      headers: { Origin: origin },
    });
    expect(response.status()).toBe(404);
    expect(await response.json()).toEqual({ error: "Graph not found" });
  });
});
