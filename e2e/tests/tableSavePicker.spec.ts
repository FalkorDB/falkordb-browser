import { expect, test } from "../infra/coverage";
import BrowserWrapper from "../infra/ui/browserWrapper";
import urls from "../config/urls.json";
import ApiCalls from "../logic/api/apiCalls";
import { getRandomString } from "../infra/utils";
import TableSavePicker from "../logic/POM/tableSavePicker";

test.describe("@admin Table save picker", () => {
    let browser: BrowserWrapper;
    let api: ApiCalls;
    let graphName: string;

    test.beforeEach(async () => {
        browser = new BrowserWrapper();
        api = new ApiCalls();
        graphName = getRandomString("table-picker");
        await api.addGraph(graphName);
    });

    test.afterEach(async () => {
        try {
            await browser.closeBrowser();
        } finally {
            const result = await api.removeGraph(graphName, "admin");
            expect(result.status).toBeLessThan(400);
        }
    });

    for (const outcome of ["save", "error"] as const) {
        test(`exports table data when the save picker ${outcome === "save" ? "succeeds" : "fails"}`, async () => {
            const table = await browser.createNewPage(TableSavePicker);
            await table.installSavePicker(outcome);
            await browser.navigateTo(urls.graphUrl);
            await table.selectGraphByName(graphName);
            await table.insertQuery("RETURN 'Alice, \"Bob\"' AS name, 42 AS score");
            await table.clickRunQuery(false);
            await table.clickTableTab();

            const content = '"name","score"\n"Alice, ""Bob""","42"';
            const filename = `${graphName}_table_export.csv`;
            if (outcome === "error") {
                expect(await table.exportTableAsDownload()).toEqual({ filename, content });
            } else {
                await table.clickExportButton();
                await expect.poll(() => table.getSavedTable()).toEqual({
                    options: {
                        suggestedName: filename,
                        types: [{ description: "CSV file", accept: { "text/csv": [".csv"] } }],
                    },
                    content,
                    mimeType: "text/csv;charset=utf-8;",
                    closed: true,
                });
            }
        });
    }
});
