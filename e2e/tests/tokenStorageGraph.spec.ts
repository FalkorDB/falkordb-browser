import { expect } from "@playwright/test";
import { test } from "../infra/coverage";
import ApiCalls from "../logic/api/apiCalls";
import { getRandomString, softCleanup } from "../infra/utils";
import urls from "../config/urls.json";

// CI stores API tokens in FalkorDB (PAT_FALKORDB_HOST, PAT_FALKORDB_GRAPH_NAME=token_management).
// That graph is never the user's: every graph route answers as if it did not exist
// (lib/tokenStorageGraph.ts, enforced in proxy.ts and in the routes that take a graph name
// from the body).
const TOKEN_GRAPH = "token_management";
const NOT_FOUND = { message: "Graph not found" };
const origin = new URL(urls.api.graphUrl).origin;

test.describe("Token storage graph", () => {
  test.skip(
    process.env.PAT_FALKORDB_HOST === undefined && process.env.API_TOKEN_FALKORDB_URL === undefined,
    "the server under test stores API tokens in a file, so it has no token graph",
  );

  test("@admin every route for the token graph answers 404", async ({ request }) => {
    const url = `${urls.api.graphUrl}${TOKEN_GRAPH}`;
    const headers = { Origin: origin };
    const responses = {
      "GET query": await request.get(url, { params: { query: "MATCH (t:Token) RETURN t" } }),
      "POST query": await request.post(url, { data: { query: "MATCH (t:Token) RETURN t" }, headers }),
      "DELETE": await request.delete(url, { headers }),
      "GET export": await request.get(`${url}/export`),
      "GET info": await request.get(`${url}/info`, { params: { type: "(label)" } }),
      "encoded name": await request.get(`${urls.api.graphUrl}token%5Fmanagement/count`),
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
      const responses = {
        "rename from": await request.patch(`${urls.api.graphUrl}${graph}-renamed`, { data: { sourceName: TOKEN_GRAPH }, headers }),
        "rename to": await request.patch(`${urls.api.graphUrl}${TOKEN_GRAPH}`, { data: { sourceName: graph }, headers }),
        "duplicate from": await request.patch(`${urls.api.graphUrl}${graph}-copy/duplicate`, { data: { sourceName: TOKEN_GRAPH }, headers }),
        "duplicate to": await request.patch(`${urls.api.graphUrl}${TOKEN_GRAPH}/duplicate`, { data: { sourceName: graph }, headers }),
      };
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
});
