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
// /api/graph/config and /api/graph/stubs are fixed routes, so a URL naming a token graph of
// that name never reaches a graph (unit-tested in lib/tokenStorageGraph.test.ts).
const NAME_IS_FIXED_ROUTE = ["config", "stubs"].includes(TOKEN_GRAPH);
const NOT_FOUND = { message: "Graph not found" };
const origin = new URL(urls.api.graphUrl).origin;

test.describe("Token storage graph", () => {
  test.skip(
    process.env.PAT_FALKORDB_HOST === undefined && process.env.API_TOKEN_FALKORDB_URL === undefined,
    "the server under test stores API tokens in a file, so it has no token graph",
  );

  test("@admin every route for the token graph answers 404", async ({ request }) => {
    test.skip(NAME_IS_FIXED_ROUTE, "these URLs reach the fixed config or stubs route, not a graph");
    const url = graphUrl(TOKEN_GRAPH);
    const headers = { Origin: origin };
    const responses = {
      "GET query": await request.get(url, { params: { query: "MATCH (t:Token) RETURN t" } }),
      "POST query": await request.post(url, { data: { query: "MATCH (t:Token) RETURN t" }, headers }),
      "DELETE": await request.delete(url, { headers }),
      "GET export": await request.get(`${url}/export`),
      "GET info": await request.get(`${url}/info`, { params: { type: "(label)" } }),
      "encoded name": await request.get(`${urls.api.graphUrl}${encodedTokenGraph}/count`),
      // The proxy's page matcher skips prefetches; its API matcher must not.
      "prefetch header": await request.get(`${url}/export`, { headers: { Purpose: "prefetch", "Next-Router-Prefetch": "1" } }),
    };
    for (const [name, response] of Object.entries(responses)) {
      expect(response.status(), name).toBe(404);
      expect(await response.json(), name).toEqual(NOT_FOUND);
    }
  });

  test("@admin the token graph cannot be a rename or duplicate source or target", async ({ request }) => {
    const api = new ApiCalls();
    const graph = getRandomString("tokenGraphSource");
    await api.addGraph(graph);
    try {
      const headers = { Origin: origin };
      const responses: Record<string, APIResponse> = {
        "rename from": await request.patch(graphUrl(`${graph}-renamed`), { data: { sourceName: TOKEN_GRAPH }, headers }),
        "duplicate from": await request.patch(graphUrl(`${graph}-copy`, "/duplicate"), { data: { sourceName: TOKEN_GRAPH }, headers }),
      };
      // The "to" cases name the token graph in the URL, which a fixed route would answer.
      if (!NAME_IS_FIXED_ROUTE) {
        responses["rename to"] = await request.patch(graphUrl(TOKEN_GRAPH), { data: { sourceName: graph }, headers });
        responses["duplicate to"] = await request.patch(graphUrl(TOKEN_GRAPH, "/duplicate"), { data: { sourceName: graph }, headers });
      }
      for (const [name, response] of Object.entries(responses)) {
        expect(response.status(), name).toBe(404);
        expect(await response.json(), name).toEqual(NOT_FOUND);
      }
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
