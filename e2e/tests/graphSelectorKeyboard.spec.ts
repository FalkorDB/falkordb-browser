import { expect, test } from "../infra/coverage";
import BrowserWrapper from "../infra/ui/browserWrapper";
import ApiCalls from "../logic/api/apiCalls";
import GraphPage from "../logic/POM/graphPage";
import urls from "../config/urls.json";
import { getRandomString } from "../infra/utils";

const HIGHLIGHTED = /(?:^| )border-foreground(?: |$)/;

test.describe("Graph selector keyboard navigation", () => {
  let browser: BrowserWrapper;
  const api = new ApiCalls();
  const created: string[] = [];

  test.beforeEach(async () => {
    browser = new BrowserWrapper();
  });

  test.afterEach(async () => {
    await browser.closeBrowser();
    for (const name of created.splice(0)) {
      const { message } = await api.removeGraph(name, "admin");
      if (!message.includes("deleted")) throw new Error(`Failed to remove ${name}: ${message}`);
    }
  });

  test("@admin Tab and Shift+Tab move one step through rows, pagination and Manage", async () => {
    const prefix = getRandomString("keynav");
    const names = [`${prefix}_a`, `${prefix}_b`, `${prefix}_c`];
    for (const name of names) {
      await api.addGraph(name);
      created.push(name);
    }

    const graph = await browser.createNewPage(GraphPage);
    await graph.useAlphabeticalGraphOrder();
    await browser.setPageToFullScreen();
    await browser.navigateTo(urls.graphUrl);
    await graph.clickSelect();
    await graph.fillSearch(prefix);
    await expect(graph.graphListRows).toHaveCount(names.length);
    const rows = names.map((name) => graph.selectItem("Graph", name));
    const search = graph.search();
    const firstPage = graph.graphListPageButton(1);

    await expect(rows[0]).toHaveClass(HIGHLIGHTED);
    await graph.pressKey("Tab");
    await expect(rows[1]).toHaveClass(HIGHLIGHTED);
    await graph.pressKey("Tab");
    await expect(rows[2]).toHaveClass(HIGHLIGHTED);
    await expect(search).toBeFocused();
    await graph.pressKey("Tab");
    await expect(firstPage).toBeFocused();
    await graph.pressKey("Tab");
    await expect(graph.manage).toBeFocused();

    await graph.pressKey("Shift+Tab");
    await expect(firstPage).toBeFocused();
    await graph.pressKey("Shift+Tab");
    await expect(search).toBeFocused();
    await expect(rows[2]).toHaveClass(HIGHLIGHTED);
    await graph.pressKey("Shift+Tab");
    await expect(search).toBeFocused();
    await expect(rows[1]).toHaveClass(HIGHLIGHTED);
    await graph.pressKey("Shift+Tab");
    await expect(search).toBeFocused();
    await expect(rows[0]).toHaveClass(HIGHLIGHTED);
    await graph.pressKey("Shift+Tab");
    await expect(graph.manage).toBeFocused();

    await graph.pressKey("Tab");
    await expect(search).toBeFocused();
    await expect(rows[0]).toHaveClass(HIGHLIGHTED);
    await graph.pressKey("ArrowDown");
    await expect(rows[1]).toHaveClass(HIGHLIGHTED);
    await graph.pressKey("Enter");
    await expect.poll(() => graph.getSelectedGraphName()).toBe(names[1]);
  });
});
