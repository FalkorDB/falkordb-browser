import { expect, test } from "../infra/coverage";
import BrowserWrapper from "../infra/ui/browserWrapper";
import ApiCalls from "../logic/api/apiCalls";
import GraphPage from "../logic/POM/graphPage";
import urls from "../config/urls.json";
import { getRandomString } from "../infra/utils";

test.describe("Cypher procedure autocomplete", () => {
  let browser: BrowserWrapper;
  let api: ApiCalls;
  let graphName: string;

  test.beforeEach(async () => {
    browser = new BrowserWrapper();
    api = new ApiCalls();
    graphName = getRandomString("autocomplete");
    await api.addGraph(graphName);
  });

  test.afterEach(async () => {
    try {
      await browser.closeBrowser();
    } finally {
      const { message } = await api.removeGraph(graphName, "admin");
      if (!/deleted|empty key/i.test(message)) throw new Error(`Failed to remove ${graphName}: ${message}`);
    }
  });

  test("@admin drill down procedure namespaces and insert a function", async () => {
    const graph = await browser.createNewPage(GraphPage, urls.graphUrl);
    await browser.setPageToFullScreen();
    await graph.selectGraphByName(graphName);
    await graph.waitForProcedureCatalog();
    await graph.insertQuery("CALL db.");
    await graph.openQuerySuggestions();

    await expect(graph.querySuggestion("idx")).toBeVisible();
    await graph.acceptQuerySuggestion("idx");
    await expect.poll(() => graph.queryText()).toBe("CALL db.idx.");
    await expect(graph.querySuggestion("fulltext")).toBeVisible();
    await graph.acceptQuerySuggestion("fulltext");
    await expect.poll(() => graph.queryText()).toBe("CALL db.idx.fulltext.");
    await expect(graph.querySuggestion("queryNodes()")).toBeVisible();
    await graph.acceptQuerySuggestion("queryNodes()");
    await expect.poll(() => graph.queryText()).toBe("CALL db.idx.fulltext.queryNodes()");
  });

  test("@admin complete a case-insensitive partial procedure without replacing its namespace", async () => {
    const graph = await browser.createNewPage(GraphPage, urls.graphUrl);
    await browser.setPageToFullScreen();
    await graph.selectGraphByName(graphName);
    await graph.waitForProcedureCatalog();
    await graph.insertQuery("CALL algo.spp");
    await graph.openQuerySuggestions();

    await expect(graph.querySuggestion("SPpaths()")).toBeVisible();
    await graph.acceptQuerySuggestion("SPpaths()");
    await expect.poll(() => graph.queryText()).toBe("CALL algo.SPpaths()");
  });

  test("@admin replace a partial top-level namespace when accepting completion", async () => {
    const graph = await browser.createNewPage(GraphPage, urls.graphUrl);
    await browser.setPageToFullScreen();
    await graph.selectGraphByName(graphName);
    await graph.waitForProcedureCatalog();
    await graph.insertQuery("CALL al");
    await graph.openQuerySuggestions();

    await expect(graph.querySuggestion("algo")).toBeVisible();
    await graph.acceptQuerySuggestion("algo");
    await expect.poll(() => graph.queryText()).toBe("CALL algo.");
    await expect(graph.querySuggestion("SPpaths()")).toBeVisible();
  });

  test("@admin label autocomplete refreshes when label metadata arrives after procedures", async () => {
    const label = "Label2514";
    await api.runQuery(graphName, `CREATE (:${label} {name: 'seed'})`);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const graph = await browser.createNewPage(GraphPage);
    const page = await browser.getPage();
    await page.route("**/api/graph/**", async (route) => {
      if (new URL(route.request().url()).searchParams.get("query")?.includes("db.meta.stats")) await gate;
      await route.continue();
    });
    try {
      await browser.setPageToFullScreen();
      await page.goto(`${urls.graphUrl}?graph=${encodeURIComponent(graphName)}&query=MATCH%20(n)%20RETURN%20n`);
      await expect(graph.editorContainer).toBeVisible();
      await graph.waitForProcedureCatalog();

      await graph.insertQuery("MATCH (n:Label251");
      await graph.openQuerySuggestions();
      await expect(graph.querySuggestions).toBeVisible();
      await expect(graph.querySuggestion(label)).toHaveCount(0);
      await graph.closeQuerySuggestions();

      release();
      await expect(graph.graphInfoLabel(label)).toBeVisible();
      // Text typed before the labels arrived is re-checked without another keystroke.
      await expect.poll(() => graph.schemaWarnings()).toEqual([expect.stringContaining("Label251")]);
      await graph.openQuerySuggestions();
      await expect(graph.querySuggestion(label)).toBeVisible();
    } finally {
      release();
    }
  });

  test("@admin procedure autocomplete waits for a delayed procedure catalog", async () => {
    let release!: () => void;
    let arrived!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const requestArrived = new Promise<void>((resolve) => { arrived = resolve; });
    const graph = await browser.createNewPage(GraphPage);
    const page = await browser.getPage();
    await page.route("**/api/graph/*/info?*", async (route) => {
      const url = new URL(route.request().url());
      if (url.pathname === `/api/graph/${graphName}/info` && url.searchParams.get("type") === "(function)") {
        arrived();
        await gate;
      }
      await route.continue();
    });
    try {
      await browser.setPageToFullScreen();
      await page.goto(urls.graphUrl);
      await graph.selectGraphByName(graphName);
      await requestArrived;
      let completed = false;
      const ready = graph.waitForProcedureCatalog().then(() => { completed = true; });
      await expect.poll(() => graph.procedureTokenType()).not.toMatch(/^function\./);
      expect(completed).toBe(false);
      release();
      await ready;
      await graph.insertQuery("CALL db.");
      await graph.openQuerySuggestions();
      await expect(graph.querySuggestion("idx")).toBeVisible();
    } finally {
      release();
    }
  });
});
