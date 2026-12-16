import path from "path";
import { expect, test } from "../infra/coverage";
import BrowserWrapper from "../infra/ui/browserWrapper";
import ApiCalls from "../logic/api/apiCalls";
import GraphPage from "../logic/POM/graphPage";
import urls from "../config/urls.json";
import { getRandomString } from "../infra/utils";

test("@admin switching upload tabs cleans up the temporary CSV", async () => {
  const browser = new BrowserWrapper();
  const api = new ApiCalls();
  const graphName = getRandomString("csvTabCleanup");
  const fixture = path.join(process.cwd(), "e2e/config/fixtures/upload-people.csv");

  try {
    await api.addGraph(graphName);
    const graph = await browser.createNewPage(GraphPage, urls.graphUrl);
    const page = await browser.getPage();
    const [upload] = await Promise.all([
      page.waitForResponse((response) =>
        response.request().method() === "POST" &&
        new URL(response.url()).pathname === "/api/csv-temp"),
      graph.uploadCsvToTemp(graphName, fixture),
    ]);
    const { key } = await upload.json() as { key: string };
    const [cleanup] = await Promise.all([
      page.waitForResponse((response) =>
        response.request().method() === "DELETE" &&
        new URL(response.url()).pathname === `/api/csv-temp/${encodeURIComponent(key)}`),
      graph.selectUploadTab("cypher"),
    ]);
    expect(cleanup.status()).toBe(204);

    await graph.selectUploadTab("csv");
    await expect(graph.loadCsvRunConfirm).toBeHidden();
    await expect(graph.csvUploadTempConfirm).toBeEnabled();
    await expect(graph.uploadDialog).toContainText("upload-people.csv");
    await graph.csvUploadTempConfirm.click();
    await expect(graph.loadCsvRunConfirm).toBeVisible();
    await Promise.all([
      page.waitForResponse((response) =>
        response.request().method() === "DELETE" &&
        new URL(response.url()).pathname.startsWith("/api/csv-temp/")),
      graph.clickUploadCancel(),
    ]);
  } finally {
    await browser.closeBrowser();
    const { message } = await api.removeGraph(graphName, "admin");
    expect.soft(message, `Failed to remove graph ${graphName}`).toMatch(/deleted|empty key/i);
  }
});
