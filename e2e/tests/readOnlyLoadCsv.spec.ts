import { expect } from "@playwright/test";
import { test } from "../infra/coverage";
import ApiCalls from "../logic/api/apiCalls";
import { getRandomString, softCleanup } from "../infra/utils";
import urls from "../config/urls.json";

// A read-only session must not run LOAD CSV: FalkorDB runs it inside GRAPH.RO_QUERY, where
// it can read files in the database's import folder or fetch URLs. The query routes refuse
// it before it runs (lib/readOnlyLoadCsv.ts), whatever its spelling.
const REFUSED = "Read-only users cannot run LOAD CSV";
const LOAD_CSV_QUERIES = [
  "LOAD CSV WITH HEADERS FROM 'file://probe.csv' AS row RETURN row.secret",
  // A naive scanner ends this `//` comment at the CR and hides the clause in a string.
  "//\r'\nLOAD CSV WITH HEADERS FROM 'file://probe.csv' AS row RETURN row.secret",
  // A full toUpperCase() turns ß into SS and shifts every later index off the query.
  "// ß\nLOAD CSV WITH HEADERS FROM 'file://probe.csv' AS row RETURN row.secret",
  // FalkorDB 4.x reads the parameter p=1 and then runs LOAD CSV.
  "CYPHER p=1LOAD CSV WITH HEADERS FROM 'file://probe.csv' AS row RETURN row.secret",
  "MATCH (n) RETURN 1 AS v UNION LOAD /* x */ CSV FROM 'file://probe.csv' AS r RETURN 1 AS v",
];

test.describe("Read-only LOAD CSV", () => {
  let api: ApiCalls;
  let graphName: string;

  test.beforeEach(async () => {
    api = new ApiCalls();
    // Unique per test: Playwright runs these in parallel in Chromium and Firefox.
    graphName = getRandomString("readOnlyLoadCsv");
    await api.addGraph(graphName);
    await api.runQuery(graphName, "CREATE (:Probe)");
  });

  test.afterEach(async () => {
    await softCleanup(`remove graph ${graphName}`, async () => (await api.removeGraph(graphName, "admin")).status < 400);
  });

  test("@readonly POST refuses LOAD CSV with 403 before it runs", async ({ request }) => {
    const url = `${urls.api.graphUrl}${encodeURIComponent(graphName)}`;
    for (const query of LOAD_CSV_QUERIES) {
      const response = await request.post(url, { data: { query }, headers: { Origin: new URL(url).origin } });
      expect(response.status(), query).toBe(403);
      expect(await response.json(), query).toEqual({ message: REFUSED });
    }
  });

  test("@readonly GET refuses LOAD CSV through its SSE error with status 403", async ({ request }) => {
    for (const query of LOAD_CSV_QUERIES) {
      const response = await request.get(`${urls.api.graphUrl}${encodeURIComponent(graphName)}`, { params: { query } });
      const text = await response.text();
      expect(text, query).toContain("event: error");
      expect(JSON.parse(/^data: (.+)$/m.exec(text)?.[1] ?? "{}"), query).toEqual({ message: REFUSED, status: 403 });
    }
  });

  test("@readonly an ordinary read-only query still runs", async ({ request }) => {
    const url = `${urls.api.graphUrl}${encodeURIComponent(graphName)}`;
    const response = await request.post(url, {
      data: { query: "MATCH (n:Probe) RETURN count(n) AS c" },
      headers: { Origin: new URL(url).origin },
    });
    expect(response.status()).toBe(200);
    const text = await response.text();
    expect(text).toContain("event: result");
    expect(Number(JSON.parse(/^data: (.+)$/m.exec(text)?.[1] ?? "{}").data?.[0]?.c)).toBe(1);
  });
});
