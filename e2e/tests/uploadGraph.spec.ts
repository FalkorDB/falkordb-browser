import { expect, test, type Request, type Route } from "@playwright/test";
import path from "path";
import fs from "fs";
import os from "os";
import { createServer } from "http";
import { createSecureServer } from "http2";
import { execFileSync } from "child_process";
import assert from "node:assert/strict";
import { getRandomString } from "../infra/utils";
import BrowserWrapper from "../infra/ui/browserWrapper";
import ApiCalls from "../logic/api/apiCalls";
import GraphPage from "../logic/POM/graphPage";
import HeaderComponent from "../logic/POM/headerComponent";
import TableView from "../logic/POM/tableView";
import urls from "../config/urls.json";

const FIXTURES_DIR = path.join(__dirname, "../config/fixtures");
const CYPHER_FIXTURE = path.join(FIXTURES_DIR, "upload-people.cypher");
const CYPHER_FILE_NAME = path.basename(CYPHER_FIXTURE);
const CSV_FIXTURE = path.join(FIXTURES_DIR, "upload-people.csv");
const CSV_FILE_NAME = path.basename(CSV_FIXTURE);
const CSV_LOAD_BODY = "CREATE (:Person {name: row.name, age: toInteger(row.age), city: row.city})";

const countPeople = async (apiCall: ApiCalls, graphName: string): Promise<number> => {
  const result = await apiCall.runQuery(graphName, "MATCH (n:Person) RETURN count(n) AS cnt");
  return Number(result.data[0]?.cnt ?? result.data[0]?.["count(n)"]);
};

const multipartFileNames = (request: Request): string[] =>
  Array.from((request.postDataBuffer()?.toString() ?? "").matchAll(/filename="([^"]*)"/g), (match) => match[1]);

// ---------------------------------------------------------------------------
// Cypher batch upload: 3 CREATE statements → 3 City nodes
// ---------------------------------------------------------------------------
test.describe("Upload Graph – Cypher batch", () => {
  let browser: BrowserWrapper;
  let apiCall: ApiCalls;
  let graphName: string | undefined;
  let otherGraphName: string | undefined;

  test.beforeEach(async () => {
    browser = new BrowserWrapper();
    apiCall = new ApiCalls();
  });

  test.afterEach(async () => {
    const graphsToRemove = [graphName, otherGraphName].filter((name) => name !== undefined);
    graphName = undefined;
    otherGraphName = undefined;

    // Close first: a live graph page polls graph info, and that poll
    // re-creates a graph deleted out from under it.
    try {
      await browser.closeBrowser();
    } finally {
      const removals = await Promise.all(graphsToRemove.map((name) => apiCall.removeGraph(name, "admin")));
      removals.forEach(({ message }) => expect(message).toMatch(/deleted|empty key/i));
    }
  });

  test(`@admin Upload a Cypher batch file and verify nodes are created`, async () => {
    graphName = getRandomString("uploadCypher");
    await apiCall.addGraph(graphName);
    const graph = await browser.createNewPage(GraphPage, urls.graphUrl);
    await graph.selectGraphByName(graphName);
    await expect(graph.graphInfoLabel("City")).toHaveCount(0);
    await graph.uploadGraphData(graphName, "cypher", CYPHER_FIXTURE);
    await expect(graph.toast).toContainText("Upload completed");
    await expect(graph.graphInfoLabel("City")).toBeVisible();
    await expect(graph.nodesCount).toHaveText("3");
    await expect(graph.propertyKeysCount).toHaveText("2");

    const result = await apiCall.runQuery(
      graphName,
      "MATCH (n:City) RETURN count(n) AS cnt"
    );
    const cnt = result.data[0]?.cnt ?? result.data[0]?.["count(n)"];
    expect(Number(cnt)).toBe(3);
  });

  test(`@admin Removing a selected Cypher file disables upload and a replacement file is uploaded`, async () => {
    graphName = getRandomString("uploadReplaceFile");
    await apiCall.addGraph(graphName);
    const graph = await browser.createNewPage(GraphPage, urls.graphUrl);
    await graph.openUploadDialog(graphName);
    await graph.setUploadFile({
      name: "discarded.cypher",
      mimeType: "text/plain",
      buffer: Buffer.from("CREATE (:DiscardedUpload {marker: 'discarded'})"),
    });

    await expect(graph.removeSelectedCypherFileButton).toBeVisible();
    await expect(graph.uploadConfirm).toBeEnabled();

    await graph.clickRemoveSelectedCypherFile();
    await expect(graph.uploadConfirm).toBeDisabled();

    await graph.setUploadFile({
      name: "replacement.cypher",
      mimeType: "text/plain",
      buffer: Buffer.from("CREATE (:ReplacementUpload {marker: 'replacement'})"),
    });
    await expect(graph.uploadConfirm).toBeEnabled();
    await graph.clickUploadConfirm();
    await expect(graph.toast).toContainText("Upload completed");

    const discardedResult = await apiCall.runQuery(
      graphName,
      "MATCH (n:DiscardedUpload) RETURN count(n) AS cnt"
    );
    const discardedCount = discardedResult.data[0]?.cnt ?? discardedResult.data[0]?.["count(n)"];
    expect(Number(discardedCount)).toBe(0);

    const replacementResult = await apiCall.runQuery(
      graphName,
      "MATCH (n:ReplacementUpload) RETURN count(n) AS cnt"
    );
    const replacementCount = replacementResult.data[0]?.cnt ?? replacementResult.data[0]?.["count(n)"];
    expect(Number(replacementCount)).toBe(1);
  });

  test(`@admin Upload button is disabled when no file is selected`, async () => {
    graphName = getRandomString("uploadNoFile");
    await apiCall.addGraph(graphName);
    const graph = await browser.createNewPage(GraphPage, urls.graphUrl);
    await graph.openUploadDialog(graphName);
    // No file attached — confirm button should be disabled (Cypher-only dialog)
    expect(await graph.uploadConfirm.isDisabled()).toBe(true);
  });

  test(`@admin Preview a large Cypher file and hide the truncated preview`, async () => {
    graphName = getRandomString("uploadPreview");
    await apiCall.addGraph(graphName);
    const graph = await browser.createNewPage(GraphPage, urls.graphUrl);
    await graph.openUploadDialog(graphName);
    await graph.setUploadFile({
      name: "large.cypher",
      mimeType: "text/plain",
      buffer: Buffer.from(`RETURN 1;\n${"// preview line\n".repeat(16000)}`),
    });
    await expect(graph.uploadViewFile).toBeEnabled();
    await graph.uploadViewFile.click();
    await expect(graph.toast).toContainText("Preview truncated");
    await expect(graph.uploadFilePreview).toBeVisible();
    await expect.poll(async () => (await graph.getUploadPreviewContent())?.length).toBe(250_000);
    expect(await graph.getUploadPreviewContent()).toMatch(/^RETURN 1;\n/);
    await graph.uploadHidePreview.click();
    await expect(graph.uploadFilePreview).toBeHidden();
    await expect(graph.uploadConfirm).toBeEnabled();
  });

  test(`@admin Validate an unsupported Cypher replacement is rejected and the valid file is the one uploaded`, async () => {
    graphName = getRandomString("uploadRejected");
    await apiCall.addGraph(graphName);
    const graph = await browser.createNewPage(GraphPage, urls.graphUrl);
    const page = await browser.getPage();
    const uploadedFileNames: string[] = [];
    await page.route("**/api/upload", async (route) => {
      uploadedFileNames.push(...multipartFileNames(route.request()));
      await route.fulfill({ json: { id: "valid-file" } });
    });
    await page.route(`**/api/graph/${graphName}/upload`, (route) =>
      route.fulfill({ json: { message: "Valid file processed" } }));
    await graph.openUploadDialog(graphName);
    await graph.setUploadFile(CYPHER_FIXTURE);
    await expect(graph.uploadConfirm).toBeEnabled();
    await expect(graph.uploadDialog).toContainText(CYPHER_FILE_NAME);
    await graph.setUploadFile({
      name: "invalid.json", mimeType: "application/json", buffer: Buffer.from('{"invalid":true}'),
    });
    await expect(graph.errorToast).toContainText("Please choose a .txt or .cypher file.");
    await expect(graph.uploadConfirm).toBeEnabled();
    await expect(graph.uploadDialog).toContainText(CYPHER_FILE_NAME);
    await expect(graph.uploadDialog).not.toContainText("invalid.json");
    await graph.clickUploadConfirm();
    await expect(graph.toast).toContainText("Valid file processed");
    await expect(graph.uploadConfirm).toBeHidden();
    expect(uploadedFileNames).toEqual([CYPHER_FILE_NAME]);
  });

  test(`@admin Validate a malformed upload response keeps the file available for retry`, async () => {
    graphName = getRandomString("uploadMalformed");
    await apiCall.addGraph(graphName);
    const graph = await browser.createNewPage(GraphPage, urls.graphUrl);
    const page = await browser.getPage();
    const uploadedFileNames: string[] = [];
    const processingPayloads: unknown[] = [];
    let uploadCalls = 0;
    await page.route("**/api/upload", async (route) => {
      uploadCalls += 1;
      uploadedFileNames.push(...multipartFileNames(route.request()));
      await route.fulfill({ json: uploadCalls === 1 ? {} : { id: "retry-file" } });
    });
    await page.route(`**/api/graph/${graphName}/upload`, async (route) => {
      processingPayloads.push(route.request().postDataJSON());
      await route.fulfill({ json: { message: "Retry accepted" } });
    });
    await graph.openUploadDialog(graphName);
    await graph.setUploadFile(CYPHER_FIXTURE);
    await graph.submitUpload();
    await expect(graph.errorToast).toContainText("Unexpected response from server.");
    await expect(graph.uploadConfirm).toBeEnabled();
    expect(processingPayloads).toEqual([]);
    await graph.clickUploadConfirm();
    await expect(graph.toast).toContainText("Retry accepted");
    await expect(graph.uploadConfirm).toBeHidden();
    expect(uploadedFileNames).toEqual([CYPHER_FILE_NAME, CYPHER_FILE_NAME]);
    expect(processingPayloads).toEqual([{ fileId: "retry-file" }]);
  });

  const uncertainFailures = [
    { failure: "lost connection", fail: (route: Route) => route.abort("connectionreset") },
    { failure: "gateway timeout", fail: (route: Route) => route.fulfill({ status: 504, body: "Gateway Timeout" }) },
  ];
  uncertainFailures.forEach(({ failure, fail }) => test(`@admin A ${failure} reuses the staged upload on retry`, async () => {
    graphName = getRandomString("uploadUncertain");
    await apiCall.addGraph(graphName);
    otherGraphName = getRandomString("uploadOther");
    await apiCall.addGraph(otherGraphName);
    const graph = await browser.createNewPage(GraphPage, urls.graphUrl);
    const page = await browser.getPage();
    let graphNames = [otherGraphName, graphName];
    await page.route("**/api/graph", (route) => route.fulfill({ json: { opts: graphNames } }));
    await page.clock.install();
    await browser.navigateTo(urls.graphUrl);
    const processingPayloads: Array<{ fileId: string }> = [];
    let uploadCalls = 0;
    let processingCalls = 0;
    await page.route("**/api/upload", async (route) => {
      uploadCalls += 1;
      await route.fulfill({ json: { id: `staged-${uploadCalls}` } });
    });
    await page.route(`**/api/graph/${graphName}/upload`, async (route) => {
      processingPayloads.push(route.request().postDataJSON() as { fileId: string });
      processingCalls += 1;
      if (processingCalls === 1) {
        await fail(route);
        return;
      }
      await route.fulfill({ json: { message: "Retry accepted" } });
    });
    await graph.openUploadDialog(graphName);
    await graph.setUploadFile(CYPHER_FIXTURE);
    await graph.submitUpload();
    await expect(graph.errorToast).toContainText("Upload state uncertain");
    // A 5xx answer disables the button until the next status check, and the graph list is refreshed
    // within a minute. The list has changed by then; the graph being uploaded to must stay selected.
    graphNames = [graphName];
    await page.clock.fastForward(60_000);
    await expect(graph.tableCheckboxByName(otherGraphName)).toHaveCount(0);
    await graph.clickUploadConfirm();
    await expect(graph.toast).toContainText("Retry accepted");
    await expect(graph.uploadConfirm).toBeHidden();
    expect(uploadCalls).toBe(1);
    expect(processingPayloads).toEqual([{ fileId: "staged-1" }, { fileId: "staged-1" }]);
  }));

  test(`@admin An unreadable processing response does not restage the batch on retry`, async () => {
    graphName = getRandomString("uploadUnreadableResponse");
    await apiCall.addGraph(graphName);
    const graph = await browser.createNewPage(GraphPage, urls.graphUrl);
    const page = await browser.getPage();
    const processingPayloads: Array<{ fileId: string }> = [];
    let uploadCalls = 0;
    await page.route("**/api/upload", async route => {
      uploadCalls += 1;
      await route.fulfill({ json: { id: `staged-${uploadCalls}` } });
    });
    await page.route(`**/api/graph/${graphName}/upload`, async route => {
      processingPayloads.push(route.request().postDataJSON() as { fileId: string });
      if (processingPayloads.length === 1) {
        await route.fulfill({ status: 200, contentType: "application/json", body: "{" });
        return;
      }
      await route.fulfill({ status: 404, json: { code: "STAGED_UPLOAD_MISSING", message: "The staged upload was already submitted or has expired. Check the graph before uploading again." } });
    });
    await graph.openUploadDialog(graphName);
    await graph.setUploadFile(CYPHER_FIXTURE);
    await graph.submitUpload();
    await expect(graph.errorToast).toContainText("Upload state uncertain");
    const retry = page.waitForResponse(response =>
      response.request().method() === "POST"
      && new URL(response.url()).pathname === `/api/graph/${graphName}/upload`);
    await graph.submitUpload();
    expect((await retry).status()).toBe(404);
    await expect(graph.errorToast).toContainText("Check the graph before uploading again.");
    await expect(graph.uploadConfirm).toBeDisabled();
    await expect(graph.uploadDialog).not.toContainText(CYPHER_FILE_NAME);
    expect(uploadCalls).toBe(1);
    expect(processingPayloads).toEqual([{ fileId: "staged-1" }, { fileId: "staged-1" }]);
  });

  test(`@admin An unrelated processing 404 retains the selected file`, async () => {
    graphName = getRandomString("uploadOtherNotFound");
    await apiCall.addGraph(graphName);
    const graph = await browser.createNewPage(GraphPage, urls.graphUrl);
    const page = await browser.getPage();
    await page.route("**/api/upload", route => route.fulfill({ json: { id: "staged-1" } }));
    await page.route(`**/api/graph/${graphName}/upload`, route =>
      route.fulfill({ status: 404, json: { message: "Graph not found." } }));
    await graph.openUploadDialog(graphName);
    await graph.setUploadFile(CYPHER_FIXTURE);
    await graph.submitUpload();
    await expect(graph.errorToast).toContainText("Graph not found.");
    await expect(graph.uploadConfirm).toBeEnabled();
    await expect(graph.uploadDialog).toContainText(CYPHER_FILE_NAME);
  });

  test(`@admin An unreadable 404 keeps the staged batch for another retry`, async () => {
    graphName = getRandomString("uploadUnreadable404");
    await apiCall.addGraph(graphName);
    const graph = await browser.createNewPage(GraphPage, urls.graphUrl);
    const page = await browser.getPage();
    const processingPayloads: Array<{ fileId: string }> = [];
    let stagingCalls = 0;
    await page.route("**/api/upload", route => {
      stagingCalls += 1;
      return route.fulfill({ json: { id: `staged-${stagingCalls}` } });
    });
    await page.route(`**/api/graph/${graphName}/upload`, route => {
      processingPayloads.push(route.request().postDataJSON() as { fileId: string });
      if (processingPayloads.length === 1) return route.abort("connectionreset");
      if (processingPayloads.length === 2) {
        return route.fulfill({ status: 404, contentType: "application/json", body: "{" });
      }
      return route.fulfill({ status: 404, json: { code: "STAGED_UPLOAD_MISSING", message: "The staged upload was already submitted or has expired. Check the graph before uploading again." } });
    });
    await graph.openUploadDialog(graphName);
    await graph.setUploadFile(CYPHER_FIXTURE);
    await graph.submitUpload();
    await expect(graph.errorToast).toContainText("Upload state uncertain");
    await graph.submitUpload();
    await expect.poll(() => processingPayloads.length).toBe(2);
    await expect(graph.uploadConfirm).toBeEnabled();
    await expect(graph.errorToast).toContainText("Upload state uncertain");
    await graph.submitUpload();
    await expect(graph.errorToast).toContainText("Check the graph before uploading again.");
    await expect(graph.uploadConfirm).toBeDisabled();
    expect(stagingCalls).toBe(1);
    expect(processingPayloads).toEqual([{ fileId: "staged-1" }, { fileId: "staged-1" }, { fileId: "staged-1" }]);
  });

  test(`@admin A cached page keeps an uncertain staged batch for retry`, async () => {
    graphName = getRandomString("uploadCachedPage");
    await apiCall.addGraph(graphName);
    const graph = await browser.createNewPage(GraphPage, urls.graphUrl);
    const page = await browser.getPage();
    const processingPayloads: Array<{ fileId: string }> = [];
    let stagingCalls = 0;
    let cleanupCalls = 0;
    await page.route("**/api/upload", route => {
      stagingCalls += 1;
      return route.fulfill({ json: { id: `staged-${stagingCalls}` } });
    });
    await page.route("**/api/upload/staged-*", route => {
      cleanupCalls += 1;
      return route.fulfill({ status: 204 });
    });
    await page.route(`**/api/graph/${graphName}/upload`, route => {
      processingPayloads.push(route.request().postDataJSON() as { fileId: string });
      return processingPayloads.length === 1
        ? route.abort("connectionreset")
        : route.fulfill({ json: { message: "Retry accepted" } });
    });
    await graph.openUploadDialog(graphName);
    await graph.setUploadFile(CYPHER_FIXTURE);
    await graph.submitUpload();
    await expect(graph.errorToast).toContainText("Upload state uncertain");
    await page.evaluate(() => {
      window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true }));
      window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
    });
    await graph.clickUploadConfirm();
    await expect(graph.toast).toContainText("Retry accepted");
    expect(stagingCalls).toBe(1);
    expect(cleanupCalls).toBe(0);
    expect(processingPayloads).toEqual([{ fileId: "staged-1" }, { fileId: "staged-1" }]);
  });

  test(`@admin A lost processing reply cannot silently restage a completed batch`, async () => {
    graphName = getRandomString("uploadLostReply");
    await apiCall.addGraph(graphName);
    const graph = await browser.createNewPage(GraphPage, urls.graphUrl);
    const page = await browser.getPage();
    let stagingCalls = 0;
    let processingCalls = 0;
    await page.route("**/api/upload", async route => {
      stagingCalls += 1;
      await route.continue();
    });
    await page.route(`**/api/graph/${graphName}/upload`, async route => {
      processingCalls += 1;
      if (processingCalls === 1) {
        const response = await route.fetch();
        expect(response.status()).toBe(200);
        await route.abort("connectionreset");
        return;
      }
      await route.continue();
    });
    await graph.openUploadDialog(graphName);
    await graph.setUploadFile(CYPHER_FIXTURE);
    await graph.submitUpload();
    await expect(graph.errorToast).toContainText("Upload state uncertain");
    const retry = page.waitForResponse(response =>
      response.request().method() === "POST"
      && new URL(response.url()).pathname === `/api/graph/${graphName}/upload`);
    await graph.submitUpload();
    expect((await retry).status()).toBe(404);
    await expect(graph.errorToast).toContainText("Check the graph before uploading again.");
    await expect(graph.uploadConfirm).toBeDisabled();
    await expect(graph.uploadDialog).not.toContainText(CYPHER_FILE_NAME);
    const result = await apiCall.runQuery(graphName, "MATCH (n:City) RETURN count(n) AS cnt");
    expect(Number(result.data[0]?.cnt)).toBe(3);
    expect(stagingCalls).toBe(1);
    expect(processingCalls).toBe(2);
  });

  test(`@admin Canceling an uncertain Cypher batch deletes its staged file`, async () => {
    graphName = getRandomString("uploadAbandoned");
    await apiCall.addGraph(graphName);
    const graph = await browser.createNewPage(GraphPage, urls.graphUrl);
    const page = await browser.getPage();
    let deleteCalls = 0;
    await page.route("**/api/upload", (route) => route.fulfill({ json: { id: "abandoned-file" } }));
    await page.route(`**/api/graph/${graphName}/upload`, (route) => route.abort("connectionreset"));
    await page.route("**/api/upload/abandoned-file", async (route) => {
      if (route.request().method() === "DELETE") {
        deleteCalls += 1;
        await route.fulfill({ status: 204 });
        return;
      }
      await route.continue();
    });
    await graph.openUploadDialog(graphName);
    await graph.setUploadFile(CYPHER_FIXTURE);
    const staged = page.waitForRequest(request =>
      request.method() === "POST" && new URL(request.url()).pathname === "/api/upload");
    await graph.submitUpload();
    const stagingConnectionId = (await staged).headers()["x-connection-id"];
    expect(stagingConnectionId).toBeTruthy();
    await expect(graph.errorToast).toContainText("Upload state uncertain");
    const cleanup = page.waitForRequest(request =>
      request.method() === "DELETE" && new URL(request.url()).pathname === "/api/upload/abandoned-file");
    await graph.clickUploadCancel();
    expect((await cleanup).headers()["x-connection-id"]).toBe(stagingConnectionId);
    await expect.poll(() => deleteCalls).toBe(1);
    await expect(graph.uploadConfirm).toBeHidden();
  });

  test(`@admin Leaving during Cypher processing cleans up an uncertain staged file afterwards`, async () => {
    graphName = getRandomString("uploadPendingExit");
    await apiCall.addGraph(graphName);
    const graph = await browser.createNewPage(GraphPage, urls.graphUrl);
    const page = await browser.getPage();
    let releaseProcessing!: () => void;
    const processingHeld = new Promise<void>(resolve => { releaseProcessing = resolve; });
    let deleteCalls = 0;
    await page.route("**/api/upload", route => route.fulfill({ json: { id: "pending-file" } }));
    await page.route(`**/api/graph/${graphName}/upload`, async route => {
      await processingHeld;
      await route.abort("connectionreset");
    });
    await page.route("**/api/upload/pending-file", async route => {
      deleteCalls += 1;
      await route.fulfill({ status: 204 });
    });
    try {
      await graph.openUploadDialog(graphName);
      await graph.setUploadFile(CYPHER_FIXTURE);
      const processingStarted = page.waitForRequest(`**/api/graph/${graphName}/upload`);
      await graph.submitUpload();
      await processingStarted;
      await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent("pagehide")));
      expect(deleteCalls).toBe(0);
      releaseProcessing();
      await expect.poll(() => deleteCalls).toBe(1);
    } finally {
      releaseProcessing();
    }
  });

  for (const failure of ["server", "network"]) {
    test(`@admin A ${failure} failure deleting an abandoned upload is reported`, async () => {
      graphName = getRandomString("uploadDeleteError");
      await apiCall.addGraph(graphName);
      const graph = await browser.createNewPage(GraphPage, urls.graphUrl);
      const page = await browser.getPage();
      await page.route("**/api/upload", route => route.fulfill({ json: { id: "delete-error-file" } }));
      await page.route(`**/api/graph/${graphName}/upload`, route => route.abort("connectionreset"));
      await page.route("**/api/upload/delete-error-file", route =>
        failure === "server" ? route.fulfill({ status: 500 }) : route.abort("connectionreset"));
      await graph.openUploadDialog(graphName);
      await graph.setUploadFile(CYPHER_FIXTURE);
      await graph.submitUpload();
      await expect(graph.errorToast).toContainText("Upload state uncertain");
      const logged = page.waitForEvent("console", {
        predicate: message => message.type() === "error" && message.text().includes("Could not remove abandoned Cypher upload:"),
      });
      await graph.clickUploadCancel();
      await logged;
    });
  }

  for (const leave of ["leaving the page during a CSV upload", "closing the tab"]) {
    test(`@admin An uncertain Cypher batch's staged file is deleted on ${leave}`, async () => {
      graphName = getRandomString("uploadLeave");
      await apiCall.addGraph(graphName);
      // Starting on settings lets Back leave the graph page without a full page load.
      const header = await browser.createNewPage(HeaderComponent, urls.settingsUrl);
      const page = await browser.getPage();
      await header.clickOnGraphsButton();
      await expect(page).toHaveURL(/\/graph/);
      const graph = new GraphPage(page);
      let deleteCalls = 0;
      let releaseCsv = () => {};
      const csvHeld = new Promise<void>((resolve) => { releaseCsv = resolve; });
      await page.route("**/api/upload", (route) => route.fulfill({ json: { id: "left-file" } }));
      await page.route(`**/api/graph/${graphName}/upload`, (route) => route.abort("connectionreset"));
      await page.route("**/api/upload/left-file", async (route) => {
        deleteCalls += 1;
        await route.fulfill({ status: 204 });
      });
      await page.route("**/api/csv-temp/direct", async (route) => {
        await csvHeld;
        await route.abort();
      });
      await graph.openUploadDialog(graphName);
      await graph.setUploadFile(CYPHER_FIXTURE);
      await graph.submitUpload();
      await expect(graph.errorToast).toContainText("Upload state uncertain");

      if (leave === "closing the tab") {
        await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent("pagehide")));
      } else {
        await graph.selectUploadTab("csv");
        await graph.setUploadFile(CSV_FIXTURE);
        const csvStarted = page.waitForRequest("**/api/csv-temp/direct");
        await graph.csvUploadTempConfirm.click();
        await csvStarted;
        expect(deleteCalls).toBe(0);
        await page.goBack();
        await expect(page).toHaveURL(/\/settings/);
      }
      await expect.poll(() => deleteCalls).toBe(1);
      releaseCsv();
    });
  }

  test(`@admin Validate rejected Cypher processing can be cancelled and reopened without stale files`, async () => {
    graphName = getRandomString("uploadProcessError");
    await apiCall.addGraph(graphName);
    const graph = await browser.createNewPage(GraphPage, urls.graphUrl);
    const page = await browser.getPage();
    await page.route("**/api/upload", (route) => route.fulfill({ json: { id: "rejected-file" } }));
    await page.route(`**/api/graph/${graphName}/upload`, (route) =>
      route.fulfill({ status: 400, json: { message: "Invalid input: Cypher batch rejected" } }));
    await graph.openUploadDialog(graphName);
    await graph.setUploadFile(CYPHER_FIXTURE);
    await graph.submitUpload();
    await expect(graph.errorToast).toContainText("Invalid input: Cypher batch rejected");
    await expect(graph.uploadConfirm).toBeEnabled();
    await expect(graph.uploadDialog).toContainText(CYPHER_FILE_NAME);
    await graph.clickUploadCancel();
    await expect(graph.uploadConfirm).toBeHidden();
    await graph.clickUploadButton();
    await expect(graph.uploadConfirm).toBeDisabled();
    await expect(graph.uploadDialog).not.toContainText(CYPHER_FILE_NAME);
  });

  test(`@admin Warn when Cypher processing loses its response`, async () => {
    graphName = getRandomString("uploadUncertain");
    await apiCall.addGraph(graphName);
    const graph = await browser.createNewPage(GraphPage, urls.graphUrl);
    const page = await browser.getPage();
    let processingCalls = 0;
    await page.route("**/api/upload", (route) => route.fulfill({ json: { id: "uncertain-file" } }));
    await page.route(`**/api/graph/${graphName}/upload`, async (route) => {
      processingCalls += 1;
      await route.abort();
    });
    await graph.openUploadDialog(graphName);
    await graph.setUploadFile(CYPHER_FIXTURE);
    await graph.submitUpload();
    await expect(graph.errorToast).toContainText("Upload state uncertain");
    await expect(graph.errorToast).toContainText("Refresh and verify graph data before retrying.");
    await expect(graph.uploadConfirm).toBeEnabled();
    await expect(graph.uploadDialog).toContainText(CYPHER_FILE_NAME);
    expect(processingCalls).toBe(1);
    await graph.clickUploadCancel();
    await expect(graph.uploadConfirm).toBeHidden();
  });
});

// ---------------------------------------------------------------------------
// Load CSV: import a .csv via FalkorDB's native LOAD CSV. The upload is streamed
// to storage; here CI uses local file:// mode with a shared IMPORT_FOLDER volume.
// ---------------------------------------------------------------------------
test.describe("Upload Graph – Load CSV", () => {
  let browser: BrowserWrapper;
  let apiCall: ApiCalls;
  let graphName: string | undefined;

  test.beforeEach(async () => {
    browser = new BrowserWrapper();
    apiCall = new ApiCalls();
  });

  test.afterEach(async () => {
    const graphToRemove = graphName;
    graphName = undefined;

    // Close first: a live graph page polls graph info, and that poll
    // re-creates a graph deleted out from under it.
    try {
      await browser.closeBrowser();
    } finally {
      if (graphToRemove) {
        expect((await apiCall.removeGraph(graphToRemove, "admin")).message).toMatch(/deleted|empty key/i);
      }
    }
  });

  test(`@admin Load a CSV via LOAD CSV and verify nodes are created`, async ({ }, testInfo) => {
    testInfo.setTimeout(90000);
    graphName = getRandomString("loadCsv");
    await apiCall.addGraph(graphName);
    const graph = await browser.createNewPage(GraphPage, urls.graphUrl);
    await graph.loadCsvData(
      graphName,
      CSV_FIXTURE,
      "CREATE (:Person {name: row.name, age: toInteger(row.age), city: row.city})",
      true
    );
    expect(await graph.toast.textContent()).toContain("LOAD CSV completed");

    const result = await apiCall.runQuery(
      graphName,
      "MATCH (n:Person) RETURN count(n) AS cnt"
    );
    const cnt = result.data[0]?.cnt ?? result.data[0]?.["count(n)"];
    expect(Number(cnt)).toBe(3);
  });

  test(`@admin LOAD CSV without headers displays the returned row count`, async () => {
    graphName = getRandomString("csvNoHeaders");
    await apiCall.addGraph(graphName);
    const graph = await browser.createNewPage(TableView, urls.graphUrl);
    await graph.selectGraphByName(graphName);
    await graph.uploadCsvToTemp(graphName, CSV_FIXTURE);
    await graph.loadCsvWithHeadersCheckbox.uncheck();
    await expect(graph.uploadDialog).toContainText("Without headers, columns are available as");
    await graph.setLoadCsvBody("WITH row RETURN count(*) AS rows_loaded, 1 AS `7`");
    await graph.clickLoadCsvRun();
    await expect(graph.toast).toContainText("LOAD CSV completed");
    await expect(graph.tableViewTab).toHaveAttribute("data-state", "active");
    // The columns keep the RETURN order, although JavaScript puts number-like keys first.
    await expect(graph.cell(0, 0)).toHaveText("rows_loaded:4");
    await expect(graph.cell(0, 1)).toHaveText("7:1");
    await expect.poll(() => graph.getEditorInput()).toContain("LOAD CSV FROM $csvUrl AS row");
  });

  test(`@admin Validate an unsupported file is rejected on the Load CSV step and a valid CSV can still be chosen`, async () => {
    graphName = getRandomString("csvRejected");
    await apiCall.addGraph(graphName);
    const graph = await browser.createNewPage(GraphPage, urls.graphUrl);
    await graph.openUploadDialog(graphName);
    await graph.selectUploadTab("csv");
    await graph.setUploadFile({
      name: "people.json", mimeType: "application/json", buffer: Buffer.from('{"name":"Alice"}'),
    });
    await expect(graph.errorToast).toContainText("Please choose a .csv file.");
    await expect(graph.csvUploadTempConfirm).toBeDisabled();
    await expect(graph.uploadDialog).not.toContainText("people.json");
    await expect(graph.loadCsvRunConfirm).toBeHidden();

    await graph.setUploadFile(CSV_FIXTURE);
    await expect(graph.csvUploadTempConfirm).toBeEnabled();
    await expect(graph.uploadDialog).toContainText(CSV_FILE_NAME);
  });

  test(`@admin CSV preview follows a replacement file and can be hidden`, async () => {
    graphName = getRandomString("csvPreview");
    await apiCall.addGraph(graphName);
    const graph = await browser.createNewPage(GraphPage, urls.graphUrl);
    await graph.openUploadDialog(graphName);
    await graph.selectUploadTab("csv");
    await graph.setUploadFile({
      name: "first.csv", mimeType: "text/csv", buffer: Buffer.from("name\nAlice\n"),
    });
    await graph.uploadViewFile.click();
    await expect.poll(() => graph.getUploadPreviewContent()).toBe("name\nAlice\n");

    await graph.setUploadFile({
      name: "second.csv", mimeType: "text/csv", buffer: Buffer.from("name\nBob\n"),
    });
    await expect.poll(() => graph.getUploadPreviewContent()).toBe("name\nBob\n");
    await expect(graph.uploadDialog).toContainText("second.csv");
    await graph.uploadHidePreview.click();
    await expect(graph.uploadFilePreview).toBeHidden();
    await expect(graph.csvUploadTempConfirm).toBeEnabled();
  });

  test(`@admin Validate cancelling after the temp upload and reopening starts clean on the first step`, async () => {
    graphName = getRandomString("csvCancel");
    await apiCall.addGraph(graphName);
    const graph = await browser.createNewPage(GraphPage, urls.graphUrl);
    const page = await browser.getPage();
    const [tempUpload] = await Promise.all([
      page.waitForResponse((response) =>
        response.request().method() === "POST" && new URL(response.url()).pathname === "/api/csv-temp"),
      graph.uploadCsvToTemp(graphName, CSV_FIXTURE),
    ]);
    const { key } = await tempUpload.json() as { key: string };

    const [cleanup] = await Promise.all([
      page.waitForResponse((response) =>
        response.request().method() === "DELETE" && new URL(response.url()).pathname.startsWith("/api/csv-temp/")),
      graph.clickUploadCancel(),
    ]);
    expect(new URL(cleanup.url()).pathname.endsWith(`/${encodeURIComponent(key)}`)).toBe(true);
    expect(cleanup.status()).toBe(204);

    // The temp CSV is really gone: LOAD CSV with its key no longer finds it.
    const reload = await apiCall.loadCsvWithRequest(page.request, graphName, key, "RETURN 1");
    expect(reload.status).toBe(404);
    expect(reload.body.message).toBe("Uploaded CSV not found. Please re-upload and try again.");
    await expect(graph.loadCsvRunConfirm).toBeHidden();

    await graph.clickUploadButton();
    await graph.selectUploadTab("csv");
    await expect(graph.csvUploadTempConfirm).toBeDisabled();
    await expect(graph.loadCsvRunConfirm).toBeHidden();
    await expect(graph.uploadDialog).not.toContainText(CSV_FILE_NAME);
  });

  // A LOAD CSV query failure is HTTP 200 with an `error` envelope (the route streams, so it
  // cannot change the status). A 5xx would flip the connection indicator to offline and
  // disable Run until the next 30s status poll, blocking the retry.
  test(`@admin Validate a failed LOAD CSV keeps the uploaded CSV and a retry imports the rows`, async ({ }, testInfo) => {
    testInfo.setTimeout(90000);
    graphName = getRandomString("csvRetry");
    await apiCall.addGraph(graphName);
    const graph = await browser.createNewPage(GraphPage, urls.graphUrl);
    const page = await browser.getPage();
    let loadCsvCalls = 0;
    await page.route(`**/api/graph/${graphName}/load-csv`, async (route) => {
      loadCsvCalls += 1;
      if (loadCsvCalls === 1) {
        await route.fulfill({ json: { error: { message: "Failed to process the CSV file.", status: 422 } } });
        return;
      }
      await route.continue();
    });
    await graph.uploadCsvToTemp(graphName, CSV_FIXTURE);
    await graph.setLoadCsvBody(CSV_LOAD_BODY);
    await graph.clickLoadCsvRun();

    await expect(graph.errorToast).toContainText("Failed to process the CSV file.");
    await expect(graph.loadCsvRunConfirm).toBeEnabled();
    await expect(graph.csvUploadTempConfirm).toBeHidden();
    expect(await countPeople(apiCall, graphName)).toBe(0);

    await graph.clickLoadCsvRun();
    await expect(graph.toast).toContainText("LOAD CSV completed");
    await expect(graph.loadCsvRunConfirm).toBeHidden();
    expect(loadCsvCalls).toBe(2);
    expect(await countPeople(apiCall, graphName)).toBe(3);
  });

  test(`@admin CSV proxy fallback failures preserve the file for a successful upload`, async () => {
    graphName = getRandomString("csvFallback");
    await apiCall.addGraph(graphName);
    const graph = await browser.createNewPage(GraphPage, urls.graphUrl);
    const page = await browser.getPage();
    let preparations = 0;
    let uploads = 0;
    const uploadedNames: string[] = [];
    await page.route("**/api/csv-temp/direct", async route => {
      preparations += 1;
      await route.fulfill(preparations === 1
        ? { status: 503, json: { message: "Direct storage unavailable" } }
        : { status: 409, json: { message: "Direct upload disabled" } });
    });
    await page.route("**/api/csv-temp", async route => {
      if (route.request().method() !== "POST") return route.continue();
      uploads += 1;
      uploadedNames.push(...multipartFileNames(route.request()));
      if (uploads === 1) return route.fulfill({ status: 400, json: { message: "Proxy rejected upload" } });
      if (uploads === 2) return route.fulfill({ json: {} });
      return route.continue();
    });
    await graph.openUploadDialog(graphName);
    await graph.selectUploadTab("csv");
    await graph.setUploadFile(CSV_FIXTURE);
    await graph.csvUploadTempConfirm.click();
    await expect(graph.errorToast).toContainText("Direct storage unavailable");
    await expect(graph.csvUploadTempConfirm).toBeEnabled();
    await expect(graph.uploadDialog).toContainText(CSV_FILE_NAME);

    await graph.csvUploadTempConfirm.click();
    await expect(graph.errorToast).toContainText("Unexpected response from server.");
    await expect(graph.csvUploadTempConfirm).toBeEnabled();
    await expect(graph.uploadDialog).toContainText(CSV_FILE_NAME);

    const [tempUpload] = await Promise.all([
      page.waitForResponse(response => response.request().method() === "POST"
        && new URL(response.url()).pathname === "/api/csv-temp"),
      graph.csvUploadTempConfirm.click(),
    ]);
    expect(tempUpload.status()).toBe(201);
    const { key } = await tempUpload.json() as { key: string };
    await expect(graph.loadCsvRunConfirm).toBeVisible();
    const [cleanup] = await Promise.all([
      page.waitForResponse(response => response.request().method() === "DELETE"
        && new URL(response.url()).pathname === `/api/csv-temp/${key}`),
      graph.clickUploadCancel(),
    ]);
    expect(cleanup.status()).toBe(204);
    expect(preparations).toBe(3);
    expect(uploads).toBe(3);
    expect(uploadedNames).toEqual([CSV_FILE_NAME, CSV_FILE_NAME, CSV_FILE_NAME]);
  });

  test(`@admin A CSV over the size limit is refused before it is uploaded`, async () => {
    graphName = getRandomString("csvTooLarge");
    await apiCall.addGraph(graphName);
    const graph = await browser.createNewPage(GraphPage, urls.graphUrl);
    const page = await browser.getPage();
    let uploads = 0;
    await page.route("**/api/csv-temp", (route) => {
      uploads += 1;
      return route.continue();
    });
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "csv-too-large-"));
    try {
      const file = path.join(directory, "large.csv");
      fs.writeFileSync(file, "name\nalice\n");
      fs.truncateSync(file, 101 * 1024 * 1024);
      await graph.openUploadDialog(graphName);
      await graph.selectUploadTab("csv");
      await graph.setUploadFile(file);
      await graph.csvUploadTempConfirm.click();
      await expect(graph.errorToast).toContainText("File exceeds the 100 MB limit.");
      await expect(graph.csvUploadTempConfirm).toBeEnabled();
      expect(uploads).toBe(0);
    } finally {
      fs.rmSync(directory, { recursive: true });
    }
  });

  test(`@admin A malformed direct upload target keeps the CSV available for a successful retry`, async () => {
    graphName = getRandomString("csvDirectRetry");
    await apiCall.addGraph(graphName);
    browser = new BrowserWrapper({ bypassCSP: true });
    const graph = await browser.createNewPage(GraphPage);
    const page = await browser.getPage();
    const csvBody = fs.readFileSync(CSV_FIXTURE);
    const uploaded: Array<{ body: Buffer; method: string | undefined; marker: string | string[] | undefined }> = [];
    const imports: unknown[] = [];
    const preflights: Array<{ origin: string | undefined; method: string | undefined; headers: string | undefined }> = [];
    const connections: Array<string | undefined> = [];
    const storage = createServer((request, response) => {
      const chunks: Buffer[] = [];
      request.on("data", (chunk: Buffer) => chunks.push(chunk));
      request.on("end", () => {
        if (request.method === "OPTIONS") {
          preflights.push({
            origin: request.headers.origin,
            method: request.headers["access-control-request-method"],
            headers: request.headers["access-control-request-headers"],
          });
          const preflightHeaders: Record<string, string> = {
            "Access-Control-Allow-Methods": "PUT",
            "Vary": "Origin, Access-Control-Request-Headers",
          };
          if (request.headers.origin) preflightHeaders["Access-Control-Allow-Origin"] = request.headers.origin;
          if (request.headers["access-control-request-headers"]) {
            preflightHeaders["Access-Control-Allow-Headers"] = request.headers["access-control-request-headers"];
          }
          response.writeHead(204, preflightHeaders);
          response.end();
          return;
        }
        uploaded.push({ body: Buffer.concat(chunks), method: request.method, marker: request.headers["x-upload-marker"] });
        const uploadHeaders: Record<string, string> = { "Vary": "Origin" };
        if (request.headers.origin) uploadHeaders["Access-Control-Allow-Origin"] = request.headers.origin;
        response.writeHead(200, uploadHeaders);
        response.end();
      });
    });
    await new Promise<void>((resolve, reject) => {
      storage.once("error", reject);
      storage.listen(0, "127.0.0.1", resolve);
    });
    try {
      const address = storage.address();
      assert.ok(address && typeof address !== "string");
      const mockStorageOrigin = `http://127.0.0.1:${address.port}`;
      // Playwright routing auto-answers Chromium preflights, so stub only preparation in the page.
      await page.addInitScript((storageOrigin) => {
        const originalFetch = window.fetch;
        let preparations = 0;
        window.fetch = (input, init) => {
          const url = new URL(input instanceof Request ? input.url : input.toString(), location.href);
          if (url.pathname !== "/api/csv-temp/direct" || init?.method !== "POST") {
            return originalFetch(input, init);
          }
          preparations += 1;
          sessionStorage.setItem("upload-test-preparations", String(preparations));
          const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
          const connectionIds = JSON.parse(sessionStorage.getItem("upload-test-connections") ?? "[]") as Array<string | null>;
          connectionIds.push(headers.get("X-Connection-Id"));
          sessionStorage.setItem("upload-test-connections", JSON.stringify(connectionIds));
          const upload = preparations === 1
            ? { type: "s3-presigned-put", method: "POST" }
            : { type: "s3-presigned-put", method: "PUT", url: `${storageOrigin}/mock-direct-csv`,
              headers: { "x-upload-marker": "fixture" } };
          return Promise.resolve(new Response(JSON.stringify({ key: "direct-key", upload }), {
            headers: { "Content-Type": "application/json" },
          }));
        };
      }, mockStorageOrigin);
      await page.goto(urls.graphUrl);
      await page.waitForLoadState("networkidle");
      await graph.waitForPageIdle();
      await expect(page.getByTestId("graphPage")).toBeVisible();
      await graph.openUploadDialog(graphName);
      await graph.selectUploadTab("csv");
      await graph.setUploadFile(CSV_FIXTURE);
      await graph.csvUploadTempConfirm.click();
      await expect(graph.errorToast).toContainText("Unexpected direct-upload response.");
      await expect(graph.csvUploadTempConfirm).toBeEnabled();
      await expect(graph.uploadDialog).toContainText(CSV_FILE_NAME);
      expect(uploaded).toEqual([]);

      await graph.csvUploadTempConfirm.click();
      await expect.poll(() => page.evaluate(() => sessionStorage.getItem("upload-test-preparations"))).toBe("2");
      await expect.poll(() => preflights.length).toBe(1);
      expect(preflights).toHaveLength(1);
      expect(preflights[0]).toMatchObject({ origin: new URL(page.url()).origin, method: "PUT" });
      expect(preflights[0].headers?.toLowerCase()).toContain("x-upload-marker");
      await expect(graph.loadCsvRunConfirm).toBeVisible();
      expect(uploaded).toEqual([{ body: csvBody, method: "PUT", marker: "fixture" }]);
      await page.route(`**/api/graph/${graphName}/load-csv`, async (route) => {
        connections.push(route.request().headers()["x-connection-id"]);
        imports.push(route.request().postDataJSON());
        await route.fulfill({ json: { message: "Direct import accepted" } });
      });
      await page.route("**/api/csv-temp/direct-key", (route) => route.fulfill({ status: 204 }));
      await graph.setLoadCsvBody(CSV_LOAD_BODY);
      await graph.clickLoadCsvRun();
      await expect(graph.toast).toContainText("Direct import accepted");
      expect(imports).toEqual([{ key: "direct-key", withHeaders: true, body: CSV_LOAD_BODY }]);
      // The file belongs to the connection's user, so upload and import must name the same one.
      const connectionId = await graph.getActiveConnectionId();
      expect(connectionId).toBeTruthy();
      const preparationConnections = await page.evaluate(() =>
        JSON.parse(sessionStorage.getItem("upload-test-connections") ?? "[]") as Array<string | null>);
      expect(preparationConnections).toEqual([connectionId, connectionId]);
      expect(connections).toEqual([connectionId]);
    } finally {
      await new Promise<void>((resolve, reject) => storage.close((error) => error ? reject(error) : resolve()));
    }
  });

  test.describe("Vercel Blob upload", () => {
    test.use({ ignoreHTTPSErrors: true });

    test(`@admin Upload a CSV through Vercel Blob before importing it`, async ({}, testInfo) => {
      graphName = getRandomString("csvBlob");
      await apiCall.addGraph(graphName);
      const graph = await browser.createNewPage(GraphPage, urls.graphUrl);
      const page = await browser.getPage();
      const pathname = "csv-temp/test-owner-blob-key.csv";
      const token = "vercel_blob_client_teststore_fake";
      const requests: Array<{ action: string | string[] | undefined; method: string | undefined;
        pathname: string | null; authorization: string | undefined; contentType: string | string[] | undefined;
        access: string | string[] | undefined; body: Buffer | null; httpVersion?: string }> = [];
      const imports: unknown[] = [];
      const isFirefox = testInfo.project.name.includes("Firefox");
      let certDir: string | undefined;
      let storage: ReturnType<typeof createSecureServer> | undefined;
      const sockets = new Set<import("net").Socket>();
      const blobReply = (action: string | string[] | undefined) =>
        action === "create" ? { key: pathname, uploadId: "test-upload" }
          : action === "upload" ? { etag: "test-etag" }
            : action === "complete" ? {
              pathname, url: "https://example.invalid/blob", downloadUrl: "https://example.invalid/blob",
              contentType: "text/csv", contentDisposition: "attachment", etag: "test-etag",
            } : null;
      try {
        await page.route("https://vercel.com/**", route => route.abort());
        // Chromium streams Blob parts with fetch, which fulfilled routes cannot expose, so it goes to a local
        // HTTP/2 server. Firefox's forwarded requests never connected (cause unknown), but its XHR body is
        // visible to Playwright, so it is fulfilled in the page.
        if (isFirefox) {
          await page.route("https://vercel.com/api/blob/mpu**", async route => {
            const request = route.request();
            const headers = request.headers();
            const action = headers["x-mpu-action"];
            requests.push({
              action, method: request.method(),
              pathname: new URL(request.url()).searchParams.get("pathname"),
              authorization: headers.authorization, contentType: headers["x-content-type"],
              access: headers["x-vercel-blob-access"], body: request.postDataBuffer(),
            });
            const result = blobReply(action);
            await route.fulfill({ status: result ? 200 : 400, json: result });
          });
        } else {
          certDir = fs.mkdtempSync(path.join(os.tmpdir(), "blob-upload-test-"));
          const keyFile = path.join(certDir, "key.pem");
          const certFile = path.join(certDir, "cert.pem");
          execFileSync("openssl", [
            "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1",
            "-keyout", keyFile, "-out", certFile, "-subj", "/CN=localhost",
            "-addext", "subjectAltName=IP:127.0.0.1",
          ], { stdio: "ignore" });
          const server = createSecureServer({
            key: fs.readFileSync(keyFile), cert: fs.readFileSync(certFile), allowHTTP1: true,
          }, (request, response) => {
            response.setHeader("access-control-allow-origin", "*");
            response.setHeader("access-control-allow-headers", "*");
            response.setHeader("access-control-allow-methods", "POST, OPTIONS");
            if (request.method === "OPTIONS") {
              response.writeHead(204).end();
              return;
            }
            const chunks: Buffer[] = [];
            request.on("data", (chunk: Buffer) => chunks.push(chunk));
            request.on("end", () => {
              const action = request.headers["x-mpu-action"];
              requests.push({
                action, method: request.method,
                pathname: new URL(request.url ?? "/", "https://127.0.0.1").searchParams.get("pathname"),
                authorization: request.headers.authorization,
                contentType: request.headers["x-content-type"],
                access: request.headers["x-vercel-blob-access"],
                body: Buffer.concat(chunks),
                httpVersion: request.httpVersion,
              });
              const result = blobReply(action);
              response.writeHead(result ? 200 : 400, { "content-type": "application/json" });
              response.end(JSON.stringify(result));
            });
          });
          storage = server;
          server.on("connection", (socket) => {
            sockets.add(socket);
            socket.on("close", () => sockets.delete(socket));
          });
          await new Promise<void>((resolve, reject) => {
            server.once("error", reject);
            server.listen(0, "127.0.0.1", resolve);
          });
          const address = server.address();
          assert.ok(address && typeof address !== "string");
          await page.route("https://vercel.com/api/blob/mpu**", route => {
            const url = new URL(route.request().url());
            return route.continue({ url: `https://127.0.0.1:${address.port}${url.pathname}${url.search}` });
          });
        }
        await page.route("**/api/csv-temp/direct", route => route.fulfill({ json: {
          key: "blob-key",
          upload: { type: "blob-client-token", pathname, token, access: "private", multipart: true, contentType: "text/csv" },
        } }));
        await page.route(`**/api/graph/${graphName}/load-csv`, async route => {
          imports.push(route.request().postDataJSON());
          await route.fulfill({ json: { message: "Blob import accepted" } });
        });
        await page.route("**/api/csv-temp/blob-key", route => route.fulfill({ status: 204 }));

        await graph.uploadCsvToTemp(graphName, CSV_FIXTURE);
        await expect(graph.loadCsvRunConfirm).toBeVisible();
        expect(requests.map(({ action }) => action)).toEqual(["create", "upload", "complete"]);
        if (!isFirefox) expect(requests.map(({ httpVersion }) => httpVersion)).toEqual(["2.0", "2.0", "2.0"]);
        for (const request of requests) {
          expect(request.method).toBe("POST");
          expect(request.pathname).toBe(pathname);
          expect(request.authorization).toBe(`Bearer ${token}`);
          expect(request.contentType).toBe("text/csv");
          expect(request.access).toBe("private");
        }
        expect(requests[1].body).toEqual(fs.readFileSync(CSV_FIXTURE));
        await graph.setLoadCsvBody(CSV_LOAD_BODY);
        await graph.clickLoadCsvRun();
        await expect(graph.toast).toContainText("Blob import accepted");
        expect(imports).toEqual([{ key: "blob-key", withHeaders: true, body: CSV_LOAD_BODY }]);
      } finally {
        sockets.forEach(socket => socket.destroy());
        const server = storage;
        if (server?.listening) {
          await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
        }
        if (certDir) fs.rmSync(certDir, { recursive: true, force: true });
      }
    });
  });

  test(`@admin A rejected direct CSV upload reports the storage error and allows retry`, async () => {
    graphName = getRandomString("csvDirectFailure");
    await apiCall.addGraph(graphName);
    const graph = await browser.createNewPage(GraphPage, urls.graphUrl);
    const page = await browser.getPage();
    let uploads = 0;
    await page.route("**/api/csv-temp/direct", (route) => route.fulfill({ json: {
      key: "direct-key", upload: {
        type: "s3-presigned-put", method: "PUT", url: new URL("/mock-direct-csv", page.url()).href, headers: {},
      },
    } }));
    await page.route("**/mock-direct-csv", async (route) => {
      uploads += 1;
      await route.fulfill(uploads === 1 ? { status: 403, body: "Storage rejected upload" } : { status: 200 });
    });
    await page.route("**/api/csv-temp/direct-key", (route) => route.fulfill({ status: 204 }));

    await graph.openUploadDialog(graphName);
    await graph.selectUploadTab("csv");
    await graph.setUploadFile(CSV_FIXTURE);
    await graph.csvUploadTempConfirm.click();
    await expect(graph.errorToast).toContainText("S3 upload failed (403): Storage rejected upload.");
    await expect(graph.csvUploadTempConfirm).toBeEnabled();
    await expect(graph.uploadDialog).toContainText(CSV_FILE_NAME);
    await graph.csvUploadTempConfirm.click();
    await expect(graph.loadCsvRunConfirm).toBeVisible();
    expect(uploads).toBe(2);
    const deletion = page.waitForRequest((request) => request.method() === "DELETE" && request.url().endsWith("/api/csv-temp/direct-key"));
    await graph.clickUploadCancel();
    const connectionId = await graph.getActiveConnectionId();
    expect(connectionId).toBeTruthy();
    expect((await deletion).headers()["x-connection-id"]).toBe(connectionId);
  });

  test(`@admin Upload CSV button is disabled until a CSV file is selected`, async () => {
    graphName = getRandomString("csvNoInput");
    await apiCall.addGraph(graphName);
    const graph = await browser.createNewPage(GraphPage, urls.graphUrl);
    await graph.openUploadDialog(graphName);
    await graph.selectUploadTab("csv");
    // No file selected — the "Upload CSV" button should be disabled.
    expect(await graph.csvUploadTempConfirm.isDisabled()).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// POST /api/upload: multipart validation and the read-only guard
// ---------------------------------------------------------------------------
// Editor shortcuts and failure handling in the upload dialog
// ---------------------------------------------------------------------------
test.describe("Upload Graph – editor and failure handling", () => {
  let browser: BrowserWrapper;
  let apiCall: ApiCalls;
  let graphName: string;

  test.beforeEach(async () => {
    browser = new BrowserWrapper();
    apiCall = new ApiCalls();
    graphName = getRandomString("uploadFailure");
    await apiCall.addGraph(graphName);
  });

  test.afterEach(async () => {
    try {
      await browser.closeBrowser();
    } finally {
      const { message } = await apiCall.removeGraph(graphName, "admin");
      expect(message).toMatch(/deleted|empty key/i);
    }
  });

  const openGraphPage = async () => {
    const graph = await browser.createNewPage(GraphPage, urls.graphUrl);
    return { graph, page: await browser.getPage() };
  };

  const isPropertyKeyInfo = (url: URL) =>
    url.pathname === `/api/graph/${graphName}/info` && url.searchParams.get("type") === "(property key)";

  test(`@admin The LOAD CSV editor handles suggestions, newline and run shortcuts`, async () => {
    const { graph } = await openGraphPage();
    await graph.uploadCsvToTemp(graphName, CSV_FIXTURE);
    await graph.setLoadCsvBody(CSV_LOAD_BODY);
    await graph.focusLoadCsvEditorEnd();
    await graph.pressKey("Control+Space");
    await expect(graph.loadCsvSuggestions).toBeVisible();
    // Replacing the body dismisses the list; Escape would close the whole dialog.
    await graph.setLoadCsvBody(CSV_LOAD_BODY);
    await expect(graph.loadCsvSuggestions).toBeHidden();
    await graph.focusLoadCsvEditorEnd();

    await graph.pressKey("ControlOrMeta+Enter");
    await expect.poll(async () => (await graph.loadCsvBody()).split("\n").length).toBe(2);

    await graph.pressKey("Enter");
    await expect(graph.toast).toContainText("LOAD CSV completed");
    expect(await countPeople(apiCall, graphName)).toBe(3);
  });

  test(`@admin Unusable direct-upload responses are reported and keep the CSV selected`, async () => {
    const { graph, page } = await openGraphPage();
    const storageUrl = new URL("/mock-storage", urls.graphUrl).href;
    let attempt = 0;
    await page.route(storageUrl, (route) => route.fulfill({ status: 200 }));
    await page.route("**/api/csv-temp/direct", async (route) => {
      attempt += 1;
      if (attempt === 1) return route.fulfill({ json: { upload: {} } });
      if (attempt === 2) {
        return route.fulfill({
          json: { key: "", upload: { type: "s3-presigned-put", method: "PUT", url: storageUrl, headers: {} } },
        });
      }
      return route.fulfill({ status: 500, contentType: "text/plain", body: "not json" });
    });
    await page.route("**/api/csv-temp", (route) => route.fulfill({ status: 400, json: { message: "Proxy rejected upload" } }));
    await graph.openUploadDialog(graphName);
    await graph.selectUploadTab("csv");
    await graph.setUploadFile(CSV_FIXTURE);

    for (const message of ["Unexpected direct-upload response.", "Failed to obtain upload key.", "Failed to prepare direct upload."]) {
      await graph.csvUploadTempConfirm.click();
      await expect(graph.errorToast.filter({ hasText: message })).toBeVisible();
      await expect(graph.csvUploadTempConfirm).toBeEnabled();
      await expect(graph.uploadDialog).toContainText(CSV_FILE_NAME);
    }
    expect(attempt).toBe(3);
  });

  test(`@admin A file that cannot be read reports that no preview is available`, async () => {
    const { graph, page } = await openGraphPage();
    await graph.openUploadDialog(graphName);
    await graph.selectUploadTab("csv");
    await graph.setUploadFile(CSV_FIXTURE);
    await page.evaluate(() => {
      Blob.prototype.text = () => Promise.reject(new DOMException("unreadable", "NotReadableError"));
    });
    await graph.uploadViewFile.click();
    await expect(graph.errorToast).toContainText("Preview unavailable");
  });

  test(`@admin A LOAD CSV whose response is lost is reported as uncertain`, async () => {
    const { graph, page } = await openGraphPage();
    await page.route(`**/api/graph/${graphName}/load-csv`, (route) => route.abort("connectionreset"));
    await graph.uploadCsvToTemp(graphName, CSV_FIXTURE);
    await graph.setLoadCsvBody(CSV_LOAD_BODY);
    await graph.clickLoadCsvRun();
    await expect(graph.errorToast.filter({ hasText: "Upload state uncertain" })).toBeVisible();
    await expect(graph.loadCsvRunConfirm).toBeEnabled();
  });

  for (const [failure, handle] of [
    ["rejected", (route: Route) => route.fulfill({ status: 500, json: { message: "Info unavailable" } })],
    ["lost", (route: Route) => route.abort("connectionreset")],
  ] as const) {
    test(`@admin A LOAD CSV still completes when the metadata refresh is ${failure}`, async () => {
      const { graph, page } = await openGraphPage();
      let refreshes = 0;
      await page.route(isPropertyKeyInfo, (route) => { refreshes += 1; return handle(route); });
      // Only an import that returns rows refreshes the graph metadata.
      await graph.loadCsvData(graphName, CSV_FIXTURE, `${CSV_LOAD_BODY} RETURN row.name`);
      await expect(graph.toast).toContainText("LOAD CSV completed");
      expect(refreshes).toBeGreaterThan(0);
      expect(await countPeople(apiCall, graphName)).toBe(3);
    });

    test(`@admin A Cypher upload still completes when the metadata refresh is ${failure}`, async () => {
      const { graph, page } = await openGraphPage();
      await graph.selectGraphByName(graphName);
      let refreshes = 0;
      await page.route(isPropertyKeyInfo, (route) => { refreshes += 1; return handle(route); });
      await graph.uploadGraphData(graphName, "cypher", CYPHER_FIXTURE);
      await expect(graph.toast).toContainText("Upload completed");
      expect(refreshes).toBeGreaterThan(0);
    });
  }
});

// ---------------------------------------------------------------------------
test.describe("Upload API – /api/upload", () => {
  const apiCall = new ApiCalls();
  const cypherPart = (overrides: { name?: string; mimeType?: string } = {}) => ({
    name: "valid.cypher",
    mimeType: "text/plain",
    buffer: Buffer.from("CREATE (:City {name: 'Rome'});"),
    ...overrides,
  });

  test(`@admin Validate a request whose only part uses the wrong field name is rejected as having no file`, async ({ request }) => {
    // The route only reads the "file" field and ignores any other part, so no file is seen.
    const { status, body } = await apiCall.uploadFile(request, { attachment: cypherPart() });
    expect(status).toBe(400);
    expect(body.error).toBe("No file uploaded.");
  });

  for (const [description, part] of [
    ["an extension that is not allowed", cypherPart({ name: "people.json", mimeType: "application/json" })],
    ["a MIME type that does not match the extension", cypherPart({ mimeType: "image/png" })],
  ] as const) {
    test(`@admin Validate a file with ${description} is rejected`, async ({ request }) => {
      const { status, body } = await apiCall.uploadFile(request, { file: part });
      expect(status).toBe(400);
      expect(body.error).toBe("Invalid file type.");
    });
  }

  test(`@admin Reject a Cypher file larger than 5 MiB`, async ({ request }) => {
    const { status, body } = await apiCall.uploadFile(request, {
      file: { ...cypherPart(), buffer: Buffer.alloc(5 * 1024 * 1024 + 1, "a") },
    });
    expect(status).toBe(413);
    expect(body.error).toBe("File is too large.");
  });

  test(`@readonly Validate a read-only user cannot upload a file`, async ({ request }) => {
    const { status, body } = await apiCall.uploadFile(request, { file: cypherPart() });
    expect(status).toBe(403);
    expect(body.error).toBe("You do not have permission to upload files.");
  });
});

// ---------------------------------------------------------------------------
// Dump restore: export a populated graph, restore it into an existing graph
// Temporarily skipped — dump restore is disabled (DUMP_RESTORE_ENABLED=false)
// due to a FalkorDB RESTORE bug. Re-enable this suite when the flag is flipped.
// ---------------------------------------------------------------------------
test.describe.skip("Upload Graph – Dump restore", () => {
  let browser: BrowserWrapper;
  let apiCall: ApiCalls;

  test.beforeEach(async () => {
    browser = new BrowserWrapper();
    apiCall = new ApiCalls();
  });

  test.afterEach(async () => {
    await browser.closeBrowser();
  });

  test(`@admin Export a graph as a dump then restore it into another graph via Upload Data`, async () => {
    const sourceGraph = getRandomString("dumpSource");
    const destGraph = getRandomString("dumpDest");

    // Create source graph with 5 nodes
    await apiCall.addGraph(sourceGraph);
    await apiCall.runQuery(
      sourceGraph,
      "UNWIND range(1, 5) AS i CREATE (:Item {id: i})"
    );

    // Export → download the .dump file, saving it with its real filename so the
    // extension is preserved (the upload API validates by file extension).
    const graph = await browser.createNewPage(GraphPage, urls.graphUrl);
    const download = await graph.exportGraphByName(sourceGraph);
    const dumpPath = path.join(os.tmpdir(), download.suggestedFilename());
    await download.saveAs(dumpPath);
    expect(fs.existsSync(dumpPath)).toBe(true);

    // Create an empty destination graph
    await apiCall.addGraph(destGraph);

    // Navigate back (manage panel closes after export)
    await graph.refreshPage();

    // Restore into the destination graph via Upload Data → Restore tab
    await graph.uploadGraphData(destGraph, "dump", dumpPath);

    expect(await graph.toast.textContent()).toContain("Graph restored successfully");

    // Verify destination graph now has 5 Item nodes
    const result = await apiCall.runQuery(
      destGraph,
      "MATCH (n:Item) RETURN count(n) AS cnt"
    );
    const cnt = result.data[0]?.cnt ?? result.data[0]?.["count(n)"];
    expect(Number(cnt)).toBe(5);

    await fs.promises.unlink(dumpPath).catch(() => {});
    await apiCall.removeGraph(sourceGraph);
    await apiCall.removeGraph(destGraph);
  });

  test(`@admin Restore button is disabled when no file is selected`, async () => {
    const graphName = getRandomString("dumpNoFile");
    await apiCall.addGraph(graphName);

    const graph = await browser.createNewPage(GraphPage, urls.graphUrl);
    await graph.openUploadDialog(graphName);
    // Restore tab is the default — confirm should be disabled with no file
    expect(await graph.uploadConfirm.isDisabled()).toBe(true);

    await apiCall.removeGraph(graphName);
  });
});
