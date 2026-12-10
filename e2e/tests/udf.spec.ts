import { readFile } from "fs/promises";
import type { Route } from "@playwright/test";
import { expect, test } from "../infra/coverage";
import BrowserWrapper from "../infra/ui/browserWrapper";
import UdfPage from "../logic/POM/udfPage";
import ApiCalls from "../logic/api/apiCalls";
import { getRandomString } from "../infra/utils";

// Registers one function per name; falkor.register is how a library exposes them to Cypher.
const libraryCode = (libraryName: string, functionNames: string[]): string =>
  [
    `// ${libraryName}`,
    ...functionNames.flatMap((fn) => [
      `function ${fn}(x) { return x; }`,
      `falkor.register('${fn}', ${fn});`,
    ]),
  ].join("\n");

test.describe("UDF page", () => {
  let browser: BrowserWrapper;
  let apiCall: ApiCalls;
  let libraries: string[];

  const newLibraryName = (): string => {
    const name = getRandomString("udf");
    libraries.push(name);
    return name;
  };

  const expectEditorShows = async (udfPage: UdfPage, code: string) => {
    const lines = code.split("\n");
    await expect.poll(() => udfPage.getEditorText()).toContain(lines[0]);
    const text = await udfPage.getEditorText();
    lines.forEach((line) => expect(text).toContain(line));
  };

  test.beforeEach(async () => {
    browser = new BrowserWrapper();
    apiCall = new ApiCalls();
    libraries = [];
  });

  test.afterEach(async () => {
    try {
      await Promise.allSettled(libraries.map((name) => apiCall.deleteUdf(name)));
      // A deletion that did not take effect would leak into the shared server, so fail the teardown.
      const leaked = (await apiCall.listUdfs()).filter((name) => libraries.includes(name));
      expect(leaked, "UDF libraries left behind by the test").toEqual([]);
    } finally {
      await browser.closeBrowser();
    }
  });

  test("@admin load a library from the UI and see it listed", async () => {
    const name = newLibraryName();
    const functions = ["addOne", "shout"];
    const code = libraryCode(name, functions);
    const udfPage = await browser.createNewPage(UdfPage);
    await udfPage.openUdfPage();

    await udfPage.loadLibrary(name, code);

    await expect.poll(() => udfPage.getLibraryNames()).toContain(name);
    await expect.poll(async () => (await udfPage.getFunctionNames()).sort()).toEqual([...functions].sort());
    expect(await apiCall.listUdfs()).toContain(name);
  });

  test("@admin selecting a library shows its code and functions", async () => {
    const first = newLibraryName();
    const second = newLibraryName();
    const firstFunctions = ["alphaOne", "alphaTwo"];
    const secondFunctions = ["betaOne"];
    const firstCode = libraryCode(first, firstFunctions);
    const secondCode = libraryCode(second, secondFunctions);
    await apiCall.loadUdf(first, firstCode);
    await apiCall.loadUdf(second, secondCode);
    const udfPage = await browser.createNewPage(UdfPage);
    await udfPage.openUdfPage();

    await udfPage.selectLibrary(first);
    await expectEditorShows(udfPage, firstCode);
    await expect.poll(async () => (await udfPage.getFunctionNames()).sort()).toEqual([...firstFunctions].sort());

    await udfPage.selectLibrary(second);
    await expectEditorShows(udfPage, secondCode);
    await expect.poll(async () => (await udfPage.getFunctionNames()).sort()).toEqual([...secondFunctions].sort());
    expect(await udfPage.getEditorText()).not.toContain(first);
  });

  test("@admin a function clicked while its library loads does not jump within the shown one", async () => {
    const shown = newLibraryName();
    const loading = newLibraryName();
    // The shown library names the other one's function (in code, not a comment,
    // which navigation skips), so a jump there is visible.
    // A trailing line keeps it off the last line, where loading code leaves the cursor.
    const shownCode = `${libraryCode(shown, ["alphaOne"])}\nconst elsewhere = "betaOne";\nconst done = true;`;
    const mentionLine = 4;
    await apiCall.loadUdf(shown, shownCode);
    await apiCall.loadUdf(loading, libraryCode(loading, ["betaOne"]));
    const udfPage = await browser.createNewPage(UdfPage);
    const page = await browser.getPage();
    await udfPage.openUdfPage();
    await udfPage.selectLibrary(shown);
    await expectEditorShows(udfPage, shownCode);

    const fail = (route: Route) => route.fulfill({ status: 500, json: { message: "unavailable" } });
    const held: Route[] = [];
    let holding = true;
    await page.route(`**/api/udf/${loading}`, (route) => (holding ? held.push(route) : fail(route)));
    await udfPage.expandLibrary(loading);
    await expect.poll(() => udfPage.getFunctionNames()).toEqual(["betaOne"]);
    const selectionBefore = await udfPage.getEditorSelectionLine();
    expect(selectionBefore).not.toBe(mentionLine);
    await udfPage.clickFunction("betaOne");

    // The load fails, so the panel goes back to the library the editor shows.
    // Fail every request for it, including one the click may still be sending.
    holding = false;
    await Promise.all(held.map(fail));
    await expect.poll(() => udfPage.getFunctionNames()).toEqual(["alphaOne"]);
    expect(await udfPage.getEditorSelectionLine()).toBe(selectionBefore);
  });

  test("@admin a function clicked while its library loads waits for that load, then jumps to it", async () => {
    const shown = newLibraryName();
    const loading = newLibraryName();
    const shownCode = libraryCode(shown, ["alphaOne"]);
    const loadingCode = libraryCode(loading, ["betaOne"]);
    await apiCall.loadUdf(shown, shownCode);
    await apiCall.loadUdf(loading, loadingCode);
    const udfPage = await browser.createNewPage(UdfPage);
    const page = await browser.getPage();
    await udfPage.openUdfPage();
    await udfPage.selectLibrary(shown);
    await expectEditorShows(udfPage, shownCode);

    const held: Route[] = [];
    await page.route(`**/api/udf/${loading}`, (route) => { held.push(route); });
    await udfPage.expandLibrary(loading);
    await expect.poll(() => held.length).toBe(1);
    await udfPage.clickFunction("betaOne");

    // The click joins the request already in flight instead of sending another.
    await Promise.all(held.map((route) => route.continue()));
    await expectEditorShows(udfPage, loadingCode);
    // `function betaOne` is line 2; a fresh load leaves the cursor on the last line.
    await expect.poll(() => udfPage.getEditorSelectionLine()).toBe(2);
    expect(held).toHaveLength(1);
  });

  test("@admin export downloads the selected library", async () => {
    const name = newLibraryName();
    const code = libraryCode(name, ["addOne", "shout"]);
    await apiCall.loadUdf(name, code);
    const udfPage = await browser.createNewPage(UdfPage);
    await udfPage.openUdfPage();

    await udfPage.selectLibrary(name);
    // The export holds whatever library is selected when it is clicked, so wait for ours.
    await expectEditorShows(udfPage, code);
    const download = await udfPage.exportSelected();

    expect(download.suggestedFilename()).toContain(name);
    expect(await readFile(await download.path(), "utf8")).toBe(code);
  });

  test("@admin loading an invalid library shows an error and lists nothing", async () => {
    // Never created, so it is not queued for cleanup.
    const name = getRandomString("udf");
    const udfPage = await browser.createNewPage(UdfPage);
    const page = await browser.getPage();
    await udfPage.openUdfPage();

    const [response] = await Promise.all([
      page.waitForResponse(result =>
        new URL(result.url()).pathname === `/api/udf/${name}` && result.request().method() === "POST"),
      udfPage.submitLibrary(name, "function ( {{ this is not javascript"),
    ]);
    expect(response.status()).toBe(400);
    const { message } = await response.json() as { message: string };
    expect(message).toBeTruthy();

    await expect(udfPage.errorToast).toBeVisible();
    await udfPage.expandErrorDetails();
    await expect(udfPage.errorToastDetails).toHaveText(message);
    expect(await apiCall.listUdfs()).not.toContain(name);
  });

  test("@admin a dropped file names the library after itself", async () => {
    const name = newLibraryName();
    const code = libraryCode(name, ["fromFile"]);
    const udfPage = await browser.createNewPage(UdfPage);
    await udfPage.openUdfPage();

    await udfPage.chooseLibraryFile(`${name}.js`, code);
    await expect(udfPage.nameInput).toHaveValue(name);
    await udfPage.clickLoadButton();

    await expect(udfPage.loadDialog).toBeHidden();
    await expect(udfPage.successToast).toContainText("UDF loaded successfully");
    await expect.poll(() => udfPage.getLibraryNames()).toContain(name);
    await expect.poll(() => udfPage.getFunctionNames()).toEqual(["fromFile"]);
    expect(await apiCall.listUdfs()).toContain(name);
  });

  test("@admin deleting the shown library removes it and clears the editor", async () => {
    const shown = newLibraryName();
    const other = newLibraryName();
    const shownCode = libraryCode(shown, ["alphaOne"]);
    await apiCall.loadUdf(shown, shownCode);
    await apiCall.loadUdf(other, libraryCode(other, ["betaOne"]));
    const udfPage = await browser.createNewPage(UdfPage);
    await udfPage.openUdfPage();
    await udfPage.selectLibrary(shown);
    await expectEditorShows(udfPage, shownCode);

    await udfPage.openDeleteDialog(shown);
    await expect(udfPage.deleteButton).toHaveText(`Delete ${shown}`);
    await udfPage.confirmDelete();

    await expect(udfPage.successToast).toContainText(`UDF deleted successfully (${shown})`);
    await expect(udfPage.loadDialog).toBeHidden();
    await expect.poll(() => udfPage.getLibraryNames()).not.toContain(shown);
    expect(await udfPage.getLibraryNames()).toContain(other);
    await expect.poll(() => udfPage.getEditorText()).toContain("Select a Library to view its code");
    expect(await udfPage.getFunctionNames()).toEqual([]);
    expect(await apiCall.listUdfs()).not.toContain(shown);
  });

  test("@admin a rejected delete keeps the library, and retrying deletes it", async () => {
    const shown = newLibraryName();
    const target = newLibraryName();
    const shownCode = libraryCode(shown, ["alphaOne"]);
    await apiCall.loadUdf(shown, shownCode);
    await apiCall.loadUdf(target, libraryCode(target, ["betaOne"]));
    const udfPage = await browser.createNewPage(UdfPage);
    const page = await browser.getPage();
    await udfPage.openUdfPage();
    await udfPage.selectLibrary(shown);
    await expectEditorShows(udfPage, shownCode);

    // Only the first DELETE is refused; the retry reaches the server.
    let rejected = 0;
    await page.route(`**/api/udf/${target}`, (route) => {
      if (route.request().method() !== "DELETE" || rejected > 0) return route.fallback();
      rejected += 1;
      return route.fulfill({ status: 400, json: { message: "refused" } });
    });
    await udfPage.openDeleteDialog(target);
    await udfPage.confirmDelete();

    await expect(udfPage.errorToast).toContainText("Failed to delete UDF");
    await expect(udfPage.deleteButton).toHaveText(`Delete ${target}`);
    await expect(udfPage.deleteButton).toBeEnabled();
    expect(await udfPage.getLibraryNames()).toContain(target);
    expect(await apiCall.listUdfs()).toContain(target);

    await udfPage.confirmDelete();

    await expect(udfPage.successToast).toContainText(`UDF deleted successfully (${target})`);
    await expect(udfPage.loadDialog).toBeHidden();
    await expect.poll(() => udfPage.getLibraryNames()).not.toContain(target);
    expect(rejected).toBe(1);
    expect(await apiCall.listUdfs()).not.toContain(target);
    // Another library was deleted, so the shown one stays on screen.
    await expectEditorShows(udfPage, shownCode);
    expect(await udfPage.getFunctionNames()).toEqual(["alphaOne"]);
  });

  test("@admin flush reports a refusal, and clears the panel once it succeeds", async () => {
    const name = newLibraryName();
    const code = libraryCode(name, ["alphaOne"]);
    await apiCall.loadUdf(name, code);
    const udfPage = await browser.createNewPage(UdfPage);
    const page = await browser.getPage();
    await udfPage.openUdfPage();
    await udfPage.selectLibrary(name);
    await expectEditorShows(udfPage, code);

    // A real flush deletes every library on the server, including those of tests
    // running in parallel, so both answers are stubbed: first a refusal, then success.
    let flushes = 0;
    await page.route("**/api/udf", (route) => {
      if (route.request().method() !== "DELETE") return route.fallback();
      flushes += 1;
      return route.fulfill(flushes === 1 ? { status: 400, json: { message: "refused" } } : { status: 200, json: {} });
    });
    await udfPage.openFlushDialog();
    await udfPage.confirmFlush();

    await expect(udfPage.errorToast).toContainText("Failed to flush UDFs");
    await expect(udfPage.flushButton).toBeEnabled();
    expect(await udfPage.getLibraryNames()).toContain(name);
    await expectEditorShows(udfPage, code);

    await udfPage.confirmFlush();

    await expect(udfPage.successToast).toContainText("UDFs flushed successfully");
    await expect(udfPage.loadDialog).toBeHidden();
    await expect.poll(() => udfPage.getLibraryNames()).toEqual([]);
    await expect.poll(() => udfPage.getEditorText()).toContain("Select a Library to view its code");
    expect(flushes).toBe(2);
  });

  test("@admin a library that cannot be reached reports it and keeps the shown one", async () => {
    const shown = newLibraryName();
    const unreachable = newLibraryName();
    const shownCode = libraryCode(shown, ["alphaOne"]);
    await apiCall.loadUdf(shown, shownCode);
    await apiCall.loadUdf(unreachable, libraryCode(unreachable, ["betaOne"]));
    const udfPage = await browser.createNewPage(UdfPage);
    const page = await browser.getPage();
    await udfPage.openUdfPage();
    await udfPage.selectLibrary(shown);
    await expectEditorShows(udfPage, shownCode);

    await page.route(`**/api/udf/${unreachable}`, (route) =>
      (route.request().method() === "GET" ? route.abort("connectionreset") : route.fallback()));
    await udfPage.expandLibrary(unreachable);

    await expect(udfPage.errorToast).toContainText(`Failed to load the library ${unreachable}`);
    // The panel opens the library the editor still shows again.
    await expect.poll(() => udfPage.getFunctionNames()).toEqual(["alphaOne"]);
    await expectEditorShows(udfPage, shownCode);
    expect(await udfPage.getEditorText()).not.toContain(unreachable);
  });
});
