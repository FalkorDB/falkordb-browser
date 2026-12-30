
import { expect, type Page } from "@playwright/test";
import { test } from "../infra/coverage";
import path from "path";
import BrowserWrapper from "../infra/ui/browserWrapper";
import ApiCalls from "../logic/api/apiCalls";
import urls from '../config/urls.json';
import QueryHistory from "../logic/POM/queryHistoryComponent";
import { getQueryRequestParam, getRandomString } from "../infra/utils";

/**
 * Runs `body`, then removes `graphs` (read after `body`, so it may add to the list).
 * removeGraph resolves with the HTTP status instead of throwing on error responses, so check it.
 * The check is soft: a leak always fails the test, and when the body failed too it is reported
 * next to the body's own error instead of replacing it.
 */
async function withGraphCleanup(apicalls: ApiCalls, graphs: string[], body: () => Promise<void>): Promise<void> {
    try {
        await body();
    } finally {
        const results = await Promise.allSettled(graphs.map((name) => apicalls.removeGraph(name, "admin")));
        const failures = results.flatMap((result, index) => {
            if (result.status === "rejected") return [`${graphs[index]}: ${String(result.reason)}`];
            return result.value.status >= 400 ? [`${graphs[index]}: HTTP ${result.value.status}`] : [];
        });
        expect.soft(failures, "graphs that cleanup failed to remove").toEqual([]);
    }
}

async function getStoredProfiles(graph: QueryHistory, key: string): Promise<Array<{
    text: string;
    profile: string[];
    graphName: string;
}>> {
    const stored = await graph.getStoredQueryHistory(key);
    if (stored === null) throw new Error(`Query history is missing for ${key}`);
    return JSON.parse(stored);
}

async function getStoredHistoryQueries(graph: QueryHistory, key: string, graphName: string) {
    const stored = await graph.getStoredQueryHistory(key);
    if (stored === null) return [];
    const entries = JSON.parse(stored) as Array<{
        text: string;
        graphName: string;
        timestamp: number;
        status: string;
    }>;
    return entries.filter((entry) => entry.graphName === graphName)
        .map(({ text, timestamp, status }) => ({ text, timestamp, status }));
}

async function runOrderedHistoryQueries(
    graph: QueryHistory,
    page: Page,
    graphName: string,
    storageKey: string,
    queries: string[],
) {
    const timestamp = Date.now();
    const expected = queries.map((text, index) => ({
        text,
        timestamp: timestamp + index * 1000,
        status: "Success",
    }));
    for (const [index, entry] of expected.entries()) {
        await page.clock.setFixedTime(entry.timestamp);
        await graph.insertQuery(entry.text);
        await expect(graph.editorRun).toBeEnabled();
        const response = page.waitForResponse((result) =>
            new URL(result.url()).pathname === `/api/graph/${graphName}`
            && getQueryRequestParam(result.request(), "query") === entry.text
        );
        await graph.pressMainEditorRunShortcut();
        expect((await response).ok()).toBe(true);
        await expect.poll(() => getStoredHistoryQueries(graph, storageKey, graphName))
            .toEqual(expected.slice(0, index + 1));
    }
    return expected;
}

test.describe('Query history Tests', () => {
    let browser: BrowserWrapper;
    let apicalls: ApiCalls;
    let browserClosed: boolean;

    test.beforeEach(async () => {
        browser = new BrowserWrapper();
        apicalls = new ApiCalls();
        browserClosed = false;
    });

    test.afterEach(async () => {
        if (!browserClosed) await browser.closeBrowser();
    });

    test("@admin main editor shortcut still runs queries after opening and closing history", async () => {
        const graphName = getRandomString("queryhistory-shortcut");
        const tag = getRandomString("shortcut");
        const queries = [0, 1, 2].map((index) => `RETURN '${tag}-${index}' LIMIT 1`);
        const historyQuery = `RETURN '${tag}-history' LIMIT 1`;

        await withGraphCleanup(apicalls, [graphName], async () => {
            await apicalls.addGraph(graphName);
            const graph = await browser.createNewPage(QueryHistory, urls.graphUrl);
            const page = await browser.getPage();
            await browser.setPageToFullScreen();
            await graph.selectGraphByName(graphName);
            const executions = new Map<string, number>();
            page.on("request", (request) => {
                if (new URL(request.url()).pathname !== `/api/graph/${graphName}`) return;
                const query = getQueryRequestParam(request, "query");
                if (query && [...queries, historyQuery].includes(query)) {
                    executions.set(query, (executions.get(query) ?? 0) + 1);
                }
            });
            const responseFor = (query: string) => page.waitForResponse((response) =>
                new URL(response.url()).pathname === `/api/graph/${graphName}`
                && getQueryRequestParam(response.request(), "query") === query
            );

            for (const [index, query] of queries.entries()) {
                await graph.insertQuery(query);
                await expect(graph.editorRun).toBeEnabled();
                const response = responseFor(query);
                await graph.pressMainEditorRunShortcut();
                expect((await response).ok()).toBe(true);
                await expect(graph.editorRun).toBeEnabled();
                if (index < queries.length - 1) {
                    await graph.clickQueryHistoryButton();
                    await expect(graph.historyPanelEditor).toBeVisible();
                    await graph.closeHistoryPanel();
                    await expect(graph.historyPanel).toBeHidden();
                }
            }

            await graph.clickQueryHistoryButton();
            await graph.setHistoryPanelQuery(historyQuery);
            await expect(graph.runQueryHistoryButton).toBeEnabled();
            const response = responseFor(historyQuery);
            await graph.pressHistoryEditorRunShortcut();
            expect((await response).ok()).toBe(true);
            await expect(graph.historyPanel).toBeHidden();
            for (const query of [...queries, historyQuery]) expect(executions.get(query)).toBe(1);
        });
    });

    test("@admin text typed the moment the main editor gets focus is kept and run", async () => {
        const graphName = getRandomString("editor-focus");
        const query = "RETURN 1 AS a,\n2 AS b";
        const edited = `${query} LIMIT 1`;

        await withGraphCleanup(apicalls, [graphName], async () => {
            await apicalls.addGraph(graphName);
            const graph = await browser.createNewPage(QueryHistory, urls.graphUrl);
            const page = await browser.getPage();
            await browser.setPageToFullScreen();
            await graph.selectGraphByName(graphName);
            await graph.insertQuery(query);
            await expect(graph.editorContainer).toHaveAttribute("data-value", query);
            await graph.blurMainEditor();
            // An unfocused editor shows the query on one line.
            await expect(graph.editorContainer.locator(".view-line")).toHaveCount(1);

            await graph.focusMainEditorAndType(" LIMIT 1");
            await expect(graph.editorContainer).toHaveAttribute("data-value", edited);

            // A click on the one-line view puts the caret at the end of the restored query.
            await graph.blurMainEditor();
            await expect(graph.editorContainer.locator(".view-line")).toHaveCount(1);
            await graph.editorContainer.click({ position: { x: 60, y: 10 } });
            await page.keyboard.type("0");
            await expect(graph.editorContainer).toHaveAttribute("data-value", `${edited}0`);

            const request = page.waitForRequest((req) => new URL(req.url()).pathname === `/api/graph/${graphName}`);
            await graph.pressMainEditorRunShortcut();
            expect(getQueryRequestParam(await request, "query")).toBe(`${edited}0`);
        });
    });

    test("@admin main editor shortcuts still work after the maximized editor closes", async () => {
        const graphName = getRandomString("editor-maximized");
        const query = "RETURN 1 AS maximized LIMIT 1";

        await withGraphCleanup(apicalls, [graphName], async () => {
            await apicalls.addGraph(graphName);
            const graph = await browser.createNewPage(QueryHistory, urls.graphUrl);
            const page = await browser.getPage();
            await browser.setPageToFullScreen();
            await graph.selectGraphByName(graphName);
            await graph.insertQuery(query);
            await expect(graph.editorContainer).toHaveAttribute("data-value", query);
            await graph.editorMaximize.click();
            const dialogEditor = page.getByRole("dialog").locator(".monaco-editor").first();
            await expect(dialogEditor).toBeVisible();
            await graph.editorMinimize.click();
            await expect(dialogEditor).toBeHidden();

            await graph.clickEditorInput();
            await page.keyboard.press("Shift+Enter");
            await expect(graph.editorContainer).toHaveAttribute("data-value", new RegExp(`^${query}\\r?\\n$`));
            const request = page.waitForRequest((req) => new URL(req.url()).pathname === `/api/graph/${graphName}`);
            await graph.pressMainEditorRunShortcut();
            expect(getQueryRequestParam(await request, "query")).toBe(query);
        });
    });

    test("@admin Ctrl+Enter still runs the main editor's query after the Load CSV editor closes", async () => {
        const graphName = getRandomString("editor-load-csv");
        const query = "RETURN 1 AS uploaded LIMIT 1";

        await withGraphCleanup(apicalls, [graphName], async () => {
            await apicalls.addGraph(graphName);
            const graph = await browser.createNewPage(QueryHistory, urls.graphUrl);
            const page = await browser.getPage();
            await browser.setPageToFullScreen();
            await graph.uploadCsvToTemp(graphName, path.join(__dirname, "../config/fixtures/upload-people.csv"));
            // Its editor, and so its shortcuts, are only there once Monaco has mounted.
            await graph.setLoadCsvBody("RETURN count(row)");
            await graph.clickUploadCancel();
            await expect(graph.uploadConfirm).toBeHidden();
            await expect(async () => {
                await page.keyboard.press("Escape");
                await expect(page.getByRole("dialog")).toHaveCount(0, { timeout: 500 });
            }).toPass();
            await graph.selectGraphByName(graphName);
            await graph.insertQuery(query);
            await expect(graph.editorContainer).toHaveAttribute("data-value", query);
            const request = page.waitForRequest((req) => new URL(req.url()).pathname === `/api/graph/${graphName}`);
            await graph.pressMainEditorRunShortcut();
            expect(getQueryRequestParam(await request, "query")).toBe(query);
        });
    });

    for (const key of ["Enter", "Control+Enter"]) {
        test(`@admin ${key} runs the text typed just before it in both editors`, async () => {
            const graphName = getRandomString("editor-typed");

            await withGraphCleanup(apicalls, [graphName], async () => {
                await apicalls.addGraph(graphName);
                const graph = await browser.createNewPage(QueryHistory, urls.graphUrl);
                const page = await browser.getPage();
                await browser.setPageToFullScreen();
                await graph.selectGraphByName(graphName);
                const typeAndRun = async () => {
                    await page.keyboard.press("Control+End");
                    const request = page.waitForRequest((req) => new URL(req.url()).pathname === `/api/graph/${graphName}`);
                    await page.keyboard.type("0");
                    await page.keyboard.press(key);
                    return getQueryRequestParam(await request, "query");
                };

                await graph.insertQuery("RETURN 1 LIMIT 1");
                await expect(graph.editorContainer).toHaveAttribute("data-value", "RETURN 1 LIMIT 1");
                expect(await typeAndRun()).toBe("RETURN 1 LIMIT 10");
                await expect(graph.editorRun).toBeEnabled();

                await graph.clickQueryHistoryButton();
                await graph.setHistoryPanelQuery("RETURN 2 LIMIT 1");
                // Both editors show the same shared query, so the main one tells when it was stored.
                await expect(graph.editorContainer).toHaveAttribute("data-value", "RETURN 2 LIMIT 1");
                await expect(graph.runQueryHistoryButton).toBeEnabled();
                await graph.historyPanelEditor.click();
                expect(await typeAndRun()).toBe("RETURN 2 LIMIT 10");
            });
        });
    }

    test(`@admin profiling a selected history entry saves its profile to that entry`, async () => {
        const graphName = getRandomString('queryhistory-profile');
        const query = "MATCH (n) RETURN n";
        const historyQuery = "RETURN 3";
        const profile = ["Results | Records produced: 3"];
        const draftProfile = ["Results | Records produced: 0"];
        const timestamp = Date.now();
        const history = [query, historyQuery].map((text, index) => ({
            text,
            explain: [],
            profile: [],
            graphName,
            timestamp: timestamp + index,
            status: "Success" as const,
            elementsCount: 0,
            fav: false
        }));

        await withGraphCleanup(apicalls, [graphName], async () => {
            let releaseProfileResponse = () => {};
            let releaseDraftProfileResponse = () => {};
            try {
                await apicalls.addGraph(graphName);
                const graph = await browser.createNewPage(QueryHistory, urls.graphUrl);
                const page = await browser.getPage();
                const storageKey = await graph.getQueryHistoryStorageKey();
                await page.addInitScript(({ key, queries }) => {
                    localStorage.setItem(key, JSON.stringify(queries));
                }, { key: storageKey, queries: history });
                await browser.navigateTo(urls.graphUrl);
                await browser.setPageToFullScreen();
                await graph.selectGraphByName(graphName);
                await graph.insertQuery(query);
                await graph.clickQueryHistoryButton();
                await expect(graph.historyTab("Edit Query")).toBeEnabled();
                await expect(graph.historyPanelEditor).toBeVisible();
                await expect(graph.historyTab("Profile")).toBeDisabled();
                await expect(graph.historyTab("Metadata")).toBeDisabled();
                await expect(graph.historyTab("Explain")).toBeDisabled();
                await graph.selectQueryInHistory(historyQuery);
                await expect(graph.historyTab("Profile")).toBeEnabled();

                let profiledRequest: unknown;
                let notifyProfileRequest = () => {};
                const profileRequestStarted = new Promise<void>((resolve) => {
                    notifyProfileRequest = resolve;
                });
                const profileResponseGate = new Promise<void>((resolve) => {
                    releaseProfileResponse = resolve;
                });
                let pendingProfiledRequest: unknown;
                let notifyPendingProfileRequest = () => {};
                const pendingProfileRequestStarted = new Promise<void>((resolve) => {
                    notifyPendingProfileRequest = resolve;
                });
                const draftProfileResponseGate = new Promise<void>((resolve) => {
                    releaseDraftProfileResponse = resolve;
                });
                await page.route("**/api/graph/*/profile", async (route) => {
                    const request = route.request().postDataJSON();
                    if (request.query === historyQuery) {
                        profiledRequest = request;
                        notifyProfileRequest();
                        await profileResponseGate;
                        await route.fulfill({ json: { result: profile } });
                    } else if (request.query === query) {
                        pendingProfiledRequest = request;
                        notifyPendingProfileRequest();
                        await draftProfileResponseGate;
                        await route.fulfill({ json: { result: draftProfile } });
                    } else {
                        await route.continue();
                    }
                });
                await graph.clickHistoryTab("Profile");
                await graph.clickHistoryProfileButton();
                await profileRequestStarted;
                expect(profiledRequest).toEqual({ query: historyQuery });

                await graph.selectQueryInHistory(query);
                await expect(graph.historyTab("Profile")).toBeEnabled();
                await graph.clickHistoryTab("Profile");
                await expect(graph.historyTab("Profile")).toHaveAttribute("data-state", "active");
                releaseProfileResponse();
                await expect.poll(async () => {
                    const stored = await getStoredProfiles(graph, storageKey);
                    return stored.find((entry) => entry.text === historyQuery)?.profile;
                }).toEqual(profile);
                await expect(graph.profileTree).not.toBeVisible();

                await graph.clickHistoryProfileButton();
                await pendingProfileRequestStarted;
                expect(pendingProfiledRequest).toEqual({ query });
                await graph.closeHistoryPanel();
                releaseDraftProfileResponse();
                await expect.poll(async () => {
                    const stored = await getStoredProfiles(graph, storageKey);
                    return stored.find((entry) => entry.text === query)?.profile;
                }).toEqual(draftProfile);

                await graph.clickQueryHistoryButton();
                await expect(graph.historyTab("Profile")).toBeEnabled();
                await graph.clickHistoryTab("Profile");
                await expect(graph.profileTree).toContainText("Records produced: 0");

                const stored = await getStoredProfiles(graph, storageKey);
                expect(stored.find((entry) => entry.text === historyQuery)).toMatchObject({
                    profile,
                    graphName
                });
                expect(stored.find((entry) => entry.text === query)).toMatchObject({
                    profile: draftProfile,
                    graphName
                });
            } finally {
                releaseProfileResponse();
                releaseDraftProfileResponse();
                await browser.closeBrowser();
                browserClosed = true;
            }
        });
    });

    test(`@admin a profile result persists when another query commits while it is in flight`, async () => {
        const graphName = getRandomString('queryhistory-profile-race');
        const queryA = "RETURN 3";
        const queryB = "RETURN 5";
        const profile = ["Results | Records produced: 3"];
        const history = [{
            text: queryA,
            explain: [],
            profile: [],
            graphName,
            timestamp: Date.now(),
            status: "Success" as const,
            elementsCount: 0,
            fav: false
        }];

        await withGraphCleanup(apicalls, [graphName], async () => {
            let releaseProfileResponse = () => {};
            let releaseQueryResponse = () => {};
            try {
                await apicalls.addGraph(graphName);
                const graph = await browser.createNewPage(QueryHistory, urls.graphUrl);
                const page = await browser.getPage();
                const storageKey = await graph.getQueryHistoryStorageKey();
                await page.addInitScript(({ key, queries }) => {
                    localStorage.setItem(key, JSON.stringify(queries));
                }, { key: storageKey, queries: history });
                await browser.navigateTo(urls.graphUrl);
                await browser.setPageToFullScreen();
                await graph.selectGraphByName(graphName);
                await graph.insertQuery(queryB);
                await graph.clickQueryHistoryButton();
                await graph.selectQueryInHistory(queryA);
                await graph.clickHistoryTab("Profile");

                let notifyProfileRequest = () => {};
                const profileRequestStarted = new Promise<void>((resolve) => {
                    notifyProfileRequest = resolve;
                });
                const profileResponseGate = new Promise<void>((resolve) => {
                    releaseProfileResponse = resolve;
                });
                await page.route("**/api/graph/*/profile", async (route) => {
                    if (route.request().postDataJSON().query === queryA) {
                        notifyProfileRequest();
                        await profileResponseGate;
                        await route.fulfill({ json: { result: profile } });
                    } else {
                        await route.continue();
                    }
                });
                await graph.clickHistoryProfileButton();
                await profileRequestStarted;

                await graph.closeHistoryPanel();
                await graph.insertQuery(queryB);
                let notifyQueryRequest = () => {};
                const queryRequestStarted = new Promise<void>((resolve) => {
                    notifyQueryRequest = resolve;
                });
                const queryResponseGate = new Promise<void>((resolve) => {
                    releaseQueryResponse = resolve;
                });
                await page.route(
                    (url) => url.pathname === `/api/graph/${encodeURIComponent(graphName)}`,
                    async (route) => {
                        if (route.request().method() === "POST" && route.request().postData()?.includes(queryB)) {
                            notifyQueryRequest();
                            await queryResponseGate;
                        }
                        await route.continue();
                    }
                );
                const runningQuery = graph.clickRunQuery(false);
                await queryRequestStarted;
                releaseProfileResponse();
                await expect.poll(async () => {
                    const stored = await getStoredProfiles(graph, storageKey);
                    return stored.find((entry) => entry.text === queryA)?.profile;
                }).toEqual(profile);
                await graph.clickQueryHistoryButton();
                await expect(graph.historyTab("Profile")).toBeEnabled();
                await graph.clickHistoryTab("Profile");
                await expect(graph.profileTree).toContainText("Records produced: 3");
                await graph.closeHistoryPanel();

                releaseQueryResponse();
                await runningQuery;
                await expect.poll(async () => {
                    const stored = await getStoredProfiles(graph, storageKey);
                    return stored.some((entry) => entry.text === queryB);
                }).toBe(true);
                await expect.poll(async () => {
                    const stored = await getStoredProfiles(graph, storageKey);
                    return stored.find((entry) => entry.text === queryA)?.profile;
                }).toEqual(profile);
                await graph.clickQueryHistoryButton();
                await graph.selectQueryInHistory(queryA);
                await graph.clickHistoryTab("Profile");
                await expect(graph.profileTree).toContainText("Records produced: 3");
            } finally {
                releaseProfileResponse();
                releaseQueryResponse();
                await browser.closeBrowser();
                browserClosed = true;
            }
        });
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

    test("@admin double-clicking an older history entry reruns that query", async () => {
        const graphName = getRandomString("queryhistory-doubleclick");
        const olderQuery = "CREATE (:HistoryOlder)";
        const newerQuery = "CREATE (:HistoryNewer)";

        await withGraphCleanup(apicalls, [graphName], async () => {
            await apicalls.addGraph(graphName);
            const graph = await browser.createNewPage(QueryHistory, urls.graphUrl);
            await browser.setPageToFullScreen();
            await graph.selectGraphByName(graphName);
            await graph.runQueries([olderQuery, newerQuery]);

            const count = async (label: string) => Number((await apicalls.runQuery(
                graphName, `MATCH (n:${label}) RETURN count(n) AS c`
            )).data[0].c);
            await expect.poll(() => count("HistoryOlder")).toBe(1);
            await expect.poll(() => count("HistoryNewer")).toBe(1);

            await graph.clickQueryHistoryButton();
            await expect(graph.selectQueryHistoryButton(olderQuery)).toBeVisible();
            await expect(graph.selectQueryHistoryButton(newerQuery)).toBeVisible();
            await graph.doubleClickHistoryQuery(olderQuery);
            await expect(graph.historyPanel).toBeHidden();
            await expect.poll(() => count("HistoryOlder")).toBe(2);
            expect(await count("HistoryNewer")).toBe(1);
        });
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

    test(`@admin history editor uses the selected graph schema for queries from another graph`, async () => {
        const sourceGraph = getRandomString("queryhistory-schema-source");
        const activeGraph = getRandomString("queryhistory-schema-active");
        const created: string[] = [];
        await withGraphCleanup(apicalls, created, async () => {
            await apicalls.addGraph(sourceGraph);
            created.push(sourceGraph);
            await apicalls.addGraph(activeGraph);
            created.push(activeGraph);
            const graph = await browser.createNewPage(QueryHistory, urls.graphUrl);
            await browser.setPageToFullScreen();

            try {
                const sourceQuery = "CREATE (n:HistorySource { sourceOnly: 1 }) RETURN n";
                const activeQuery = "CREATE (n:HistoryActive { activeOnly: 1 })-[:HistoryActs]->(:`historyns.Dotted`), (:`db.labelsFaux`) RETURN n";
                await graph.selectGraphByName(sourceGraph);
                await graph.runQueries([sourceQuery]);
                await graph.selectGraphByName(activeGraph);
                await graph.runQueries([activeQuery]);
                await expect(graph.graphInfoLabel("HistoryActive")).toBeVisible();
                await expect(graph.graphInfoLabel("db.labelsFaux")).toBeVisible();
                const suggestion = (text: string) => graph.monacoSuggestRows.filter({ hasText: text });

                await graph.insertQuery("");
                await graph.focusMainEditorAndType("CALL db.la");
                await graph.triggerSuggestions();
                await expect(suggestion("labels()")).toBeVisible();
                await expect(suggestion("labelsFaux")).toHaveCount(0);

                await graph.clickQueryHistoryButton();
                await graph.clickHistoryGraphFilter(sourceGraph);
                // The variable matches the typed prefix in every graph, so its row proves the list is ready.
                const prefixQuery = "MATCH (HistoryActVariable) RETURN HistoryAct";

                await graph.selectQueryInHistory(activeQuery);
                await expect.poll(() => graph.getHistoryPanelValue()).toBe(activeQuery);
                await graph.typeInHistoryPanelEditor(prefixQuery);
                await expect(suggestion("HistoryActVariable")).toBeVisible();
                await expect(suggestion("HistoryActive")).toBeVisible();
                await expect(suggestion("HistoryActs")).toBeVisible();

                await graph.selectQueryInHistory(sourceQuery);
                await expect.poll(() => graph.getHistoryPanelValue()).toBe(sourceQuery);
                await graph.typeInHistoryPanelEditor(prefixQuery);
                await expect(suggestion("HistoryActVariable")).toBeVisible();
                await expect(suggestion("HistoryActive")).toBeVisible();
                await expect(suggestion("HistoryActs")).toBeVisible();

                await graph.typeInHistoryPanelEditor("CALL db.");
                await expect(graph.monacoSuggestRows.first()).toBeVisible();
                await graph.typeInHistoryPanelEditor("CALL db.la");
                await graph.triggerSuggestions();
                await expect(suggestion("labels()")).toBeVisible();
                await expect(suggestion("labelsFaux")).toHaveCount(0);
                await graph.typeInHistoryPanelEditor("MATCH (n) RETURN n.");
                await expect(suggestion("activeOnly")).toBeVisible();
                await expect(suggestion("sourceOnly")).toHaveCount(0);
                await graph.typeInHistoryPanelEditor("RETURN historyns.");
                // A dotted label is not a namespace, so there is nothing to complete.
                expect(await graph.waitForSuggestWidget(2000)).toBe(false);
            } finally {
                try {
                    await browser.closeBrowser();
                } finally {
                    browserClosed = true;
                }
            }
        });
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

    test(`@admin history editor shows autocomplete suggestions for the selected graph`, async () => {
        const graphName = getRandomString('queryhistory');
        const propertyKey = "historyAutocompleteProperty";
        await withGraphCleanup(apicalls, [graphName], async () => {
            await apicalls.addGraph(graphName);
            const graph = await browser.createNewPage(QueryHistory, urls.graphUrl);
            await browser.setPageToFullScreen();
            await graph.selectGraphByName(graphName);
            const query = `CREATE (n:HistoryAutocomplete { ${propertyKey}: 1 }) RETURN n`;
            await graph.insertQuery(query);
            await graph.clickRunQuery(false);
            await graph.clickQueryHistoryButton();
            await expect(graph.historyTab("Profile")).toBeDisabled();
            await graph.typeInHistoryPanelEditor("MATCH (n) RETURN n.");

            const suggestVisible = await graph.waitForSuggestWidget(5000);
            expect(suggestVisible).toBe(true);
            await expect(graph.monacoSuggestRows.filter({ hasText: propertyKey })).toHaveCount(1);
        });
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

    test(`@admin Tab reaches the row favorite stars after the rows and Shift+Tab returns to the last row`, async () => {
        const graphName = getRandomString('queryhistory');
        await apicalls.addGraph(graphName);
        await withGraphCleanup(apicalls, [graphName], async () => {
            const tag = getRandomString('tabfav');
            const graph = await browser.createNewPage(QueryHistory, urls.graphUrl);
            await browser.setPageToFullScreen();
            await graph.selectGraphByName(graphName);
            await graph.runQueries([`RETURN '${tag}-a'`, `RETURN '${tag}-b'`]);
            await graph.clickQueryHistoryButton();
            await graph.insertSearchQueryInput(tag);
            await expect(graph.historyRows).toHaveCount(2);
            const highlighted = /(?:^| )border-foreground(?: |$)/;

            await expect(graph.historyRows.nth(0)).toHaveClass(highlighted);
            await graph.pressKey("Tab");
            await expect(graph.historyRows.nth(1)).toHaveClass(highlighted);
            await graph.pressKey("Tab");
            await expect(graph.historyRowFavButton(0)).toBeFocused();
            await graph.pressKey("Tab");
            await expect(graph.historyRowFavButton(1)).toBeFocused();

            await graph.pressKey("Shift+Tab");
            await expect(graph.historyRowFavButton(0)).toBeFocused();
            await graph.pressKey("Shift+Tab");
            await expect(graph.historySearchInput).toBeFocused();
            await expect(graph.historyRows.nth(1)).toHaveClass(highlighted);
            await graph.pressKey("Shift+Tab");
            await expect(graph.historySearchInput).toBeFocused();
            await expect(graph.historyRows.nth(0)).toHaveClass(highlighted);
        });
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

    test(`@admin favoriting the current query preserves it when browsing history`, async () => {
        const graphName = getRandomString("queryhistory-current-fav");
        const tag = getRandomString("currentfav");
        const olderQuery = `RETURN '${tag}-older' LIMIT 1`;
        const currentQuery = `RETURN '${tag}-current' LIMIT 1`;
        const favoriteName = `name-${tag}`;
        const created: string[] = [];

        await withGraphCleanup(apicalls, created, async () => {
            await apicalls.addGraph(graphName);
            created.push(graphName);
            const graph = await browser.createNewPage(QueryHistory, urls.graphUrl);
            const page = await browser.getPage();
            await browser.setPageToFullScreen();
            await graph.selectGraphByName(graphName);
            const storageKey = await graph.getQueryHistoryStorageKey();
            await runOrderedHistoryQueries(graph, page, graphName, storageKey, [olderQuery, currentQuery]);
            const storedCurrentQuery = async () => {
                const stored = await graph.getStoredQueryHistory(storageKey);
                if (stored === null) throw new Error("Query history is missing");
                const entries = JSON.parse(stored) as Array<{
                    text: string;
                    graphName: string;
                    fav: boolean;
                    name?: string;
                }>;
                return entries.find((entry) => entry.text === currentQuery && entry.graphName === graphName);
            };

            await graph.clickQueryHistoryButton();
            await expect(graph.selectQueryHistory(currentQuery)).toBeVisible();
            await expect.poll(() => graph.getHistoryPanelValue()).toBe(currentQuery);
            await graph.addHistoryQueryToFavorites(currentQuery, favoriteName);
            await expect(graph.historyFavButton(currentQuery)).toHaveAttribute("aria-label", "Remove from favorites");
            await expect(graph.selectQueryHistory(currentQuery)).toContainText(favoriteName);
            await expect.poll(storedCurrentQuery).toMatchObject({ fav: true, name: favoriteName });

            await graph.selectHistoryQueries([olderQuery]);
            await expect.poll(() => graph.getHistoryPanelValue()).toBe(olderQuery);
            await graph.selectHistoryQueries([olderQuery]);
            await expect.poll(() => graph.getHistoryPanelValue()).toBe(currentQuery);
            await graph.clickHistoryFavorite(currentQuery);
            await expect(graph.historyFavButton(currentQuery)).toHaveAttribute("aria-label", "Add to favorites");
            await expect(graph.selectQueryHistory(currentQuery)).not.toContainText(favoriteName);
            await expect.poll(storedCurrentQuery).toMatchObject({ fav: false });
            expect((await storedCurrentQuery())?.name).toBeUndefined();

            await graph.selectHistoryQueries([olderQuery]);
            await expect.poll(() => graph.getHistoryPanelValue()).toBe(olderQuery);
            await graph.selectHistoryQueries([olderQuery]);
            await expect.poll(() => graph.getHistoryPanelValue()).toBe(currentQuery);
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

    test(`@admin deleting older history preserves the displayed newer entry`, async () => {
        const graphName = getRandomString("queryhistory-delete-older");
        const tag = getRandomString("deleteolder");
        const [olderQuery, displayedQuery, currentQuery] = [
            `RETURN '${tag}-older' LIMIT 1`,
            `RETURN '${tag}-displayed' LIMIT 1`,
            `RETURN '${tag}-current' LIMIT 1`,
        ];
        const created: string[] = [];

        await withGraphCleanup(apicalls, created, async () => {
            await apicalls.addGraph(graphName);
            created.push(graphName);
            const graph = await browser.createNewPage(QueryHistory, urls.graphUrl);
            const page = await browser.getPage();
            await browser.setPageToFullScreen();
            await graph.selectGraphByName(graphName);
            const storageKey = await graph.getQueryHistoryStorageKey();
            const storedQueries = () => getStoredHistoryQueries(graph, storageKey, graphName);
            const expected = await runOrderedHistoryQueries(
                graph, page, graphName, storageKey, [olderQuery, displayedQuery, currentQuery],
            );

            await graph.clickQueryHistoryButton();
            await graph.selectHistoryQueries([displayedQuery, olderQuery, displayedQuery]);
            await expect(graph.historySelectedCount).toHaveText("1");
            await expect.poll(() => graph.getHistoryPanelValue()).toBe(displayedQuery);
            await graph.clickHistoryDelete();

            await expect(graph.selectQueryHistory(olderQuery)).toHaveCount(0);
            await expect(graph.selectQueryHistory(displayedQuery)).toBeVisible();
            await expect(graph.selectQueryHistory(currentQuery)).toBeVisible();
            await expect(graph.historySelectedCount).toHaveText("");
            await expect.poll(storedQueries).toEqual(expected.slice(1));
            await expect.poll(() => graph.getHistoryPanelValue()).toBe(displayedQuery);
        });
    });

    test(`@admin deleting all history removes saved entries and retains the current query`, async () => {
        const graphName = getRandomString("queryhistory-delete-all");
        const tag = getRandomString("deleteall");
        const [olderQuery, currentQuery] = [`RETURN '${tag}-older' LIMIT 1`, `RETURN '${tag}-current' LIMIT 1`];
        const created: string[] = [];

        await withGraphCleanup(apicalls, created, async () => {
            await apicalls.addGraph(graphName);
            created.push(graphName);
            const graph = await browser.createNewPage(QueryHistory, urls.graphUrl);
            const page = await browser.getPage();
            const storageKey = await graph.getQueryHistoryStorageKey();
            await page.addInitScript((key) => localStorage.setItem(key, "[]"), storageKey);
            await browser.navigateTo(urls.graphUrl);
            await browser.setPageToFullScreen();
            await graph.selectGraphByName(graphName);
            await runOrderedHistoryQueries(graph, page, graphName, storageKey, [olderQuery, currentQuery]);

            await graph.clickQueryHistoryButton();
            await expect(graph.selectQueryHistory(olderQuery)).toBeVisible();
            await expect(graph.selectQueryHistory(currentQuery)).toBeVisible();
            await graph.clickHistorySelectAll();
            await expect(graph.historySelectedCount).toHaveText("2");
            await graph.clickHistoryDelete();

            await expect(graph.selectQueryHistory(olderQuery)).toHaveCount(0);
            await expect(graph.selectQueryHistory(currentQuery)).toHaveCount(0);
            await expect(graph.historyDeleteButton).toBeDisabled();
            await expect.poll(() => graph.getStoredQueryHistory(storageKey)).toBeNull();
            await expect.poll(() => graph.getHistoryPanelValue()).toBe(currentQuery);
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
            await expect(graph.historyTabPanel).toContainText(/\b(?:Results|Project)\b/);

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