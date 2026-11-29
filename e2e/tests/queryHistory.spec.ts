
import { expect, test } from "@playwright/test";
import BrowserWrapper from "../infra/ui/browserWrapper";
import ApiCalls from "../logic/api/apiCalls";
import urls from '../config/urls.json';
import QueryHistory from "../logic/POM/queryHistoryComponent";
import { getQueryRequestParam, getRandomString } from "../infra/utils";

/**
 * Runs `body`, then removes `graphs` (read after `body`, so it may add to the list).
 * removeGraph resolves with the HTTP status instead of throwing on error responses, so check it;
 * a leak fails the test only when the body passed, so cleanup never replaces the test's own error.
 */
async function withGraphCleanup(apicalls: ApiCalls, graphs: string[], body: () => Promise<void>): Promise<void> {
    let bodyFailed = true;
    try {
        await body();
        bodyFailed = false;
    } finally {
        const results = await Promise.allSettled(graphs.map((name) => apicalls.removeGraph(name, "admin")));
        const failures = results.flatMap((result, index) => {
            if (result.status === "rejected") return [`${graphs[index]}: ${String(result.reason)}`];
            return result.value.status >= 400 ? [`${graphs[index]}: HTTP ${result.value.status}`] : [];
        });
        if (failures.length > 0 && !bodyFailed) throw new Error(`Failed to remove graph(s): ${failures.join("; ")}`);
    }
}

test.describe('Query history Tests', () => {
    let browser: BrowserWrapper;
    let apicalls: ApiCalls;

    test.beforeEach(async () => {
        browser = new BrowserWrapper();
        apicalls = new ApiCalls();
    });

    test.afterEach(async () => {
        await browser.closeBrowser();
    });

    test(`@admin The history Metadata tab stays open and shows the query statistics`, async () => {
        const graphName = getRandomString('queryhistory');
        await apicalls.addGraph(graphName);
        try {
            const graph = await browser.createNewPage(QueryHistory, urls.graphUrl);
            await browser.setPageToFullScreen();
            await graph.selectGraphByName(graphName);
            const query = "CREATE (n:Person { name: 'Alice' }) RETURN n";
            await graph.insertQuery(query);
            await graph.clickRunQuery();
            await graph.clickQueryHistoryButton();
            await graph.selectQueryInHistory(query);
            await graph.clickHistoryTab("Metadata");

            await expect(graph.historyTabPanel).toContainText("Nodes created: 1");
            // The panel used to switch away from a tab it judged empty right after it opened
            await new Promise((resolve) => { setTimeout(resolve, 1000); });
            await expect(graph.historyTab("Metadata")).toHaveAttribute("data-state", "active");
            await expect(graph.historyTabPanel).toContainText("Query internal execution time:");
        } finally {
            await apicalls.removeGraph(graphName, "admin");
        }
    });

    test(`@admin Validate that running a query in the UI saves it in the query history`, async () => {
        const graphName = getRandomString('queryhistory');
        await apicalls.addGraph(graphName);
        const graph = await browser.createNewPage(QueryHistory, urls.graphUrl);
        await browser.setPageToFullScreen();
        await graph.selectGraphByName(graphName);
        const query = "CREATE (n:Person { name: 'Alice' }) RETURN n";
        await graph.insertQuery(query);
        await graph.clickRunQuery();
        await graph.clickQueryHistoryButton();
        expect(await graph.getQueryHistory(query)).toBe(true);
        await apicalls.removeGraph(graphName);
    });

    test(`@admin Validate that executing a query from the query history correctly displays the results in the canvas`, async () => {
        const graphName = getRandomString('queryhistory');
        await apicalls.addGraph(graphName);
        const graph = await browser.createNewPage(QueryHistory, urls.graphUrl);
        await browser.setPageToFullScreen();
        await graph.selectGraphByName(graphName);
        const query = "MERGE (n:Person { name: 'Alice' }) RETURN n";
        await graph.insertQuery(query);
        await graph.clickRunQuery();
        await graph.runAQueryFromHistory(query);
        const searchQuery = `Alice`;
        await graph.searchElementInCanvas(searchQuery);
        await graph.hoverAtCanvasCenter();
        await expect(graph.nodeCanvasToolTip).toBeVisible();
        await expect(graph.nodeCanvasToolTip).toHaveText(searchQuery);
        await apicalls.removeGraph(graphName);        
    });

    test(`@admin verify query selection from history displays the correct query`, async () => {
        const graph = await browser.createNewPage(QueryHistory, urls.graphUrl);
        await browser.setPageToFullScreen();
        const graphName = getRandomString('queryhistory');
        await graph.addGraph(graphName);
        const query = "CREATE (n:Person { name: 'Alice' }) RETURN n";
        await graph.insertQuery(query);
        await graph.clickRunQuery(false);
        await graph.clickQueryHistoryButton();
        await graph.clickSelectQueryInHistory(query);
        expect(await graph.getQueryHistoryEditorContent(query)).toBe("CREATE (n:Person { name: 'Alice' }) RETURN n");
        await apicalls.removeGraph(graphName);
    });

    test(`@admin Ctrl+F opens the find widget in the history panel editor`, async () => {
        const graphName = getRandomString('queryhistory');
        await apicalls.addGraph(graphName);
        const graph = await browser.createNewPage(QueryHistory, urls.graphUrl);
        await browser.setPageToFullScreen();
        await graph.selectGraphByName(graphName);
        const query = "MATCH (n) RETURN n";
        await graph.insertQuery(query);
        await graph.clickRunQuery(false);
        await graph.clickQueryHistoryButton();
        await graph.clickSelectQueryInHistory(query);
        // Click inside the history panel editor to focus it
        await graph.clickHistoryPanelEditor();
        // Press Ctrl+F — should open Monaco's find widget
        await graph.openFindWidget();
        const findVisible = await graph.waitForFindWidget(5000);
        expect(findVisible).toBe(true);
        await apicalls.removeGraph(graphName);
    });

    test(`@admin history panel editor shows autocomplete suggestions`, async () => {
        const graphName = getRandomString('queryhistory');
        await apicalls.addGraph(graphName);
        const graph = await browser.createNewPage(QueryHistory, urls.graphUrl);
        await browser.setPageToFullScreen();
        await graph.selectGraphByName(graphName);
        const query = "MATCH (n) RETURN n";
        await graph.insertQuery(query);
        await graph.clickRunQuery(false);
        await graph.clickQueryHistoryButton();
        await graph.clickSelectQueryInHistory(query);
        // Click inside the history panel editor and trigger completions
        await graph.clickHistoryPanelEditor();
        // Monaco's suggest widget can be slow/racy under load; retry the trigger.
        let suggestVisible = false;
        for (let attempt = 0; attempt < 3 && !suggestVisible; attempt += 1) {
            await graph.triggerSuggestions();
            suggestVisible = await graph.waitForSuggestWidget(5000);
        }
        expect(suggestVisible).toBe(true);
        // At minimum, Cypher keywords (MATCH, RETURN, etc.) should be present
        const count = await graph.getSuggestionCount();
        expect(count).toBeGreaterThan(0);
        await apicalls.removeGraph(graphName);
    });

    test(`@admin Ctrl+F opens the find widget in the fullscreen dialog editor`, async () => {
        const graphName = getRandomString('queryhistory');
        await apicalls.addGraph(graphName);
        const graph = await browser.createNewPage(QueryHistory, urls.graphUrl);
        await browser.setPageToFullScreen();
        await graph.selectGraphByName(graphName);
        const query = "MATCH (n) RETURN n";
        await graph.insertQuery(query);
        // Open the fullscreen dialog editor
        await graph.editorMaximize.click();
        // The dialog editor is a Monaco editor — click to focus it
        await graph.dialogEditor.waitFor({ state: 'visible', timeout: 5000 });
        await graph.dialogEditor.click();
        // Press Ctrl+F — should open Monaco's find widget
        await graph.openFindWidget();
        const findVisible = await graph.waitForFindWidget(5000);
        expect(findVisible).toBe(true);
        await apicalls.removeGraph(graphName);
    });

    test(`@admin Clearing a draft in the fullscreen editor stays cleared after browsing history`, async () => {
        const graphName = getRandomString('queryhistory');
        await apicalls.addGraph(graphName);
        const graph = await browser.createNewPage(QueryHistory, urls.graphUrl);
        await browser.setPageToFullScreen();
        await graph.selectGraphByName(graphName);
        await graph.insertQuery("RETURN 1");
        await graph.clickRunQuery(false);

        await graph.insertQuery("MATCH (n) RETURN n");
        await graph.editorMaximize.click();
        await graph.clickClearInEditorDialog();
        // The Monaco model itself, not just the React state behind data-value.
        await expect(graph.dialogEditor.locator(".view-lines")).toHaveText("");
        await graph.clickMinimizeEditorDialog();
        await expect(graph.editorDialog).toBeHidden();

        // Up to the history entry and Down back to the draft, which must be the cleared one.
        await graph.clickEditorInput();
        await graph.pressEditorKey("ArrowUp");
        await expect(graph.editorContainer).toHaveAttribute("data-value", "RETURN 1");
        await expect(graph.editorContainer.locator(".view-lines")).toHaveText("RETURN 1");
        await graph.pressEditorKey("ArrowDown");
        await expect(graph.editorContainer).toHaveAttribute("data-value", "");
        await expect(graph.editorContainer.locator(".view-lines")).toHaveText("");
        await apicalls.removeGraph(graphName);
    });

    test(`@admin favorite filter shows only favorites and clearing the selected favorite removes the star`, async () => {
        const graphName = getRandomString('queryhistory');
        await apicalls.addGraph(graphName);
        await withGraphCleanup(apicalls, [graphName], async () => {
            const tag = getRandomString('fav');
            const [plainA, favorite, plainB] = [`RETURN '${tag}-a'`, `RETURN '${tag}-b'`, `RETURN '${tag}-c'`];
            const favoriteName = `name-${tag}`;
            const graph = await browser.createNewPage(QueryHistory, urls.graphUrl);
            await browser.setPageToFullScreen();
            await graph.selectGraphByName(graphName);
            await graph.runQueries([plainA, favorite, plainB]);
            await graph.clickQueryHistoryButton();
            for (const query of [plainA, favorite, plainB]) {
                await expect(graph.selectQueryHistory(query)).toBeVisible();
            }

            await graph.addHistoryQueryToFavorites(favorite, favoriteName);
            await expect(graph.historyFavButton(favorite)).toHaveAttribute("aria-label", "Remove from favorites");
            await expect(graph.selectQueryHistory(favorite)).toContainText(favoriteName);

            await graph.clickHistoryFavFilter();
            await expect(graph.selectQueryHistory(favorite)).toBeVisible();
            await expect(graph.selectQueryHistory(plainA)).toHaveCount(0);
            await expect(graph.selectQueryHistory(plainB)).toHaveCount(0);

            await graph.clickHistoryFavFilter();
            await expect(graph.selectQueryHistory(plainA)).toBeVisible();
            await expect(graph.selectQueryHistory(plainB)).toBeVisible();

            await graph.selectHistoryQueries([favorite]);
            await graph.clickHistoryClearSelected();
            await expect(graph.historyFavButton(favorite)).toHaveAttribute("aria-label", "Add to favorites");
            await expect(graph.selectQueryHistory(favorite)).not.toContainText(favoriteName);

            await graph.clickHistoryFavFilter();
            await expect(graph.selectQueryHistory(favorite)).toHaveCount(0);
        });
    });

    test(`@admin delete selected removes only those entries`, async () => {
        const graphName = getRandomString('queryhistory');
        await apicalls.addGraph(graphName);
        await withGraphCleanup(apicalls, [graphName], async () => {
            const tag = getRandomString('delete');
            const [deletedA, deletedB, kept] = [`RETURN '${tag}-a'`, `RETURN '${tag}-b'`, `RETURN '${tag}-c'`];
            const graph = await browser.createNewPage(QueryHistory, urls.graphUrl);
            await browser.setPageToFullScreen();
            await graph.selectGraphByName(graphName);
            await graph.runQueries([deletedA, deletedB, kept]);
            await graph.clickQueryHistoryButton();
            await expect(graph.selectQueryHistory(kept)).toBeVisible();

            const storageKey = await graph.getQueryHistoryStorageKey();
            await expect.poll(() => graph.getStoredQueryHistory(storageKey)).toContain(deletedA);
            await graph.selectHistoryQueries([deletedA, deletedB]);
            await expect(graph.historySelectedCount).toHaveText("2");
            await graph.clickHistoryDelete();

            await expect(graph.selectQueryHistory(deletedA)).toHaveCount(0);
            await expect(graph.selectQueryHistory(deletedB)).toHaveCount(0);
            await expect(graph.selectQueryHistory(kept)).toBeVisible();
            await expect(graph.historySelectedCount).toHaveText("");
            await expect(graph.historyDeleteButton).toBeDisabled();

            await expect.poll(() => graph.getStoredQueryHistory(storageKey)).toContain(kept);
            const stored = await graph.getStoredQueryHistory(storageKey);
            expect(stored).not.toContain(deletedA);
            expect(stored).not.toContain(deletedB);
        });
    });

    test(`@admin export selected downloads a .cypher file with those queries`, async () => {
        const graphName = getRandomString('queryhistory');
        await apicalls.addGraph(graphName);
        await withGraphCleanup(apicalls, [graphName], async () => {
            const tag = getRandomString('export');
            const [exportedA, exportedB, skipped] = [`RETURN '${tag}-a'`, `RETURN '${tag}-b'`, `RETURN '${tag}-c'`];
            const graph = await browser.createNewPage(QueryHistory, urls.graphUrl);
            await browser.setPageToFullScreen();
            await graph.selectGraphByName(graphName);
            await graph.runQueries([exportedA, exportedB, skipped]);
            await graph.clickQueryHistoryButton();
            await expect(graph.selectQueryHistory(skipped)).toBeVisible();

            await graph.selectHistoryQueries([exportedA, exportedB]);
            const { filename, content } = await graph.exportSelectedHistory();

            expect(filename).toMatch(/^falkordb-queries-.+\.cypher$/);
            expect(content).toBe(
                `// graph: ${graphName}\n${exportedA}\n;\n\n// graph: ${graphName}\n${exportedB}\n;\n`
            );
        });
    });

    test(`@admin search and graph filter narrow the list; select-all affects visible rows only`, async () => {
        const firstGraph = getRandomString('queryhistory');
        const secondGraph = getRandomString('queryhistory');
        const created: string[] = [];
        await withGraphCleanup(apicalls, created, async () => {
            await apicalls.addGraph(firstGraph);
            created.push(firstGraph);
            await apicalls.addGraph(secondGraph);
            created.push(secondGraph);
            const tag = getRandomString('filter');
            const [alpha, beta, gamma] = [`RETURN '${tag}-alpha'`, `RETURN '${tag}-beta'`, `RETURN '${tag}-gamma'`];
            const graph = await browser.createNewPage(QueryHistory, urls.graphUrl);
            await browser.setPageToFullScreen();
            await graph.selectGraphByName(firstGraph);
            await graph.runQueries([alpha, beta]);
            await graph.selectGraphByName(secondGraph);
            await graph.runQueries([gamma]);
            await graph.clickQueryHistoryButton();

            // The panel opens scoped to the selected graph
            await expect(graph.selectQueryHistory(gamma)).toBeVisible();
            await expect(graph.selectQueryHistory(alpha)).toHaveCount(0);
            await expect(graph.selectQueryHistory(beta)).toHaveCount(0);

            await graph.clickHistoryGraphFilter(firstGraph);
            await expect(graph.selectQueryHistory(alpha)).toBeVisible();
            await expect(graph.selectQueryHistory(beta)).toBeVisible();
            await expect(graph.selectQueryHistory(gamma)).toBeVisible();

            await graph.clickHistoryGraphFilter(secondGraph);
            await expect(graph.selectQueryHistory(gamma)).toHaveCount(0);
            await expect(graph.selectQueryHistory(alpha)).toBeVisible();
            await expect(graph.selectQueryHistory(beta)).toBeVisible();

            await graph.insertSearchQueryInput(`${tag}-alpha`);
            await expect(graph.selectQueryHistory(beta)).toHaveCount(0);
            await expect(graph.selectQueryHistory(alpha)).toBeVisible();

            await graph.clickHistorySelectAll();
            await expect(graph.historySelectedCount).toHaveText("1");
            await expect(graph.historySelectAllButton).toHaveAttribute("aria-label", "Deselect all queries");

            // Widening the search brings back a row that select-all never touched
            await graph.insertSearchQueryInput("");
            await expect(graph.selectQueryHistory(beta)).toBeVisible();
            await expect(graph.historySelectedCount).toHaveText("1");
            await expect(graph.historySelectAllButton).toHaveAttribute("aria-label", "Select all queries");
        });
    });

    test(`@admin wrap lines toggles; editing a history query and running it adds a new entry`, async () => {
        const graphName = getRandomString('queryhistory');
        await apicalls.addGraph(graphName);
        await withGraphCleanup(apicalls, [graphName], async () => {
            const tag = getRandomString('edit');
            const [original, edited] = [`RETURN '${tag}-original'`, `RETURN '${tag}-edited'`];
            const graph = await browser.createNewPage(QueryHistory, urls.graphUrl);
            await browser.setPageToFullScreen();
            await graph.selectGraphByName(graphName);
            await graph.runQueries([original]);
            await graph.clickQueryHistoryButton();
            await graph.selectQueryInHistory(original);

            await expect(graph.historyWrapLinesCheckbox).toHaveAttribute("aria-checked", "false");
            await expect.poll(() => graph.getHistoryPanelWordWrap()).toBe("off");
            await graph.clickHistoryWrapLines();
            await expect(graph.historyWrapLinesCheckbox).toHaveAttribute("aria-checked", "true");
            await expect.poll(() => graph.getHistoryPanelWordWrap()).toBe("on");
            await graph.clickHistoryWrapLines();
            await expect(graph.historyWrapLinesCheckbox).toHaveAttribute("aria-checked", "false");
            await expect.poll(() => graph.getHistoryPanelWordWrap()).toBe("off");

            await graph.setHistoryPanelQuery(edited);
            await expect(graph.historyPanelEditor).toContainText(edited);
            await graph.clickRunInQueryHistory();
            await expect(graph.historyPanel).toBeHidden();

            await graph.clickQueryHistoryButton();
            await expect(graph.selectQueryHistory(edited)).toBeVisible();
            await expect(graph.selectQueryHistory(original)).toBeVisible();
        });
    });

    test(`@admin history editor blocks invalid syntax and runs the corrected query`, async () => {
        const graphName = getRandomString('queryhistory');
        await apicalls.addGraph(graphName);
        await withGraphCleanup(apicalls, [graphName], async () => {
            const tag = getRandomString('historysyntax');
            const original = `RETURN '${tag}-original'`;
            const corrected = `RETURN '${tag}-corrected'`;
            const graph = await browser.createNewPage(QueryHistory, urls.graphUrl);
            await browser.setPageToFullScreen();
            await graph.selectGraphByName(graphName);
            await graph.runQueries([original]);
            await graph.clickQueryHistoryButton();
            await graph.selectQueryInHistory(original);

            const page = await browser.getPage();
            const queryRequests: string[] = [];
            page.on("request", request => {
                if (request.method() === "POST" && new URL(request.url()).pathname === `/api/graph/${graphName}`) {
                    const query = getQueryRequestParam(request, "query");
                    if (query) queryRequests.push(query);
                }
            });

            await graph.setHistoryPanelQuery("MATCH (");
            await expect(graph.runQueryHistoryButton).toHaveAttribute("aria-label", "Fix the highlighted syntax errors to run");
            await graph.clickRunInQueryHistory();
            await expect(graph.errorToast).toContainText("Syntax Error");
            await expect(graph.historyPanel).toBeVisible();
            expect(queryRequests.some(query => query.startsWith("MATCH ("))).toBe(false);

            await graph.setHistoryPanelQuery(corrected);
            await expect(graph.runQueryHistoryButton).toHaveAttribute("aria-label", "Press Enter to run the query");
            await graph.clickRunInQueryHistory();
            await expect(graph.historyPanel).toBeHidden();
            await expect.poll(() => queryRequests.filter(query => query.startsWith(corrected)).length).toBe(1);
            await graph.clickQueryHistoryButton();
            await expect(graph.selectQueryHistory(corrected)).toBeVisible();
        });
    });

    test(`@admin history editor keyboard shortcuts insert a line, focus search and run`, async () => {
        const graphName = getRandomString('queryhistory');
        await apicalls.addGraph(graphName);
        await withGraphCleanup(apicalls, [graphName], async () => {
            const original = `RETURN '${getRandomString('historykeys')}'`;
            const graph = await browser.createNewPage(QueryHistory, urls.graphUrl);
            await browser.setPageToFullScreen();
            await graph.selectGraphByName(graphName);
            await graph.runQueries([original]);
            await graph.clickQueryHistoryButton();
            await graph.selectQueryInHistory(original);
            await graph.setHistoryPanelQuery("RETURN 1");
            await graph.clickHistoryPanelEditor();
            await graph.pressEditorKey("End");
            await graph.pressEditorKey("Shift+Enter");
            await expect.poll(() => graph.getHistoryPanelValue()).toMatch(/^RETURN 1\r?\n[ \t]*$/);
            await graph.pressEditorKey("Escape");
            await expect(graph.historySearchInput).toBeFocused();
            await graph.clickHistoryPanelEditor();
            await graph.pressEditorKey("Control+Enter");
            await expect(graph.historyPanel).toBeHidden();
            await graph.clickQueryHistoryButton();
            await expect(graph.selectQueryHistory("RETURN 1")).toBeVisible();
        });
    });

    test(`@admin deleting the shown entry from its Explain tab falls back to the failed latest query`, async () => {
        const graphName = getRandomString('queryhistory');
        await apicalls.addGraph(graphName);
        await withGraphCleanup(apicalls, [graphName], async () => {
            const tag = getRandomString('fallback');
            const succeeded = `RETURN '${tag}'`;
            const failed = `RETURN missingFn('${tag}')`;
            const graph = await browser.createNewPage(QueryHistory, urls.graphUrl);
            await browser.setPageToFullScreen();
            await graph.selectGraphByName(graphName);
            await graph.runQueries([succeeded, failed]);
            expect(await graph.getNotificationErrorToast()).toBe(true);
            await graph.clickQueryHistoryButton();

            await graph.selectHistoryQueries([succeeded]);
            await expect(graph.historySelectedCount).toHaveText("1");
            await graph.clickHistoryTab("Explain");
            await expect(graph.historyTab("Explain")).toHaveAttribute("data-state", "active");
            await expect(graph.historyTabPanel).toContainText("Results");

            // Deleting the shown entry shows the latest run, which failed and so has no plan or statistics
            await graph.clickHistoryDelete();
            await expect(graph.selectQueryHistory(succeeded)).toHaveCount(0);
            await expect(graph.historyTab("Explain")).toBeDisabled();
            await expect(graph.historyTab("Metadata")).toBeDisabled();
            await expect(graph.historyTab("Edit Query")).toHaveAttribute("data-state", "active");
            await expect.poll(() => graph.getHistoryPanelValue()).toBe(failed);
        });
    });

    test(`@admin history opened on a graph that has none of its own lists every entry`, async () => {
        const withHistory = getRandomString('queryhistory');
        const withoutHistory = getRandomString('queryhistory');
        const created: string[] = [];
        await withGraphCleanup(apicalls, created, async () => {
            await apicalls.addGraph(withHistory);
            created.push(withHistory);
            await apicalls.addGraph(withoutHistory);
            created.push(withoutHistory);
            const tag = getRandomString('unscoped');
            const [first, second] = [`RETURN '${tag}-a'`, `RETURN '${tag}-b'`];
            const graph = await browser.createNewPage(QueryHistory, urls.graphUrl);
            await browser.setPageToFullScreen();
            await graph.selectGraphByName(withHistory);
            await graph.runQueries([first, second]);
            await graph.selectGraphByName(withoutHistory);
            await graph.clickQueryHistoryButton();

            await expect(graph.selectQueryHistory(first)).toBeVisible();
            await expect(graph.selectQueryHistory(second)).toBeVisible();
            await expect(graph.historyGraphFilter(withHistory)).toBeVisible();
            await expect(graph.historyGraphFilter(withoutHistory)).toHaveCount(0);
        });
    });

});