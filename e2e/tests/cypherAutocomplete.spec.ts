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
    await browser.closeBrowser();
    const { message } = await api.removeGraph(graphName, "admin");
    if (!message.includes("deleted")) throw new Error(`Failed to remove ${graphName}: ${message}`);
  });

  test("@admin drill down procedure namespaces and insert a function", async () => {
    const graph = await browser.createNewPage(GraphPage, urls.graphUrl);
    await browser.setPageToFullScreen();
    await graph.selectGraphByName(graphName);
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
    await graph.insertQuery("CALL al");
    await graph.openQuerySuggestions();

    await expect(graph.querySuggestion("algo")).toBeVisible();
    await graph.acceptQuerySuggestion("algo");
    await expect.poll(() => graph.queryText()).toBe("CALL algo.");
    await expect(graph.querySuggestion("SPpaths()")).toBeVisible();
  });
});
