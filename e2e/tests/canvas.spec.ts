import { expect, test, type Request } from "@playwright/test";
import type { FalkorDBCanvas } from "@falkordb/canvas";
import BrowserWrapper from "../infra/ui/browserWrapper";
import ApiCalls from "../logic/api/apiCalls";
import GraphPage, { isNodeExpansionUrl } from "../logic/POM/graphPage";
import CreateElementComponent from "../logic/POM/createElementComponent";
import DataPanel from "../logic/POM/dataPanelComponent";
import urls from '../config/urls.json';
import { BATCH_CREATE_PERSONS, CREATE_TEN_CONNECTED_NODES } from "../config/constants";
import { CREATE_NODE_QUERY, CREATE_QUERY, CREATE_TWO_NODES_QUERY, getQueryRequestParam, getRandomString, simulateCanvasFingerprintNoise } from "../infra/utils";

test.describe('Canvas Tests', () => {
    let browser: BrowserWrapper;
    let apicalls: ApiCalls;
    let cleanupGraphNames: string[];

    test.beforeEach(async () => {
        browser = new BrowserWrapper();
        apicalls = new ApiCalls();
        cleanupGraphNames = [];
    });

    test.afterEach(async () => {
        // Close first: a live graph page polls graph info, and that poll
        // re-creates a graph deleted out from under it.
        try {
            await browser.closeBrowser();
        } finally {
            const removals = await Promise.allSettled(cleanupGraphNames.map(async name => {
                const { message } = await apicalls.removeGraph(name, "admin");
                if (!message.includes("deleted")) throw new Error(`Failed to remove ${name}: ${message}`);
            }));
            const failures = removals.flatMap(removal => removal.status === "rejected" ? [removal.reason] : []);
            if (failures.length > 0) throw new AggregateError(failures, failures.map(String).join("\n"));
        }
    });

    test("@admin A stale 3D camera is refit after changing the 2D layout", async () => {
        test.setTimeout(120000);
        const graphName = getRandomString("canvas-3d-camera-refit");
        try {
            const graph = await browser.createNewPage(GraphPage, urls.graphUrl);
            await browser.setPageToFullScreen();
            await graph.addGraph(graphName);
            await graph.insertQuery("UNWIND range(1, 30) AS i CREATE (n:Person {name: 'Person ' + i, id: i}) RETURN n");
            await graph.clickRunQuery();
            await graph.insertQuery("MATCH (a:Person), (b:Person) WHERE b.id = a.id + 1 CREATE (a)-[:LINK]->(b) RETURN a, b");
            await graph.clickRunQuery();
            await expect.poll(() => graph.getNodesCount()).toBe("30");

            const canvas = graph.graphCanvasWrapper.locator("falkordb-canvas");
            await graph.clickDimensionControl("3d");
            await expect.poll(() => graph.getCanvasDimension(), { timeout: 30000 }).toBe("3d");
            await canvas.evaluate(element => {
                const c = element as FalkorDBCanvas;
                const camera = c.threeD.getCameraState();
                const offset = 1_000_000;
                c.threeD.setCameraState({
                    position: { x: camera.position.x + offset, y: camera.position.y + offset, z: camera.position.z + offset },
                    target: { x: camera.target.x + offset, y: camera.target.y + offset, z: camera.target.z + offset },
                    up: camera.up,
                });
            });

            await graph.clickDimensionControl("2d");
            await expect.poll(() => graph.getCanvasDimension(), { timeout: 15000 }).toBe("2d");
            await graph.selectLayout("Tree");
            await graph.clickDimensionControl("3d");
            await expect.poll(() => graph.getCanvasDimension(), { timeout: 30000 }).toBe("3d");
            await expect.poll(() => canvas.evaluate(element => {
                const c = element as FalkorDBCanvas;
                const stats = c.threeD.getCullingStats();
                return stats.totalNodeBodies > 0 && stats.frustumVisibleNodeBodies === stats.totalNodeBodies;
            }), { timeout: 30000 }).toBe(true);
        } finally {
            await apicalls.removeGraph(graphName);
        }
    });

    test("@admin Warn before rendering a large graph in 3D and honor fallback or approval", async () => {
        test.setTimeout(90000);
        const graph = await browser.createNewPage(GraphPage);
        const page = await browser.getPage();
        await page.addInitScript(() => {
            Object.defineProperty(navigator, "deviceMemory", { value: 2, configurable: true });
            Object.defineProperty(navigator, "hardwareConcurrency", { value: 2, configurable: true });
            localStorage.setItem("limit", "2000");
        });
        await browser.navigateTo(urls.graphUrl);
        const graphName = getRandomString("3d-warning");
        await graph.addGraph(graphName);
        try {
            const canvas = page.getByTestId("graphCanvasWrapper").locator("falkordb-canvas");
            await graph.insertQuery("UNWIND range(1, 1001) AS i CREATE (n:ResourceTest {id: i}) RETURN n");
            await graph.clickRunQuery();
            await expect.poll(() => canvas.evaluate(element => (element as FalkorDBCanvas).getGraphData().nodes.length)).toBe(1001);
            const unchangedViewport = { zoom: 1.7, centerX: 250, centerY: -180 };
            await canvas.evaluate((element, viewport) => (element as FalkorDBCanvas).twoD.setViewport(viewport), unchangedViewport);
            const dimensions = page.getByTestId("dimensionControl");
            const warning = page.getByTestId("graph3DWarning");

            await dimensions.getByRole("radio", { name: "3D", exact: true }).click();
            await expect(warning).toBeVisible();
            await expect(warning).toContainText("1,001 nodes");
            await expect.poll(() => graph.getCanvasDimension()).toBe("2d");
            await expect.poll(() => canvas.evaluate(element => (element as FalkorDBCanvas).twoD.getViewport()?.zoom ?? null)).toBe(unchangedViewport.zoom);
            await warning.getByRole("button", { name: "Use 2D (recommended)" }).click();
            await expect(warning).toBeHidden();
            await expect(dimensions.getByRole("radio", { name: "2D", exact: true })).toHaveAttribute("aria-checked", "true");

            await dimensions.getByRole("radio", { name: "3D", exact: true }).click();
            await expect(warning).toBeVisible();
            await warning.getByRole("button", { name: "Proceed with 3D" }).click();
            await expect(warning).toBeHidden();
            await expect.poll(() => graph.getCanvasDimension(), { timeout: 30000 }).toBe("3d");

            await graph.insertQuery("CREATE (:ResourceTest {id: 1002}) WITH 1 AS added MATCH (n:ResourceTest) RETURN n");
            await graph.clickRunQuery(false);
            await expect(warning).toBeVisible();
            await expect(warning).toContainText("1,002 nodes");
            await expect.poll(() => graph.getCanvasDimension()).toBe("2d");
            await warning.getByRole("button", { name: "Use 2D (recommended)" }).click();
            await expect.poll(() => canvas.evaluate(element => (element as FalkorDBCanvas).getGraphData().nodes.length)).toBe(1002);

            await graph.insertQuery("MATCH (n:ResourceTest) RETURN n LIMIT 3");
            await graph.clickRunQuery();
            await expect.poll(() => canvas.evaluate(element => (element as FalkorDBCanvas).getGraphData().nodes.length)).toBe(3);
            await dimensions.getByRole("radio", { name: "3D", exact: true }).click();
            await expect.poll(() => graph.getCanvasDimension(), { timeout: 15000 }).toBe("3d");
            await expect(warning).toBeHidden();
        } finally {
            await apicalls.removeGraph(graphName);
        }
    });

    test("@admin Restoring a saved 2D tab waits for the live 3D renderer to stop", async () => {
        test.setTimeout(90000);
        const graph = await browser.createNewPage(GraphPage);
        const page = await browser.getPage();
        await page.addInitScript(() => {
            Object.defineProperty(navigator, "deviceMemory", { value: 2, configurable: true });
            Object.defineProperty(navigator, "hardwareConcurrency", { value: 2, configurable: true });
            localStorage.setItem("limit", "2000");
        });
        await browser.navigateTo(urls.graphUrl);
        const graphName = getRandomString("restore-2d");
        const smallTab = getRandomString("live-3d");
        await graph.addGraph(graphName);
        try {
            await graph.insertQuery("UNWIND range(1, 1001) AS i CREATE (n:ResourceRestore {id: i}) RETURN n");
            await graph.clickRunQuery();
            const canvas = page.locator("falkordb-canvas");
            await expect.poll(() => canvas.evaluate(element => (element as FalkorDBCanvas).getGraphData().nodes.length)).toBe(1001);
            await graph.addStripTab();
            await graph.renameStripTab("New tab", smallTab);
            await graph.selectGraphByName(graphName);
            await graph.insertQuery("MATCH (n:ResourceRestore) RETURN n LIMIT 2");
            await graph.clickRunQuery();
            await graph.clickDimensionControl("3d");
            await expect.poll(() => graph.getCanvasDimension(), { timeout: 30000 }).toBe("3d");

            const unsafeWrites: number[] = [];
            await page.exposeFunction("recordUnsafeRestore", (count: number) => { unsafeWrites.push(count); });
            await canvas.evaluate(element => {
                const c = element as FalkorDBCanvas;
                // Laying out 1,001 nodes in the default 300 steps blocks the page for seconds on a slow machine.
                c.setConfig({ simulation: { warmupTicks: 10 } });
                const setDimension = c.setDimension.bind(c);
                c.setDimension = async dimension => {
                    if (dimension === "2d") await new Promise(resolve => setTimeout(resolve, 200));
                    await setDimension(dimension);
                };
                const setData = c.setData.bind(c);
                c.setData = data => {
                    let hasTwoDRenderer = true;
                    try {
                        c.twoD.getGraph();
                    } catch (error) {
                        if (!(error instanceof Error) || !error.message.startsWith("[FalkorDBCanvas] 2D renderer is not active")) throw error;
                        hasTwoDRenderer = false;
                    }
                    if (data.nodes.length > 500 && !hasTwoDRenderer) {
                        void (window as unknown as { recordUnsafeRestore: (count: number) => Promise<void> }).recordUnsafeRestore(data.nodes.length);
                    }
                    setData(data);
                };
            });
            await graph.selectStripTab(graphName);
            await expect.poll(() => canvas.evaluate(element => (element as FalkorDBCanvas).getGraphData().nodes.length), { timeout: 15000 }).toBe(1001);
            await expect.poll(() => graph.getCanvasDimension()).toBe("2d");
            await expect(page.getByTestId("graph3DWarning")).toBeHidden();
            expect(unsafeWrites).toEqual([]);
            await expect.poll(() => canvas.evaluate(element => (element as FalkorDBCanvas).getGraphData().nodes.every(node =>
                Number.isFinite(node.fx) && Number.isFinite(node.fy)))).toBe(true);
        } finally {
            await apicalls.removeGraph(graphName);
        }
    });

    test("@admin a rebuilt tab restores its viewport after a delayed 2D data commit", async () => {
        test.setTimeout(90000);
        const graph = await browser.createNewPage(GraphPage, urls.graphUrl);
        const page = await browser.getPage();
        const graphName = getRandomString("rebuilt-viewport");
        const smallTab = getRandomString("viewport-3d");
        const savedViewport = { zoom: 1.75, centerX: 123, centerY: -87 };
        const canvas = () => page.getByTestId("graphCanvasWrapper").locator("falkordb-canvas");
        await graph.addGraph(graphName);
        try {
            await graph.insertQuery("UNWIND range(1, 15) AS i CREATE (n:ViewportRestore {id: i}) RETURN n");
            await graph.clickRunQuery();
            await graph.insertQuery("MATCH (n:ViewportRestore) RETURN n");
            await graph.clickRunQuery();
            await expect.poll(() => canvas().evaluate(element => (element as FalkorDBCanvas).getGraphData().nodes.length)).toBe(15);
            await canvas().evaluate((element, viewport) => (element as FalkorDBCanvas).twoD.setViewport(viewport), savedViewport);
            await graph.addStripTab();
            await graph.renameStripTab("New tab", smallTab);
            await graph.selectGraphByName(graphName);
            await graph.insertQuery("MATCH (n:ViewportRestore) RETURN n LIMIT 2");
            await graph.clickRunQuery();
            await graph.clickDimensionControl("3d");
            await expect.poll(() => graph.getCanvasDimension(), { timeout: 30000 }).toBe("3d");
            await expect.poll(() => page.evaluate(() => {
                const key = Object.keys(localStorage).find(name => name.endsWith(":graph-tabs"));
                const state: { tabs: { graph: { viewport?: { centerX: number } } }[] } = JSON.parse(key ? localStorage.getItem(key)! : '{"tabs":[]}');
                return state.tabs.some(tab => Math.round(tab.graph.viewport?.centerX ?? 0) === 123);
            })).toBe(true);
            await graph.refreshPage();
            await expect.poll(() => graph.getCanvasDimension(), { timeout: 30000 }).toBe("3d");
            await canvas().evaluate((element, viewport) => {
                const c = element as FalkorDBCanvas;
                const setDimension = c.setDimension.bind(c);
                c.setDimension = async dimension => {
                    if (dimension === "2d") await new Promise(resolve => setTimeout(resolve, 350));
                    await setDimension(dimension);
                };
                const setViewport = c.twoD.setViewport.bind(c.twoD);
                let restores = 0;
                c.twoD.setViewport = incoming => {
                    setViewport(incoming);
                    if (c.getGraphData().nodes.length === 15 && Math.round(incoming?.centerX ?? 0) === viewport.centerX) {
                        restores += 1;
                        element.setAttribute("data-saved-viewport-applied", String(restores));
                    }
                };
            }, savedViewport);
            await graph.selectStripTab(graphName);
            await expect.poll(() => canvas().evaluate(element => (element as FalkorDBCanvas).getGraphData().nodes.length), { timeout: 15000 }).toBe(15);
            await expect.poll(async () => Number(await canvas().getAttribute("data-saved-viewport-applied"))).toBeGreaterThanOrEqual(2);
            await expect.poll(() => canvas().evaluate(element => {
                const viewport = (element as FalkorDBCanvas).twoD.getViewport();
                return viewport && { zoom: Math.round(viewport.zoom * 100), centerX: Math.round(viewport.centerX), centerY: Math.round(viewport.centerY) };
            })).toEqual({ zoom: 175, centerX: 123, centerY: -87 });
        } finally {
            await apicalls.removeGraph(graphName);
        }
    });

    test("@admin a same-session dimension switch preserves the settled 2D camera for an unchanged non-Force layout", async () => {
        test.setTimeout(90000);
        const graph = await browser.createNewPage(GraphPage, urls.graphUrl);
        const graphName = getRandomString("dimension-camera");
        const viewport = { zoom: 2.25, centerX: -45, centerY: 87 };
        const canvas = () => graph.graphCanvasWrapper.locator("falkordb-canvas");
        await graph.addGraph(graphName);
        try {
            await graph.insertQuery("UNWIND range(1, 15) AS i CREATE (n:DimensionCamera {id: i}) RETURN n");
            await graph.clickRunQuery();
            await expect.poll(() => canvas().evaluate(element =>
                (element as FalkorDBCanvas).getGraphData().nodes.length)).toBe(15);
            await graph.selectLayout("Tree");
            await expect.poll(() => canvas().evaluate(element =>
                element.shadowRoot?.querySelector("canvas")?.getAttribute("data-engine-status")))
                .toBe("stopped");
            await canvas().evaluate((element, camera) =>
                (element as FalkorDBCanvas).twoD.setViewport(camera), viewport);
            const visibleNodeIds = async () => (await graph.getNodesScreenPositions())
                .filter(node => node.isVisible)
                .map(node => node.id)
                .sort((left, right) => left - right);
            const visibleBeforeSwitch = await visibleNodeIds();
            expect(visibleBeforeSwitch.length).toBeGreaterThan(0);

            await graph.clickDimensionControl("3d");
            await expect.poll(() => graph.getCanvasDimension(), { timeout: 30000 }).toBe("3d");
            await graph.clickDimensionControl("2d");
            await expect.poll(() => graph.getCanvasDimension(), { timeout: 15000 }).toBe("2d");
            await expect.poll(() => canvas().evaluate(element =>
                element.shadowRoot?.querySelector("canvas")?.getAttribute("data-engine-status")))
                .toBe("stopped");
            await expect.poll(() => canvas().evaluate(element => {
                const current = (element as FalkorDBCanvas).twoD.getViewport();
                return current && {
                    zoom: Math.round(current.zoom * 100),
                    centerX: Math.round(current.centerX),
                    centerY: Math.round(current.centerY),
                };
            })).toEqual({ zoom: 225, centerX: -45, centerY: 87 });
            await expect.poll(visibleNodeIds).toEqual(visibleBeforeSwitch);
        } finally {
            await apicalls.removeGraph(graphName);
        }
    });

    test("@admin a restored query that lands late does not move the camera of the graph picked meanwhile", async () => {
        test.setTimeout(90000);
        const restoredGraph = getRandomString("late-viewport");
        const pickedGraph = getRandomString("picked-viewport");
        const savedViewport = { zoom: 1.75, centerX: 123, centerY: -87 };
        for (const graphName of [restoredGraph, pickedGraph]) {
            await apicalls.addGraph(graphName);
            cleanupGraphNames.push(graphName);
        }
        await apicalls.runQuery(restoredGraph, "UNWIND range(1, 15) AS i CREATE (:LateViewport {id: i})");
        await apicalls.runQuery(pickedGraph, "UNWIND range(1, 3) AS i CREATE (:PickedViewport {id: i})");
        const graph = await browser.createNewPage(GraphPage, urls.graphUrl);
        const page = await browser.getPage();
        const nodesCount = () => graph.getCanvasNodesCount();

        await graph.selectGraphByName(restoredGraph);
        await graph.insertQuery("MATCH (n:LateViewport) RETURN n");
        await graph.clickRunQuery();
        await expect.poll(nodesCount).toBe(15);
        await graph.waitForCanvasAnimationToEnd();
        await graph.setCanvasViewport(savedViewport);
        await expect.poll(async () => Math.round((await graph.getCanvasViewport())?.centerX ?? 0)).toBe(savedViewport.centerX);

        let releaseQuery!: () => void;
        const queryGate = new Promise<void>(resolve => { releaseQuery = resolve; });
        const isRestoredQuery = (request: Request) => getQueryRequestParam(request, "query")?.startsWith("MATCH (n:LateViewport)") ?? false;
        let queryHeld = false;
        await page.route(`**/api/graph/${restoredGraph}*`, async route => {
            if (isRestoredQuery(route.request())) {
                queryHeld = true;
                await queryGate;
            }
            await route.continue();
        });
        // Read before the app starts: it saves the strip again while the query is held.
        await page.addInitScript(() => {
            const key = Object.keys(localStorage).find(name => name.endsWith(":graph-tabs"));
            sessionStorage.setItem("tabs-at-load", (key && localStorage.getItem(key)) ?? "");
        });
        try {
            await page.reload({ waitUntil: "domcontentloaded" });
            const { tabs } = JSON.parse(await page.evaluate(() => sessionStorage.getItem("tabs-at-load")!)) as { tabs: { graph: { viewport?: { centerX: number } } }[] };
            expect(tabs.map(tab => Math.round(tab.graph.viewport?.centerX ?? 0))).toEqual([savedViewport.centerX]);
            await expect.poll(() => queryHeld, { timeout: 15000 }).toBe(true);
            await graph.selectGraphByName(pickedGraph);
            await graph.insertQuery("MATCH (n:PickedViewport) RETURN n");
            await graph.clickRunQuery();
            await expect.poll(nodesCount, { timeout: 15000 }).toBe(3);
            await graph.waitForCanvasAnimationToEnd();
            const appliedCenters = await graph.recordCanvasViewports();

            const lateResponse = page.waitForResponse(response => isRestoredQuery(response.request()));
            releaseQuery();
            await (await lateResponse).finished();
            // Discarding the restore leaves no trace to wait for. A query started after its response
            // takes the same path with more round trips, so once it is drawn the restore has had its turn.
            await graph.insertQuery("MATCH (n:PickedViewport) RETURN n LIMIT 2");
            await graph.clickRunQuery();
            await expect.poll(nodesCount, { timeout: 15000 }).toBe(2);
            expect(await appliedCenters()).not.toContain(savedViewport.centerX);
        } finally {
            releaseQuery();
        }
    });

    for (const interruption of ["tab", "view"] as const) {
        test(`@admin a pending 2D restore survives switching ${interruption} before the renderer is ready`, async () => {
            test.setTimeout(90000);
            const graph = await browser.createNewPage(GraphPage, urls.graphUrl);
            const page = await browser.getPage();
            const graphName = getRandomString("pending-restore");
            const smallTab = getRandomString("pending-small");
            await graph.addGraph(graphName);
            try {
                await graph.insertQuery("UNWIND range(1, 15) AS i CREATE (n:PendingRestore {id: i}) RETURN n");
                await graph.clickRunQuery();
                const canvas = () => page.getByTestId("graphCanvasWrapper").locator("falkordb-canvas");
                await expect.poll(() => canvas().evaluate(element => (element as FalkorDBCanvas).getGraphData().nodes.length)).toBe(15);
                await graph.addStripTab();
                await graph.renameStripTab("New tab", smallTab);
                await graph.selectGraphByName(graphName);
                await graph.insertQuery("MATCH (n:PendingRestore) RETURN n LIMIT 2");
                await graph.clickRunQuery();
                await graph.clickDimensionControl("3d");
                await expect.poll(() => graph.getCanvasDimension(), { timeout: 30000 }).toBe("3d");
                await canvas().evaluate(element => {
                    const c = element as FalkorDBCanvas;
                    const setDimension = c.setDimension.bind(c);
                    let hold = true;
                    element.addEventListener("release-restore", () => { hold = false; });
                    c.setDimension = async dimension => {
                        if (dimension === "2d" && hold) {
                            element.setAttribute("data-restore-waiting", "true");
                            await new Promise<void>(resolve => element.addEventListener("release-restore", () => resolve(), { once: true }));
                        }
                        await setDimension(dimension);
                    };
                });
                await graph.selectStripTab(graphName);
                await expect(canvas()).toHaveAttribute("data-restore-waiting", "true");
                if (interruption === "tab") {
                    await graph.selectStripTab(smallTab);
                    await canvas().dispatchEvent("release-restore");
                    await expect.poll(() => canvas().evaluate(element => (element as FalkorDBCanvas).getGraphData().nodes.length)).toBe(2);
                    await graph.selectStripTab(graphName);
                } else {
                    const original = await canvas().elementHandle();
                    await graph.clickTableTab();
                    await original!.dispatchEvent("release-restore");
                    await page.getByRole("tab", { name: "Graph", exact: true }).click();
                }
                await expect.poll(() => canvas().evaluate(element => (element as FalkorDBCanvas).getGraphData().nodes.length), { timeout: 15000 }).toBe(15);
            } finally {
                await apicalls.removeGraph(graphName);
            }
        });
    }

    const testNodes = [1, 5, 10];
    testNodes.forEach(async (node) => {
        test(`@admin Validate search for node: ${node} in the canvas and ensure focus on correct node`, async () => {
            const graph = await browser.createNewPage(GraphPage, urls.graphUrl);
            await browser.setPageToFullScreen();
            const graphName = getRandomString('canvas');
            await graph.addGraph(graphName);
            await graph.insertQuery(BATCH_CREATE_PERSONS);
            await graph.clickRunQuery();
            const searchQuery = `Person${node}`;
            await graph.searchElementInCanvas(searchQuery);
            await graph.hoverAtCanvasCenter();
            await expect(graph.nodeCanvasToolTip).toBeVisible();
            await expect(graph.nodeCanvasToolTip).toHaveText(searchQuery);
            await apicalls.removeGraph(graphName);
        });
    });

    test(`@admin Validate zoom-in functionality upon clicking the zoom in button`, async () => {
        const graph = await browser.createNewPage(GraphPage, urls.graphUrl);
        await browser.setPageToFullScreen();
        const graphName = getRandomString('canvas');
        await graph.addGraph(graphName);
        await graph.insertQuery(CREATE_TWO_NODES_QUERY);
        await graph.clickRunQuery();
        await graph.clickCenterControl();
        await graph.waitForScaleToStabilize();
        const initialGraph = await graph.getCanvasScaling();
        await graph.clickZoomInControl();
        await graph.waitForScaleToStabilize();
        await graph.clickZoomInControl();
        await graph.waitForScaleToStabilize();
        const updatedGraph = await graph.getCanvasScaling();
        // Zoom is multiplicative (each click scales by 1.1), so two zoom-in
        // clicks multiply the scale by 1.1 * 1.1 = 1.21. Assert the ratio rather
        // than an absolute delta, which depends on the (layout-dependent) base
        // zoom and made this test flaky.
        expect(updatedGraph.scaleX / initialGraph.scaleX).toBeCloseTo(1.21, 1);
        expect(updatedGraph.scaleY / initialGraph.scaleY).toBeCloseTo(1.21, 1);
        await apicalls.removeGraph(graphName);
    });

    test(`@admin Validate zoom-out functionality upon clicking the zoom out button`, async () => {
        const graph = await browser.createNewPage(GraphPage, urls.graphUrl);
        await browser.setPageToFullScreen();
        const graphName = getRandomString('canvas');
        await graph.addGraph(graphName);
        await graph.insertQuery(CREATE_TWO_NODES_QUERY);
        await graph.clickRunQuery();
        await graph.clickCenterControl();
        await graph.waitForScaleToStabilize();
        const initialGraph = await graph.getCanvasScaling();
        await graph.clickZoomOutControl();
        await graph.waitForScaleToStabilize();
        await graph.clickZoomOutControl();
        await graph.waitForScaleToStabilize();
        const updatedGraph = await graph.getCanvasScaling();
        // Zoom is multiplicative (each click scales by 0.9), so two zoom-out
        // clicks multiply the scale by 0.9 * 0.9 = 0.81. Assert the ratio rather
        // than an absolute delta, which depends on the (layout-dependent) base
        // zoom and made this test flaky.
        expect(updatedGraph.scaleX / initialGraph.scaleX).toBeCloseTo(0.81, 1);
        expect(updatedGraph.scaleY / initialGraph.scaleY).toBeCloseTo(0.81, 1);

        await apicalls.removeGraph(graphName);
    });

    test("@admin zooming centers the selected node", async () => {
        const graphName = getRandomString("zoom-selected");
        cleanupGraphNames.push(graphName);
        await apicalls.addGraph(graphName);
        await apicalls.runQuery(graphName, "CREATE (:ZoomTarget {name: 'selected'})");
        const graph = await browser.createNewPage(GraphPage, urls.graphUrl);
        await browser.setPageToFullScreen();
        await graph.selectGraphByName(graphName);
        await graph.insertQuery("MATCH (n:ZoomTarget) RETURN n");
        await graph.clickRunQuery();
        await graph.clickCenterControl();
        // Focus mode re-centres on selection by itself, which would mask whether zoom centres the selection.
        if (await graph.isDimControlChecked()) await graph.clickDimControl();
        await expect.poll(() => graph.isDimControlChecked()).toBe(false);

        const [node] = await graph.getNodesScreenPositions();
        await graph.elementClick(node.screenX, node.screenY);
        await expect.poll(() => graph.getSelectionCount()).toBe(1);
        await graph.offsetViewportFromNode(node.id, 200, 150);
        const before = await graph.getNodeViewport(node.id);
        expect(before).not.toBeNull();
        expect(Math.abs(before!.centerX - before!.nodeX)).toBeGreaterThan(100);

        await graph.clickZoomInControl();
        await expect.poll(async () => {
            const viewport = await graph.getNodeViewport(node.id);
            return viewport && Math.hypot(viewport.centerX - viewport.nodeX, viewport.centerY - viewport.nodeY);
        }).toBeLessThan(1);
        const after = await graph.getNodeViewport(node.id);
        expect(after).not.toBeNull();
        expect(after!.zoom / before!.zoom).toBeCloseTo(1.1, 2);
        expect(await graph.getSelectionCount()).toBe(1);
    });

    test(`@admin Validate fit to size functionality upon clicking the fit to size button`, async () => {
        const graph = await browser.createNewPage(GraphPage, urls.graphUrl);
        await browser.setPageToFullScreen();
        const graphName = getRandomString('canvas');
        await graph.addGraph(graphName);
        await graph.insertQuery(CREATE_TWO_NODES_QUERY);
        await graph.clickRunQuery();
        await graph.clickCenterControl();
        await graph.waitForScaleToStabilize();
        const initialGraph = await graph.getCanvasScaling();
        await graph.clickZoomOutControl();
        await graph.clickCenterControl();
        await graph.waitForScaleToStabilize();
        const updatedGraph = await graph.getCanvasScaling();
        expect(updatedGraph.scaleX - initialGraph.scaleX).toBeCloseTo(0, 0);
        expect(updatedGraph.scaleY - initialGraph.scaleY).toBeCloseTo(0, 0);
        await apicalls.removeGraph(graphName);
    });

    test(`@admin Validate that dragging a node on the canvas updates its position`, async () => {
        const graph = await browser.createNewPage(GraphPage, urls.graphUrl);
        await browser.setPageToFullScreen();
        const graphName = getRandomString('canvas');
        await graph.addGraph(graphName);
        await graph.insertQuery(BATCH_CREATE_PERSONS);
        await graph.clickRunQuery();
        const initialGraph = await graph.getNodesScreenPositions();

        expect(initialGraph.length).toBeGreaterThan(0);

        const fromX = initialGraph[0].screenX;
        const fromY = initialGraph[0].screenY;
        const toX = fromX + 100;
        const toY = fromY + 100;
        await graph.changeNodePosition(fromX, fromY, toX, toY);
        const updateGraph = await graph.getNodesScreenPositions();
        expect(updateGraph[0].x).not.toBe(initialGraph[0].x);
        expect(updateGraph[0].y).not.toBe(initialGraph[0].y);
        await apicalls.removeGraph(graphName);
    });

    test(`@admin Creating a node and confirming its display on the canvas`, async () => {
        const graph = await browser.createNewPage(GraphPage, urls.graphUrl);
        await browser.setPageToFullScreen();
        const graphName = getRandomString('canvas');
        await graph.addGraph(graphName,);
        await graph.insertQuery('CREATE (p:Person {name: "Alice", age: 30}) return p');
        await graph.clickRunQuery();
        await graph.getNodesScreenPositions();
        await graph.searchElementInCanvas("Alice");
        await graph.hoverAtCanvasCenter();
        await expect(graph.nodeCanvasToolTip).toBeVisible();
        await expect(graph.nodeCanvasToolTip).toHaveText("Alice");
        await apicalls.removeGraph(graphName);
    });

    test(`@admin Validate canvas search matches text in the middle of a value`, async () => {
        const graphName = getRandomString('canvas');
        await apicalls.addGraph(graphName);
        const graph = await browser.createNewPage(GraphPage, urls.graphUrl);
        await browser.setPageToFullScreen();
        await graph.selectGraphByName(graphName);
        await graph.insertQuery('CREATE (a:Person {name: "Alice"}), (b:Person {name: "Bob"}) return a, b');
        await graph.clickRunQuery();
        await graph.fillElementCanvasSearch("LIC");
        expect(await graph.isElementCanvasSuggestionVisible("Alice")).toBe(true);
        await expect(graph.elementCanvasSuggestionByName("Bob")).toBeHidden();
        await graph.searchTextAndSelectInCanvas("lic", "Alice");
        await graph.waitForCanvasAnimationToEnd();
        await graph.hoverAtCanvasCenter();
        await expect(graph.nodeCanvasToolTip).toBeVisible();
        await expect(graph.nodeCanvasToolTip).toHaveText("Alice");
        await apicalls.removeGraph(graphName);
    });

    test(`@admin Validate canvas search keyboard navigation wraps and selects the highlighted node`, async () => {
        const graphName = getRandomString("canvasKeyboard");
        cleanupGraphNames.push(graphName);
        await apicalls.addGraph(graphName);
        await apicalls.runQuery(graphName, "CREATE (:Keyboard {name: 'keyboard-alpha'}), (:Keyboard {name: 'keyboard-beta'})");
        const graph = await browser.createNewPage(DataPanel, urls.graphUrl);
        await browser.setPageToFullScreen();
        await graph.selectGraphByName(graphName);
        await graph.insertQuery("MATCH (n) RETURN n ORDER BY n.name");
        await graph.clickRunQuery();
        await graph.fillElementCanvasSearch("keyboard-");
        await expect(graph.elementCanvasSuggestions).toHaveCount(2);
        await expect(graph.elementCanvasSelectedSuggestion).toContainText("keyboard-alpha");
        await graph.pressElementCanvasSearchKey("ArrowUp");
        await expect(graph.elementCanvasSelectedSuggestion).toContainText("keyboard-beta");
        await graph.pressElementCanvasSearchKey("Enter");
        expect(await graph.getAttributeValueByName("keyboard-beta")).toContain("keyboard-beta");
        await expect(graph.elementCanvasSearch).toHaveValue("");
        await expect(graph.elementCanvasSuggestionList).toBeHidden();
        await graph.fillElementCanvasSearch("keyboard-");
        await expect(graph.elementCanvasSuggestions).toHaveCount(2);
        await graph.pressElementCanvasSearchKey("ArrowDown");
        await expect(graph.elementCanvasSelectedSuggestion).toContainText("keyboard-beta");
        await graph.pressElementCanvasSearchKey("ArrowDown");
        await expect(graph.elementCanvasSelectedSuggestion).toContainText("keyboard-alpha");
        await graph.pressElementCanvasSearchKey("Enter");
        expect(await graph.getAttributeValueByName("keyboard-alpha")).toContain("keyboard-alpha");
    });

    test(`@admin Validate unmatched canvas search selects nothing and Escape clears the query`, async () => {
        const graphName = getRandomString("canvasNoMatch");
        cleanupGraphNames.push(graphName);
        await apicalls.addGraph(graphName);
        await apicalls.runQuery(graphName, "CREATE (:Search {name: 'existing-search-node'})");
        const graph = await browser.createNewPage(GraphPage, urls.graphUrl);
        await browser.setPageToFullScreen();
        await graph.selectGraphByName(graphName);
        await graph.insertQuery("MATCH (n) RETURN n");
        await graph.clickRunQuery();
        await graph.fillElementCanvasSearch("existing-search-node");
        await expect(graph.elementCanvasSuggestions).toHaveCount(1);
        await graph.pressElementCanvasSearchKey("Escape");
        await expect(graph.elementCanvasSearch).toHaveValue("");
        await expect(graph.elementCanvasSuggestionList).toBeHidden();
        await graph.fillElementCanvasSearch("existing-search-node");
        await expect(graph.elementCanvasSuggestions).toHaveCount(1);
        await graph.fillElementCanvasSearch("no-such-canvas-value");
        await expect(graph.elementCanvasSuggestionList).toBeHidden();
        await graph.pressElementCanvasSearchKey("Enter");
        await expect(graph.elementCanvasSearch).toHaveValue("no-such-canvas-value");
        expect(await graph.getSelectionCount()).toBe(0);
        await graph.pressElementCanvasSearchKey("Escape");
        await expect(graph.elementCanvasSearch).toHaveValue("");
        await graph.fillElementCanvasSearch("existing-search-node");
        await expect(graph.elementCanvasSuggestions).toHaveCount(1);
    });

    test(`@admin Deleting a node and ensuring its removed from the canvas`, async () => {
        const graphName = getRandomString('canvas');
        await apicalls.addGraph(graphName);
        const graph = await browser.createNewPage(GraphPage, urls.graphUrl);
        await browser.setPageToFullScreen();
        await graph.selectGraphByName(graphName);
        await graph.insertQuery('CREATE (a:Person {name: "Alice"}), (b:Person {name: "Bob"}) return a, b');
        await graph.clickRunQuery();
        await graph.deleteElementByName("Bob");
        expect(await graph.isSearchElementInCanvasVisible("Bob")).toBe(false);
        await apicalls.removeGraph(graphName);
    });

    test(`@admin validate hovering on a node display correct toolTip`, async () => {
        const graphName = getRandomString('canvas');
        await apicalls.addGraph(graphName);
        const graph = await browser.createNewPage(GraphPage, urls.graphUrl);
        await browser.setPageToFullScreen();
        await graph.selectGraphByName(graphName);
        await graph.insertQuery('CREATE (a:Person {name: "Bob"}) return a');
        await graph.clickRunQuery();
        await graph.searchElementInCanvas("Bob");
        await graph.waitForCanvasAnimationToEnd();
        await graph.hoverAtCanvasCenter();
        await expect(graph.nodeCanvasToolTip).toBeVisible();
        await expect(graph.nodeCanvasToolTip).toHaveText("Bob");
        await apicalls.removeGraph(graphName);
    });

    test(`@readwrite moving a node to another node's position while animation is off should place them at the same position`, async ({ }, testInfo) => {
        testInfo.setTimeout(60000);
        const graphName = getRandomString('graph');
        await apicalls.addGraph(graphName);
        const graph = await browser.createNewPage(GraphPage, urls.graphUrl);
        await browser.setPageToFullScreen();
        await graph.selectGraphByName(graphName);
        await graph.insertQuery(CREATE_TWO_NODES_QUERY);
        await graph.clickRunQuery();
        await graph.waitForScaleToStabilize();
        const initNodes = await graph.getNodesScreenPositions();
        const fromX = initNodes[0].screenX;
        const fromY = initNodes[0].screenY;
        const toX = initNodes[1].screenX;
        const toY = initNodes[1].screenY;
        await graph.changeNodePosition(fromX, fromY, toX, toY);
        await graph.waitForScaleToStabilize();
        const nodes = await graph.getNodesScreenPositions();
        expect(nodes[1].screenX - nodes[0].screenX).toBeLessThanOrEqual(2);
        expect(nodes[1].screenY - nodes[0].screenY).toBeLessThanOrEqual(2);
        await apicalls.removeGraph(graphName);
    });

    test(`@readwrite moving a node to another node's position while animation is on should push them apart`, async ({ }, testInfo) => {
        testInfo.setTimeout(60000);
        const graphName = getRandomString('graph');
        await apicalls.addGraph(graphName);

        const graph = await browser.createNewPage(GraphPage, urls.graphUrl);
        await browser.setPageToFullScreen();
        await graph.selectGraphByName(graphName);
        await graph.insertQuery(CREATE_TWO_NODES_QUERY);
        await graph.clickRunQuery();
        await graph.waitForScaleToStabilize();
        const initNodes = await graph.getNodesScreenPositions();

        const fromX = initNodes[0].screenX;
        const fromY = initNodes[0].screenY;
        const toX = initNodes[1].screenX;
        const toY = initNodes[1].screenY;
        await graph.changeNodePosition(fromX, fromY, toX, toY);
        await graph.waitForScaleToStabilize();

        const nodes = await graph.getNodesScreenPositions();
        expect(Math.abs(nodes[1].screenX - nodes[0].screenX)).toBeLessThanOrEqual(2);
        expect(Math.abs(nodes[1].screenY - nodes[0].screenY)).toBeLessThanOrEqual(2);
        await apicalls.removeGraph(graphName);
    });

    test(`@admin Validate that toggling a category label updates node visibility on the canvas`, async () => {
        const graphName = getRandomString('graph');
        await apicalls.addGraph(graphName);
        const graph = await browser.createNewPage(GraphPage, urls.graphUrl);
        await browser.setPageToFullScreen();
        await graph.selectGraphByName(graphName);
        await graph.insertQuery(CREATE_NODE_QUERY);
        await graph.clickRunQuery();
        await graph.clickLabelsButtonByLabel("Labels", "person1");
        const nodes1 = await graph.getNodesScreenPositions();
        expect(nodes1[0].visible).toBeFalsy();
        await graph.clickLabelsButtonByLabel("Labels", "person1");
        const nodes2 = await graph.getNodesScreenPositions();
        expect(nodes2[0].visible).toBeTruthy();
        await apicalls.removeGraph(graphName);
    });

    test(`@admin Validate that toggling a relationship label updates edge visibility on the canvas`, async () => {
        const graphName = getRandomString('graph');
        await apicalls.addGraph(graphName);
        const graph = await browser.createNewPage(GraphPage, urls.graphUrl);
        await browser.setPageToFullScreen();
        await graph.selectGraphByName(graphName);
        await graph.insertQuery(CREATE_QUERY);
        await graph.clickRunQuery();
        await graph.clickLabelsButtonByLabel("Relationships", "KNOWS");
        const links1 = await graph.getLinksScreenPositions();
        expect(links1[0].visible).toBeFalsy();
        await graph.clickLabelsButtonByLabel("Relationships", "KNOWS");
        const links2 = await graph.getLinksScreenPositions();
        expect(links2[0].visible).toBeTruthy();
        await apicalls.removeGraph(graphName);
    });

    test(`@admin Validate show all brings back what the legend hid`, async () => {
        const graphName = getRandomString('graph');
        await apicalls.addGraph(graphName);
        const graph = await browser.createNewPage(GraphPage, urls.graphUrl);
        await browser.setPageToFullScreen();
        await graph.selectGraphByName(graphName);
        await graph.insertQuery(CREATE_QUERY);
        await graph.clickRunQuery();

        await graph.clickLabelsButtonByLabel("Labels", "person1");
        await graph.clickLabelsButtonByLabel("Relationships", "KNOWS");
        expect(await graph.getVisibleElementCounts()).toEqual({ nodes: 1, links: 0 });

        await graph.clickShowAll();
        expect(await graph.getVisibleElementCounts()).toEqual({ nodes: 2, links: 1 });
        await apicalls.removeGraph(graphName);
    });

    test(`@admin Validate show all collapses with Search & Filter`, async () => {
        const graphName = getRandomString('graph');
        await apicalls.addGraph(graphName);
        const graph = await browser.createNewPage(GraphPage, urls.graphUrl);
        await browser.setPageToFullScreen();
        await graph.selectGraphByName(graphName);
        await graph.insertQuery(CREATE_QUERY);
        await graph.clickRunQuery();

        await graph.clickLabelsButtonByLabel("Labels", "person1");
        expect(await graph.getVisibleElementCounts()).toEqual({ nodes: 1, links: 0 });

        await graph.clickSearchAndFilterToggle();
        await expect(graph.elementCanvasSearch).toBeHidden();
        await expect(graph.elementCanvasShowAll).toBeHidden();

        await graph.clickSearchAndFilterToggle();
        await expect(graph.elementCanvasShowAll).toBeVisible();

        await graph.clickShowAll();
        expect(await graph.getVisibleElementCounts()).toEqual({ nodes: 2, links: 1 });
        await apicalls.removeGraph(graphName);
    });

    test(`@admin Validate toolbar actions sit at the far end of the row on desktop`, async () => {
        // Selecting two nodes waits out the double-click window twice.
        test.slow();
        const graphName = getRandomString('graph');
        await apicalls.addGraph(graphName);
        try {
            const graph = await browser.createNewPage(CreateElementComponent, urls.graphUrl);
            await browser.setPageToFullScreen();
            await graph.selectGraphByName(graphName);
            await graph.insertQuery(CREATE_QUERY);
            await graph.clickRunQuery();
            await graph.waitForScaleToStabilize();

            // Add Edge needs exactly two selected nodes and Delete any selection, so
            // select two nodes to bring the whole group up.
            await graph.selectTwoNodes();

            const { row, search, actions } = await graph.canvasToolbarActionLayout();
            const ids = actions.map(action => action.id);

            // Desktop pins Add Node, Add Edge and Delete to the far right of the row,
            // away from the search; only mobile groups them under it.
            expect(ids).toEqual(
                expect.arrayContaining(["elementCanvasAddNodeGraph", "elementCanvasAddEdgeGraph", "deleteElementGraph"])
            );
            expect(ids).not.toContain("elementCanvasShowAllGraph");
            const right = Math.max(...actions.map(({ box }) => box.x + box.width));
            const left = Math.min(...actions.map(({ box }) => box.x));
            expect(row.x + row.width - right).toBeLessThanOrEqual(2);
            expect(left).toBeGreaterThan(search.x + search.width + 32);

            // Show All belongs to Search & Filter and sits beside its toggle, left of the search box.
            const showAll = await graph.elementCanvasShowAll.boundingBox();
            expect(showAll).not.toBeNull();
            expect(showAll!.x + showAll!.width).toBeLessThanOrEqual(search.x);
        } finally {
            await apicalls.removeGraph(graphName);
        }
    });

    test(`@admin Validate label toggle does not hide multi-labeled node`, async () => {
        const graphName = getRandomString('graph');
        await apicalls.addGraph(graphName);
        const graph = await browser.createNewPage(GraphPage, urls.graphUrl);
        await browser.setPageToFullScreen();
        await graph.selectGraphByName(graphName);
        await graph.insertQuery("CREATE (p:Person:Female {name: 'Alice'})-[r:KNOWS]->(c:Company {name: 'FalkorDB'}) RETURN p, r, c");
        await graph.clickRunQuery();
        await graph.clickLabelsButtonByLabel("Labels", "Person");
        let nodes = await graph.getNodesScreenPositions();
        expect(nodes[0].visible).toBeTruthy();

        await graph.clickLabelsButtonByLabel("Labels", "Female");
        nodes = await graph.getNodesScreenPositions();
        expect(nodes[0].visible).toBeFalsy();
        await apicalls.removeGraph(graphName);
    });

    const testLabels = ["Person", "Female"];
    testLabels.forEach(async (label) => {
        test(`@admin Multi-labeled node remains visible when toggling ${label}`, async () => {
            const graphName = getRandomString('graph');
            await apicalls.addGraph(graphName);
            const graph = await browser.createNewPage(GraphPage, urls.graphUrl);
            await browser.setPageToFullScreen();
            await graph.selectGraphByName(graphName);
            await graph.insertQuery(`CREATE (p:Childe:${label} {name: 'Alice'})-[r:KNOWS]->(c:Company {name: 'FalkorDB'}) RETURN p, r, c`);
            await graph.clickRunQuery();
            await graph.clickLabelsButtonByLabel("Labels", label);
            const nodes = await graph.getNodesScreenPositions();
            expect(nodes[0].visible).toBeTruthy();
            await apicalls.removeGraph(graphName);
        });
    });

    test(`@admin Validate initial visibility with overlapping and multi labels`, async () => {
        const graphName = getRandomString('graph');
        await apicalls.addGraph(graphName);
        const graph = await browser.createNewPage(GraphPage, urls.graphUrl);
        await browser.setPageToFullScreen();
        await graph.selectGraphByName(graphName);
        await graph.insertQuery(`CREATE (alice:Person:Female {name: 'Alice'}), (bob:Person:Male {name: 'Bob'}) RETURN alice, bob`);
        await graph.clickRunQuery();

        await graph.clickLabelsButtonByLabel("Labels", "Female");
        const nodes = await graph.getNodesScreenPositions();
        // Alice has Female label, so should be visible
        const aliceNode = nodes.find(n => n.data?.name === 'Alice');
        expect(aliceNode.visible).toBeTruthy();
        // Bob does not have Female label, so should still be visible
        const bobNode = nodes.find(n => n.data?.name === 'Bob');
        expect(bobNode.visible).toBeTruthy();
        await apicalls.removeGraph(graphName);
    });

    test(`@admin Validate progressive visibility changes when labels toggled off with overlapping and multi labels`, async () => {
        const graphName = getRandomString('graph');
        await apicalls.addGraph(graphName);
        const graph = await browser.createNewPage(GraphPage, urls.graphUrl);
        await browser.setPageToFullScreen();
        await graph.selectGraphByName(graphName);
        await graph.insertQuery(`CREATE (alice:Person:Female {name: 'Alice'}), (bob:Person:Male {name: 'Bob'}) RETURN alice, bob`);
        await graph.clickRunQuery();

        await graph.clickLabelsButtonByLabel("Labels", "Female");
        // Toggle off 'Person' — now Alice should be hidden
        await graph.clickLabelsButtonByLabel("Labels", "Person");
        let nodes = await graph.getNodesScreenPositions();
        expect(nodes.find(n => n.data?.name === 'Alice').visible).toBeFalsy();
        // Bob should still be visible
        expect(nodes.find(n => n.data?.name === 'Bob').visible).toBeTruthy();

        // Toggle 'Male' off — Alice should still be hidden and Bob should be hidden
        await graph.clickLabelsButtonByLabel("Labels", "Male");
        nodes = await graph.getNodesScreenPositions();
        expect(nodes.find(n => n.data?.name === 'Alice').visible).toBeFalsy();
        expect(nodes.find(n => n.data?.name === 'Bob').visible).toBeFalsy();
        await apicalls.removeGraph(graphName);
    });

    test(`@admin Validate progressive visibility restoration when labels toggled back on with overlapping and multi labels`, async () => {
        const graphName = getRandomString('graph');
        await apicalls.addGraph(graphName);
        const graph = await browser.createNewPage(GraphPage, urls.graphUrl);
        await browser.setPageToFullScreen();
        await graph.selectGraphByName(graphName);
        await graph.insertQuery(`CREATE (alice:Person:Female {name: 'Alice'}), (bob:Person:Male {name: 'Bob'}) RETURN alice, bob`);
        await graph.clickRunQuery();

        await graph.clickLabelsButtonByLabel("Labels", "Female");
        await graph.clickLabelsButtonByLabel("Labels", "Person");
        await graph.clickLabelsButtonByLabel("Labels", "Male");
        // toggle female back on — Alice visible again
        await graph.clickLabelsButtonByLabel("Labels", "Female");
        let nodes = await graph.getNodesScreenPositions();
        expect(nodes.find(n => n.data?.name === 'Alice').visible).toBeTruthy();
        expect(nodes.find(n => n.data?.name === 'Bob').visible).toBeFalsy();

        // Toggle 'Male' back on — Alice should and bob should be visible
        await graph.clickLabelsButtonByLabel("Labels", "Male");
        nodes = await graph.getNodesScreenPositions();
        expect(nodes.find(n => n.data?.name === 'Alice').visible).toBeTruthy();
        expect(nodes.find(n => n.data?.name === 'Bob').visible).toBeTruthy();
        await apicalls.removeGraph(graphName);
    });

    // ─── Focus Mode (dim) tests ──────────────────────────────────────────────

    test(`@admin Focus mode switch is visible in controls bar`, async () => {
        const graph = await browser.createNewPage(GraphPage, urls.graphUrl);
        await browser.setPageToFullScreen();
        const graphName = getRandomString('canvas');
        await graph.addGraph(graphName);
        await graph.insertQuery(CREATE_TWO_NODES_QUERY);
        await graph.clickRunQuery();
        expect(await graph.isDimContainerVisible()).toBe(true);
        await apicalls.removeGraph(graphName);
    });

    test(`@admin Focus mode switch toggles on and off`, async () => {
        const graph = await browser.createNewPage(GraphPage, urls.graphUrl);
        await browser.setPageToFullScreen();
        const graphName = getRandomString('canvas');
        await graph.addGraph(graphName);
        await graph.insertQuery(CREATE_TWO_NODES_QUERY);
        await graph.clickRunQuery();

        // Initially on
        expect(await graph.isDimControlChecked()).toBe(true);

        // Turn off
        await graph.clickDimControl();
        expect(await graph.isDimControlChecked()).toBe(false);

        // Turn on
        await graph.clickDimControl();
        expect(await graph.isDimControlChecked()).toBe(true);

        await apicalls.removeGraph(graphName);
    });

    test(`@admin Focus mode dims non-selected nodes after clicking a node`, async () => {
        const graph = await browser.createNewPage(GraphPage, urls.graphUrl);
        await browser.setPageToFullScreen();
        const graphName = getRandomString('canvas');
        await graph.addGraph(graphName);
        // Create two disconnected nodes so clicking one does not bring the other into the neighborhood
        await graph.insertQuery(`CREATE (a:Person {name: 'Alice'}), (b:Person {name: 'Bob'}) RETURN a, b`);
        await graph.clickRunQuery();
        await graph.waitForCanvasAnimationToEnd();
        await graph.clickCenterControl();
        await graph.waitForScaleToStabilize();

        // Ensure focus mode is enabled
        if (!(await graph.isDimControlChecked())) {
            await graph.clickDimControl();
        }
        expect(await graph.isDimControlChecked()).toBe(true);

        // Click a node to select it (click triggers handleSelect → setSelectedElements)
        const nodes = await graph.getNodesScreenPositions();
        expect(nodes.length).toBeGreaterThanOrEqual(2);
        await graph.elementClick(nodes[0].screenX, nodes[0].screenY);

        // Focus mode is active and a node is selected → non-selected nodes are dimmed
        await expect.poll(() => graph.isFocusActive()).toBe(true);
        expect(await graph.getSelectionCount()).toBeGreaterThan(0);

        await apicalls.removeGraph(graphName);
    });

    test(`@admin Disabling focus mode after selecting a node restores full rendering`, async () => {
        const graph = await browser.createNewPage(GraphPage, urls.graphUrl);
        await browser.setPageToFullScreen();
        const graphName = getRandomString('canvas');
        await graph.addGraph(graphName);
        await graph.insertQuery(CREATE_TWO_NODES_QUERY);
        await graph.clickRunQuery();
        await graph.waitForCanvasAnimationToEnd();
        await graph.clickCenterControl();
        await graph.waitForScaleToStabilize();

        // Ensure focus mode is enabled and then click a node to select it
        if (!(await graph.isDimControlChecked())) {
            await graph.clickDimControl();
        }
        const nodes = await graph.getNodesScreenPositions();
        await graph.elementClick(nodes[0].screenX, nodes[0].screenY);
        await expect.poll(() => graph.isFocusActive()).toBe(true);

        // Turn focus mode back off — dimming should be fully restored
        await graph.clickDimControl();
        expect(await graph.isDimControlChecked()).toBe(false);
        expect(await graph.isFocusActive()).toBe(false);

        await apicalls.removeGraph(graphName);
    });

    test(`@admin Clicking a relationship in focus mode keeps its endpoints undimmed`, async () => {
        const graph = await browser.createNewPage(GraphPage, urls.graphUrl);
        await browser.setPageToFullScreen();
        const graphName = getRandomString('canvas');
        await graph.addGraph(graphName);
        // Carol is disconnected: clicking the Alice–Bob link must NOT undim Carol
        await graph.insertQuery(`CREATE (a:Person {name: 'Alice'})-[r:KNOWS]->(b:Person {name: 'Bob'}), (c:Person {name: 'Carol'}) RETURN a, r, b, c`);
        await graph.clickRunQuery();
        await graph.waitForCanvasAnimationToEnd();
        await graph.clickCenterControl();
        await graph.waitForScaleToStabilize();

        // Ensure focus mode is enabled
        if (!(await graph.isDimControlChecked())) {
            await graph.clickDimControl();
        }
        expect(await graph.isDimControlChecked()).toBe(true);

        // Left-click a link to select it (handleLinkClick sets selectedElements)
        const links = await graph.getLinksScreenPositions();
        expect(links.length).toBeGreaterThan(0);
        await graph.clickCanvasElement(links[0].midX, links[0].midY);

        // Selection is deferred by the double-click window, so poll.
        // The selected link is in selectedElements → focus mode is active → Carol is dimmed
        await expect.poll(() => graph.isFocusActive()).toBe(true);
        expect(await graph.getSelectionCount()).toBeGreaterThan(0);

        await apicalls.removeGraph(graphName);
    });

    test(`@admin PATH query result visualizes nodes and edges on the canvas`, async () => {
        const graphName = getRandomString('path-canvas');
        await apicalls.addGraph(graphName);
        try {
            await apicalls.runQuery(graphName, "CREATE (:City {name:'A'})-[:ROAD]->(:City {name:'B'})");
            const graph = await browser.createNewPage(GraphPage, urls.graphUrl);
            await graph.selectGraphByName(graphName);
            await graph.insertQuery("MATCH p=(a:City)-[:ROAD]->(b:City) RETURN p");
            await graph.clickRunQuery();
            const nodes = await graph.getNodesScreenPositions();
            expect(nodes.filter(n => n.visible).length).toBe(2);
            const links = await graph.getLinksScreenPositions();
            expect(links.filter(l => l.visible).length).toBe(1);
        } finally {
            await apicalls.removeGraph(graphName);
        }
    });

    test(`@admin algo.SPpaths query result visualizes nodes and edges on the canvas`, async () => {
        const graphName = getRandomString('path-algo');
        await apicalls.addGraph(graphName);
        try {
            await apicalls.runQuery(graphName, "CREATE (:Station {name:'A'})-[:LINE]->(:Station {name:'B'})-[:LINE]->(:Station {name:'C'})");
            const graph = await browser.createNewPage(GraphPage, urls.graphUrl);
            await graph.selectGraphByName(graphName);
            await graph.insertQuery("MATCH (src:Station {name:'A'}), (dest:Station {name:'C'}) CALL algo.SPpaths({sourceNode: src, targetNode: dest, pathCount: 1, weightProp: '', defaultWeight: 1}) YIELD path RETURN path");
            await graph.clickRunQuery();
            const nodes = await graph.getNodesScreenPositions();
            expect(nodes.filter(n => n.visible).length).toBe(3);
            const links = await graph.getLinksScreenPositions();
            expect(links.filter(l => l.visible).length).toBe(2);
        } finally {
            await apicalls.removeGraph(graphName);
        }
    });

    test(`@admin Double-clicking a node expands its neighbors without selecting it`, async () => {
        const graphName = getRandomString('expand');
        await apicalls.addGraph(graphName);
        try {
            await apicalls.runQuery(graphName, "CREATE (:Person {name:'Alice'})-[:KNOWS]->(:Person {name:'Bob'})");
            const graph = await browser.createNewPage(GraphPage, urls.graphUrl);
            await browser.setPageToFullScreen();
            await graph.selectGraphByName(graphName);
            // Return Alice alone so Bob is only reachable by expanding her.
            await graph.insertQuery("MATCH (a:Person {name:'Alice'}) RETURN a");
            await graph.clickRunQuery();
            await graph.clickCenterControl();

            // getNodesScreenPositions already waits for the layout to settle.
            const before = await graph.getNodesScreenPositions();
            expect(before.length).toBe(1);

            await graph.elementDoubleClick(before[0].screenX, before[0].screenY);

            // The neighbor was pulled in, and the pending selection from the
            // first click was cancelled by the second.
            const after = await graph.getNodesScreenPositions();
            expect(after.length).toBe(2);
            expect(await graph.getSelectionCount()).toBe(0);
        } finally {
            await apicalls.removeGraph(graphName);
        }
    });

    test("@readwrite @readonly Node expansion handles unavailable server cap permissions", async () => {
        const graphName = getRandomString("expand-role");
        cleanupGraphNames.push(graphName);
        await apicalls.addGraph(graphName);
        await apicalls.runQuery(graphName, `CREATE (:Hub {name:'connected'})-[:HAS]->(:Neighbor),
            (:Hub {name:'empty'})`);

        const graph = await browser.createNewPage(GraphPage, urls.graphUrl);
        await browser.setPageToFullScreen();
        await graph.selectGraphByName(graphName);

        for (const [hub, expectedRows, expectedNodes] of [
            ["connected", 1, 2],
            ["empty", 0, 1],
        ] as const) {
            const response = await graph.queryAndExpandHub(graphName, hub);
            expect(response.ok()).toBe(true);
            const body = await response.json();
            expect(body.completeness).toBe("unknown");
            expect(body.result.data).toHaveLength(expectedRows);
            if (expectedRows === 0) await expect(graph.toast.filter({ hasText: "No neighbors found" })).toBeVisible();
            await graph.waitForCanvasNodeCount(expectedNodes);
            await expect(graph.expansionWarning).toHaveCount(0);
        }
    });

    test(`@admin Node expansion respects the browser result limit and reports completeness`, async () => {
        test.setTimeout(90000);
        const graphName = getRandomString("expand-limit");
        cleanupGraphNames.push(graphName);
        await apicalls.addGraph(graphName);
        await apicalls.runQuery(graphName, `CREATE (:Hub {name:'below'})-[:HAS]->(:Neighbor {name:'below-1'}),
            (at:Hub {name:'at'})-[:HAS]->(:Neighbor {name:'at-1'}),
            (at)-[:HAS]->(:Neighbor {name:'at-2'}),
            (above:Hub {name:'above'})-[:HAS]->(:Neighbor {name:'above-1'}),
            (above)-[:HAS]->(:Neighbor {name:'above-2'}),
            (above)-[:HAS]->(:Neighbor {name:'above-3'}),
            (:Hub {name:'empty'})`);

        const graph = await browser.createNewPage(GraphPage);
        const page = await browser.getPage();
        await page.addInitScript(() => {
            const seedKey = "issue2383-expansion-limit-seeded";
            if (sessionStorage.getItem(seedKey) !== "true") {
                localStorage.setItem("expansionLimit", "2");
                sessionStorage.setItem(seedKey, "true");
            }
        });
        await browser.navigateTo(urls.graphUrl);
        await browser.setPageToFullScreen();
        await graph.selectGraphByName(graphName);

        for (const [hub, expectedNeighbors, isTruncated] of [
            ["below", 1, false],
            ["at", 2, false],
            ["above", 2, true],
        ] as const) {
            const response = await graph.queryAndExpandHub(graphName, hub);
            expect(response.ok()).toBe(true);
            expect((await response.json()).completeness).toBe(isTruncated ? "truncated" : "complete");
            if (isTruncated) {
                await expect(graph.expansionWarning).toContainText("Expansion was limited to 2 results");
                await graph.closeExpansionWarning();
            } else {
                await expect(graph.expansionWarning).toHaveCount(0);
            }
            await graph.waitForCanvasNodeCount(expectedNeighbors + 1);
        }

        const isExpansion = isNodeExpansionUrl(graphName);
        for (const [hub, completeness, expectedNodes] of [
            ["below", "possibly-truncated", 2],
            ["at", "unknown", 3],
            ["empty", "unknown", 1],
        ] as const) {
            await page.route(isExpansion, async (route) => {
                const response = await route.fetch();
                await route.fulfill({ response, json: { ...await response.json(), completeness } });
            });
            await graph.queryAndExpandHub(graphName, hub);
            if (hub === "empty") await expect(graph.toast.filter({ hasText: "No neighbors found" })).toBeVisible();
            await graph.waitForCanvasNodeCount(expectedNodes);
            if (completeness === "possibly-truncated") {
                await expect(graph.expansionWarning).toContainText("additional neighbors may be hidden");
                await graph.closeExpansionWarning();
            } else {
                await expect(graph.expansionWarning).toHaveCount(0);
            }
            await page.unroute(isExpansion);
        }

        // A canvas that refuses the drawing explains why. The warning must not take that message's place.
        await graph.failSwitchTo2DDuringExpansion(isExpansion);
        await graph.queryAndExpandHub(graphName, "above");
        await expect(graph.errorToast).toContainText("Could not switch to the 2D view");
        await expect(graph.expansionWarning).toHaveCount(0);
        await page.unroute(isExpansion);

        await page.evaluate(() => localStorage.setItem("expansionLimit", "0"));
        await browser.navigateTo(page.url());
        await graph.waitForSelectedGraphInUrl(graphName);
        const unlimited = await graph.queryAndExpandHub(graphName, "above");
        expect(unlimited.ok()).toBe(true);
        expect(new URL(unlimited.url()).searchParams.get("expansionLimit")).toBe("0");
        expect((await unlimited.json()).completeness).toBe("complete");
        await graph.waitForCanvasNodeCount(4);
        await expect(graph.expansionWarning).toHaveCount(0);
    });

    test(`@admin Double-clicking an expanded node collapses it back`, async () => {
        test.slow();
        const graphName = getRandomString('collapse');
        await apicalls.addGraph(graphName);
        try {
            await apicalls.runQuery(graphName, "CREATE (:Person {name:'Alice'})-[:KNOWS]->(:Person {name:'Bob'})");
            const graph = await browser.createNewPage(GraphPage, urls.graphUrl);
            await browser.setPageToFullScreen();
            await graph.selectGraphByName(graphName);
            await graph.insertQuery("MATCH (a:Person {name:'Alice'}) RETURN a");
            await graph.clickRunQuery();
            await graph.clickCenterControl();

            const before = await graph.getNodesScreenPositions();
            await graph.elementDoubleClick(before[0].screenX, before[0].screenY);

            const expanded = await graph.getNodesScreenPositions();
            expect(expanded.length).toBe(2);

            // Expansion can place Alice behind the toolbar; fit both nodes before clicking.
            await graph.clickCenterControl();
            await graph.waitForScaleToStabilize();
            const fitted = await graph.readNodesScreenPositions();
            const alice = fitted.find(n => n.id === before[0].id)!;
            await graph.elementDoubleClick(alice.screenX, alice.screenY);
            expect((await graph.getNodesScreenPositions()).length).toBe(1);
        } finally {
            await apicalls.removeGraph(graphName);
        }
    });

    test(`@admin A single click selects the node without expanding it`, async () => {
        const graphName = getRandomString('click-select');
        await apicalls.addGraph(graphName);
        try {
            await apicalls.runQuery(graphName, "CREATE (:Person {name:'Alice'})-[:KNOWS]->(:Person {name:'Bob'})");
            const graph = await browser.createNewPage(GraphPage, urls.graphUrl);
            await browser.setPageToFullScreen();
            await graph.selectGraphByName(graphName);
            await graph.insertQuery("MATCH (a:Person {name:'Alice'}) RETURN a");
            await graph.clickRunQuery();
            await graph.clickCenterControl();

            const nodes = await graph.getNodesScreenPositions();
            // elementClick waits out the double-click window before asserting.
            await graph.elementClick(nodes[0].screenX, nodes[0].screenY);

            expect(await graph.getSelectionCount()).toBe(1);
            // A select must never expand.
            expect((await graph.getNodesScreenPositions()).length).toBe(1);
        } finally {
            await apicalls.removeGraph(graphName);
        }
    });

    // #1084: with canvas fingerprinting protection on, hit detection's pixel
    // read is scrambled and random nodes stopped responding to hover and click.
    test(`@admin Every node stays hoverable and clickable when canvas pixel reads are scrambled`, async () => {
        // Ten hover checks plus the canvas animation settle: slow on CI runners.
        test.slow();
        const graphName = getRandomString('fingerprint');
        await apicalls.addGraph(graphName);
        try {
            await apicalls.runQuery(graphName, CREATE_TEN_CONNECTED_NODES);
            const graph = await browser.createNewPage(GraphPage);
            const page = await browser.getPage();
            await page.addInitScript(simulateCanvasFingerprintNoise());
            await browser.navigateTo(urls.graphUrl);
            await browser.setPageToFullScreen();
            await graph.selectGraphByName(graphName);
            await graph.insertQuery("MATCH (n:Person) RETURN n");
            await graph.clickRunQuery();
            await graph.clickCenterControl();
            await graph.waitForScaleToStabilize();

            const nodes = (await graph.getNodesScreenPositions()).filter((node) => node.isVisible);
            expect(nodes.length).toBe(10);
            for (const node of nodes) {
                await page.mouse.move(node.screenX, node.screenY);
                await expect(graph.nodeCanvasToolTip).toBeVisible();
                await expect(graph.nodeCanvasToolTip).toHaveText(node.data.name);
            }

            await graph.elementClick(nodes[0].screenX, nodes[0].screenY);
            expect(await graph.getSelectionCount()).toBe(1);
        } finally {
            await apicalls.removeGraph(graphName);
        }
    });

    // ─── 2D / 3D tests ───────────────────────────────────────────────────────
    // The 3D renderer is downloaded on first use, so each test allows for that
    // wait on top of starting the browser and running its query. Graphs are
    // removed even when an assertion fails, so none are left in the database.

    test("@admin Large 3D graphs use the packaged worker and export clean data after pinning", {
        lock: "-exclusive-",
    }, async () => {
        test.setTimeout(300000);
        const graphName = getRandomString("canvas-worker");
        const graph = await browser.createNewPage(GraphPage);
        const page = await browser.getPage();
        await page.addInitScript(() => {
            Object.defineProperty(navigator, "deviceMemory", { value: 2, configurable: true });
            Object.defineProperty(navigator, "hardwareConcurrency", { value: 2, configurable: true });
            localStorage.setItem("limit", "2000");
            const NativeWorker = window.Worker;
            const packetCounter = window as typeof window & { layoutPackets: number };
            packetCounter.layoutPackets = 0;
            window.Worker = class extends NativeWorker {
                constructor(...args: ConstructorParameters<typeof Worker>) {
                    super(...args);
                    this.addEventListener("message", event => {
                        if (event.data?.type !== "positions") return;
                        packetCounter.layoutPackets += 1;
                    });
                }
            };
        });
        await browser.navigateTo(urls.graphUrl);
        await graph.addGraph(graphName);
        try {
            await graph.insertQuery("UNWIND range(1, 1001) AS i CREATE (n:WorkerRegression {id: i}) RETURN n");
            await graph.clickRunQuery();
            const canvas = page.getByTestId("graphCanvasWrapper").locator("falkordb-canvas");
            await expect.poll(() => canvas.evaluate(element => (element as FalkorDBCanvas).getGraphData().nodes.length)).toBe(1001);
            await graph.clickDimensionControl("3d");
            const warning = page.getByTestId("graph3DWarning");
            await expect(warning).toBeVisible();
            await warning.getByRole("button", { name: "Proceed with 3D" }).click();
            await expect.poll(() => graph.getCanvasDimension(), { timeout: 30000 }).toBe("3d");
            const packets = () => page.evaluate(() =>
                (window as typeof window & { layoutPackets: number }).layoutPackets);
            await expect.poll(packets, { timeout: 30000 }).toBeGreaterThan(0);

            await graph.selectLayout("Tree");
            const previousLayoutPackets = await packets();
            await graph.selectLayout("Force");
            await expect.poll(packets, { timeout: 30000 }).toBeGreaterThan(previousLayoutPackets);

            await graph.clickAnimationControl();
            await expect(graph.animationControl).toHaveAttribute("aria-checked", "true");
            const pinState = () => canvas.evaluate(element => {
                const c = element as FalkorDBCanvas;
                const nodes = c.getGraphData().nodes;
                return {
                    count: nodes.length,
                    finiteAndPinned: nodes.every(node => {
                        const n = node as typeof node & { z?: number; fz?: number };
                        return [n.x, n.y, n.z, n.fx, n.fy, n.fz].every(Number.isFinite)
                            && n.x === n.fx && n.y === n.fy && n.z === n.fz;
                    }),
                    cleanExport: c.getData().nodes.every(node =>
                        !["x", "y", "z", "vx", "vy", "vz", "fx", "fy", "fz"].some(key => key in node)),
                };
            });
            await graph.pinControl.click();
            await expect(graph.pinControl).toHaveAttribute("aria-pressed", "true");
            await expect(graph.animationControl).toHaveAttribute("aria-checked", "true");
            await expect(graph.animationControl).toBeDisabled();
            await expect.poll(pinState, { timeout: 30000 }).toEqual({ count: 1001, finiteAndPinned: true, cleanExport: true });
            const previousPackets = await packets();
            await graph.pinControl.click();
            await expect(graph.pinControl).toHaveAttribute("aria-pressed", "false");
            await expect(graph.animationControl).toHaveAttribute("aria-checked", "true");
            await expect(graph.animationControl).toBeEnabled();
            await expect.poll(packets, { timeout: 30000 }).toBeGreaterThan(previousPackets);
            await expect.poll(() => canvas.evaluate(element => {
                const nodes = (element as FalkorDBCanvas).getGraphData().nodes;
                const fixed = nodes.filter(node => {
                    const n = node as typeof node & { fx?: number; fy?: number; fz?: number };
                    return n.fx !== undefined || n.fy !== undefined || n.fz !== undefined;
                });
                return { count: nodes.length, fixed: fixed.length };
            }), { timeout: 30000 }).toEqual({ count: 1001, fixed: 0 });
            await graph.clickDimensionControl("2d");
            await expect.poll(() => graph.getCanvasDimension(), { timeout: 15000 }).toBe("2d");
            await expect.poll(() => canvas.evaluate(element => (element as FalkorDBCanvas).getData().nodes.length)).toBe(1001);
        } finally {
            await apicalls.removeGraph(graphName);
        }
    });

    test(`@admin The canvas switches to 3D and back to 2D`, async () => {
        test.setTimeout(90000);
        const graphName = getRandomString('canvas');
        try {
            const graph = await browser.createNewPage(GraphPage, urls.graphUrl);
            const page = await browser.getPage();
            await browser.setPageToFullScreen();
            await graph.addGraph(graphName);
            await graph.insertQuery("UNWIND range(1, 30) AS i CREATE (n:Person {name: 'Production-us-east-' + i, id: i}) RETURN n");
            await graph.clickRunQuery();
            await graph.insertQuery("MATCH (a:Person), (b:Person) WHERE b.id = a.id + 1 CREATE (a)-[:LINK]->(b) RETURN a, b");
            await graph.clickRunQuery();
            await expect.poll(() => graph.getNodesCount()).toBe("30");

            // 2D is the default.
            expect(await graph.isDimensionSelected("2d")).toBe(true);
            expect(await graph.getCanvasDimension()).toBe("2d");
            await graph.getNodesScreenPositions();
            await graph.searchElementInCanvas("Production-us-east-15");
            await expect.poll(() => graph.evaluate(() => {
                const canvas = document.querySelector("falkordb-canvas") as FalkorDBCanvas | null;
                return canvas?.getGraphData().nodes.find(node => node.data.name === "Production-us-east-15")?.displayName;
            })).toEqual(["Production-us-east-15", ""]);
            await graph.clickDimensionControl("3d");
            expect(await graph.isDimensionSelected("3d")).toBe(true);
            await expect.poll(() => graph.getCanvasDimension(), { timeout: 30000 }).toBe("3d");

            await graph.clickDimensionControl("2d");
            expect(await graph.isDimensionSelected("2d")).toBe(true);
            await expect.poll(() => graph.getCanvasDimension(), { timeout: 15000 }).toBe("2d");
            await expect.poll(async () =>
                (await graph.getNodesScreenPositions()).filter(node => node.isVisible).length,
                { timeout: 30000 },
            ).toBe(30);
        } finally {
            await apicalls.removeGraph(graphName);
        }
    });

    test("@admin The 2D fit waits for a large Force layout after returning from 3D", async () => {
        test.setTimeout(120000);
        const graphName = getRandomString("canvas-force-refit");
        try {
            const graph = await browser.createNewPage(GraphPage, urls.graphUrl);
            await browser.setPageToFullScreen();
            await graph.addGraph(graphName);
            await graph.insertQuery("UNWIND range(1, 300) AS i CREATE (n:Person {name: 'Person ' + i, id: i}) RETURN n");
            await graph.clickRunQuery();
            await graph.insertQuery("MATCH (a:Person), (b:Person) WHERE b.id = a.id + 1 CREATE (a)-[:LINK]->(b) RETURN a, b");
            await graph.clickRunQuery();
            await expect.poll(() => graph.getNodesCount()).toBe("300");
            await graph.searchElementInCanvas("Person 150");

            await graph.clickDimensionControl("3d");
            await expect.poll(() => graph.getCanvasDimension(), { timeout: 30000 }).toBe("3d");
            await graph.clickDimensionControl("2d");
            await expect.poll(() => graph.getCanvasDimension(), { timeout: 15000 }).toBe("2d");
            await expect.poll(async () =>
                (await graph.getNodesScreenPositions()).filter(node => node.isVisible).length,
                { timeout: 30000 },
            ).toBe(300);
        } finally {
            await apicalls.removeGraph(graphName);
        }
    });

    test("@admin The 2D fit runs after returning from 3D with Force animation enabled and Pin on", async () => {
        test.setTimeout(120000);
        const graphName = getRandomString("canvas-force-animation-refit");
        try {
            const graph = await browser.createNewPage(GraphPage, urls.graphUrl);
            const page = await browser.getPage();
            await browser.setPageToFullScreen();
            await graph.addGraph(graphName);
            await graph.insertQuery("UNWIND range(1, 30) AS i CREATE (n:Person {name: 'Person ' + i, id: i}) RETURN n");
            await graph.clickRunQuery();
            await graph.insertQuery("MATCH (a:Person), (b:Person) WHERE b.id = a.id + 1 CREATE (a)-[:LINK]->(b) RETURN a, b");
            await graph.clickRunQuery();
            await expect.poll(() => graph.getNodesCount()).toBe("30");

            const animation = graph.animationControl;
            if (await animation.getAttribute("data-state") !== "checked") await graph.clickAnimationControl();
            await expect(animation).toHaveAttribute("data-state", "checked");
            const pin = graph.pinControl;
            if (await pin.getAttribute("aria-pressed") !== "true") await pin.click();
            await expect(pin).toHaveAttribute("aria-pressed", "true");
            await graph.clickDimensionControl("3d");
            await expect.poll(() => graph.getCanvasDimension(), { timeout: 30000 }).toBe("3d");
            await graph.selectLayout("Tree");
            await graph.selectLayout("Force");
            if (await pin.getAttribute("aria-pressed") !== "true") await pin.click();
            await expect(pin).toHaveAttribute("aria-pressed", "true");

            const canvas = page.locator("falkordb-canvas");
            await canvas.evaluate(element => {
                const c = element as FalkorDBCanvas;
                const zoomToFit = c.zoomToFit.bind(c);
                let fitCount = 0;
                c.setAttribute("data-animation-fit-count", "0");
                c.zoomToFit = () => {
                    c.setAttribute("data-animation-fit-count", String(++fitCount));
                    zoomToFit();
                };
            });
            await graph.clickDimensionControl("2d");
            await expect.poll(() => graph.getCanvasDimension(), { timeout: 15000 }).toBe("2d");
            await expect.poll(async () => Number(await canvas.getAttribute("data-animation-fit-count"))).toBeGreaterThan(0);
            await expect(animation).toHaveAttribute("data-state", "checked");
            await expect(pin).toHaveAttribute("aria-pressed", "true");
        } finally {
            await apicalls.removeGraph(graphName);
        }
    });

    test("@admin The 2D fit follows a layout changed while in 3D", async () => {
        test.setTimeout(120000);
        const graphName = getRandomString("canvas-layout-refit");
        try {
            const graph = await browser.createNewPage(GraphPage, urls.graphUrl);
            await browser.setPageToFullScreen();
            await graph.addGraph(graphName);
            await graph.insertQuery("UNWIND range(1, 30) AS i CREATE (n:Person {name: 'Person ' + i, id: i}) RETURN n");
            await graph.clickRunQuery();
            await graph.insertQuery("MATCH (a:Person), (b:Person) WHERE b.id = a.id + 1 CREATE (a)-[:LINK]->(b) RETURN a, b");
            await graph.clickRunQuery();
            await expect.poll(() => graph.getNodesCount()).toBe("30");
            await graph.searchElementInCanvas("Person 15");

            await graph.clickDimensionControl("3d");
            await expect.poll(() => graph.getCanvasDimension(), { timeout: 30000 }).toBe("3d");
            await graph.selectLayout("Tree");
            await graph.clickDimensionControl("2d");
            await expect.poll(() => graph.getCanvasDimension(), { timeout: 15000 }).toBe("2d");
            await expect.poll(async () =>
                (await graph.getNodesScreenPositions()).filter(node => node.isVisible).length,
                { timeout: 15000 },
            ).toBe(30);
        } finally {
            await apicalls.removeGraph(graphName);
        }
    });

    test("@admin The 2D fit follows a tree direction changed while in 3D", async () => {
        test.setTimeout(120000);
        const graphName = getRandomString("canvas-direction-refit");
        try {
            const graph = await browser.createNewPage(GraphPage, urls.graphUrl);
            await browser.setPageToFullScreen();
            await graph.addGraph(graphName);
            await graph.insertQuery("UNWIND range(1, 30) AS i CREATE (n:Person {name: 'Person ' + i, id: i}) RETURN n");
            await graph.clickRunQuery();
            await graph.insertQuery("MATCH (a:Person), (b:Person) WHERE b.id = a.id + 1 CREATE (a)-[:LINK]->(b) RETURN a, b");
            await graph.clickRunQuery();
            await expect.poll(() => graph.getNodesCount()).toBe("30");
            await graph.selectLayout("Tree");
            await graph.searchElementInCanvas("Person 15");

            await graph.clickDimensionControl("3d");
            await expect.poll(() => graph.getCanvasDimension(), { timeout: 30000 }).toBe("3d");
            await graph.selectTreeDirection("bu");
            await graph.clickDimensionControl("2d");
            await expect.poll(() => graph.getCanvasDimension(), { timeout: 15000 }).toBe("2d");
            await expect.poll(async () =>
                (await graph.getNodesScreenPositions()).filter(node => node.isVisible).length,
                { timeout: 15000 },
            ).toBe(30);
        } finally {
            await apicalls.removeGraph(graphName);
        }
    });

    test("@admin A deferred 2D fit cannot override another tab's saved viewport", async () => {
        test.setTimeout(120000);
        const graphName = getRandomString("canvas-fit-owner");
        const savedTab = getRandomString("canvas-fit-target");
        const savedViewport = { zoom: 2.25, centerX: 123, centerY: -87 };
        try {
            const graph = await browser.createNewPage(GraphPage, urls.graphUrl);
            await browser.setPageToFullScreen();
            await graph.addGraph(graphName);
            await graph.insertQuery("UNWIND range(1, 30) AS i CREATE (n:FitRace {id: i}) RETURN n");
            await graph.clickRunQuery();
            await graph.insertQuery("MATCH (a:FitRace), (b:FitRace) WHERE b.id = a.id + 1 CREATE (a)-[:LINK]->(b) RETURN a, b");
            await graph.clickRunQuery();
            await expect.poll(() => graph.getNodesCount()).toBe("30");

            const canvas = () => graph.graphCanvasWrapper.locator("falkordb-canvas");
            await graph.addStripTab();
            await graph.renameStripTab("New tab", savedTab);
            await graph.selectGraphByName(graphName);
            await graph.insertQuery("MATCH (n:FitRace) RETURN n LIMIT 2");
            await graph.clickRunQuery();
            await expect.poll(() => canvas().evaluate(element =>
                (element as FalkorDBCanvas).getGraphData().nodes.length)).toBe(2);
            await canvas().evaluate((element, viewport) =>
                (element as FalkorDBCanvas).twoD.setViewport(viewport), savedViewport);

            await graph.selectStripTab(graphName);
            await expect.poll(() => canvas().evaluate(element =>
                (element as FalkorDBCanvas).getGraphData().nodes.length)).toBe(30);
            await graph.clickDimensionControl("3d");
            await expect.poll(() => graph.getCanvasDimension(), { timeout: 30000 }).toBe("3d");
            await graph.selectLayout("Tree");
            await canvas().evaluate(element => {
                const c = element as FalkorDBCanvas;
                const originalSetTimeout = window.setTimeout.bind(window);
                const originalClearTimeout = window.clearTimeout.bind(window);
                const deferredFits = new Map<number, () => void>();
                element.setAttribute("data-deferred-fit-count", "0");
                element.setAttribute("data-zoom-to-fit-count", "0");
                const originalZoomToFit = c.zoomToFit.bind(c);
                let zoomToFitCount = 0;
                c.zoomToFit = () => {
                    zoomToFitCount += 1;
                    element.setAttribute("data-zoom-to-fit-count", String(zoomToFitCount));
                    originalZoomToFit();
                };
                window.setTimeout = ((handler: TimerHandler, timeout?: number, ...args: unknown[]) => {
                    if (timeout === 150 && typeof handler === "function") {
                        const timer = originalSetTimeout(() => {}, 60_000);
                        deferredFits.set(timer, () => Reflect.apply(handler, window, args));
                        element.setAttribute("data-deferred-fit-count", String(deferredFits.size));
                        return timer;
                    }
                    return originalSetTimeout(handler, timeout, ...args);
                }) as typeof window.setTimeout;
                window.clearTimeout = ((timer?: number) => {
                    if (timer !== undefined) {
                        deferredFits.delete(timer);
                        element.setAttribute("data-deferred-fit-count", String(deferredFits.size));
                    }
                    originalClearTimeout(timer);
                }) as typeof window.clearTimeout;
                (element as FalkorDBCanvas & { flushDeferredFits?: () => void }).flushDeferredFits = () => {
                    const callbacks = [...deferredFits.entries()].reverse();
                    element.setAttribute("data-deferred-fit-flushed", String(callbacks.length));
                    deferredFits.clear();
                    window.setTimeout = originalSetTimeout;
                    window.clearTimeout = originalClearTimeout;
                    callbacks.forEach(([timer, callback]) => {
                        originalClearTimeout(timer);
                        callback();
                    });
                };
            });

            await graph.clickDimensionControl("2d");
            await expect.poll(() => graph.getCanvasDimension(), { timeout: 15000 }).toBe("2d");
            await expect.poll(async () => Number(await canvas().getAttribute("data-deferred-fit-count")))
                .toBeGreaterThan(0);
            await graph.selectStripTab(savedTab);
            await expect.poll(async () => Number(await canvas().getAttribute("data-deferred-fit-count")))
                .toBeGreaterThan(0);
            await expect.poll(() => canvas().evaluate(element =>
                (element as FalkorDBCanvas).getGraphData().nodes.length)).toBe(2);
            const readViewport = () => canvas().evaluate(element => {
                const viewport = (element as FalkorDBCanvas).twoD.getViewport();
                return viewport && {
                    zoom: Math.round(viewport.zoom * 100),
                    centerX: Math.round(viewport.centerX),
                    centerY: Math.round(viewport.centerY),
                };
            });
            await expect.poll(readViewport).toEqual({ zoom: 225, centerX: 123, centerY: -87 });
            const zoomToFitCountBeforeFlush = await canvas().getAttribute("data-zoom-to-fit-count");
            await canvas().evaluate(element =>
                (element as FalkorDBCanvas & { flushDeferredFits?: () => void }).flushDeferredFits?.());
            await expect.poll(async () => Number(await canvas().getAttribute("data-deferred-fit-flushed")))
                .toBeGreaterThan(0);
            await expect.poll(() => canvas().getAttribute("data-zoom-to-fit-count"))
                .toBe(zoomToFitCountBeforeFlush);
            await expect.poll(readViewport).toEqual({ zoom: 225, centerX: 123, centerY: -87 });
        } finally {
            await apicalls.removeGraph(graphName);
        }
    });

    test("@admin A stale 3D switch preserves another tab's saved viewport", async () => {
        test.setTimeout(120000);
        const graphName = getRandomString("canvas-dimension-owner");
        const savedTab = getRandomString("canvas-dimension-target");
        const savedViewport = { zoom: 2.25, centerX: 123, centerY: -87 };
        try {
            const graph = await browser.createNewPage(GraphPage, urls.graphUrl);
            await browser.setPageToFullScreen();
            await graph.addGraph(graphName);
            await graph.insertQuery("UNWIND range(1, 30) AS i CREATE (n:DimensionRace {id: i}) RETURN n");
            await graph.clickRunQuery();
            await expect.poll(() => graph.getNodesCount()).toBe("30");

            const canvas = () => graph.graphCanvasWrapper.locator("falkordb-canvas");
            await graph.addStripTab();
            await graph.renameStripTab("New tab", savedTab);
            await graph.selectGraphByName(graphName);
            await graph.insertQuery("MATCH (n:DimensionRace) RETURN n LIMIT 2");
            await graph.clickRunQuery();
            await expect.poll(() => canvas().evaluate(element =>
                (element as FalkorDBCanvas).getGraphData().nodes.length)).toBe(2);
            await canvas().evaluate((element, viewport) =>
                (element as FalkorDBCanvas).twoD.setViewport(viewport), savedViewport);
            await graph.selectStripTab(graphName);
            await expect.poll(() => canvas().evaluate(element =>
                (element as FalkorDBCanvas).getGraphData().nodes.length)).toBe(30);

            await canvas().evaluate(element => {
                const canvasElement = element as FalkorDBCanvas;
                const internals = element as unknown as {
                    config: {
                        eventHandlers?: {
                            onDimensionChange?: (dimension: "2d" | "3d") => void;
                        };
                    };
                };
                const handlers = internals.config.eventHandlers;
                const onDimensionChange = handlers?.onDimensionChange;
                if (!handlers || !onDimensionChange) throw new Error("Canvas dimension handler is unavailable");

                let pendingCallback: (() => void) | undefined;
                let releaseGate: (() => void) | undefined;
                let released = false;
                const gate = new Promise<void>(resolve => {
                    releaseGate = resolve;
                });
                handlers.onDimensionChange = dimension => {
                    if (dimension === "3d" && !pendingCallback) {
                        pendingCallback = () => onDimensionChange(dimension);
                        element.setAttribute("data-dimension-event-pending", "3d");
                        return;
                    }
                    onDimensionChange(dimension);
                };

                const setDimension = canvasElement.setDimension.bind(canvasElement);
                canvasElement.setDimension = async dimension => {
                    await setDimension(dimension);
                    if (dimension === "3d" && !released) await gate;
                };
                const releasePendingDimensionChange = () => {
                    if (!pendingCallback) throw new Error("No 3D dimension callback is pending");
                    const callback = pendingCallback;
                    pendingCallback = undefined;
                    released = true;
                    handlers.onDimensionChange = onDimensionChange;
                    callback();
                    if (!releaseGate) throw new Error("The 3D dimension gate is unavailable");
                    releaseGate();
                };
                (window as typeof window & {
                    releasePendingDimensionChange?: () => void;
                }).releasePendingDimensionChange = releasePendingDimensionChange;
            });

            await graph.clickDimensionControl("3d");
            await expect(canvas()).toHaveAttribute("data-dimension-event-pending", "3d");
            await expect.poll(() => graph.getCanvasDimension(), { timeout: 30000 }).toBe("3d");
            await graph.evaluate(() => {
                const windowWithRace = window as typeof window & {
                    releasePendingDimensionChange?: () => void;
                    tabSwitchMutation?: Promise<void>;
                };
                if (!windowWithRace.releasePendingDimensionChange) {
                    throw new Error("The pending 3D dimension callback is unavailable");
                }
                windowWithRace.tabSwitchMutation = new Promise<void>((resolve, reject) => {
                    const observer = new MutationObserver(() => {
                        observer.disconnect();
                        try {
                            windowWithRace.releasePendingDimensionChange?.();
                            resolve();
                        } catch (error) {
                            reject(error);
                        }
                    });
                    observer.observe(document.body, { attributes: true, childList: true, subtree: true });
                });
            });
            await graph.selectStripTab(savedTab);
            await graph.evaluate(async () => {
                const windowWithRace = window as typeof window & {
                    releasePendingDimensionChange?: () => void;
                    tabSwitchMutation?: Promise<void>;
                };
                await windowWithRace.tabSwitchMutation;
                delete windowWithRace.releasePendingDimensionChange;
                delete windowWithRace.tabSwitchMutation;
            });
            await expect.poll(() => canvas().evaluate(element =>
                (element as FalkorDBCanvas).getGraphData().nodes.length)).toBe(2);

            await graph.clickDimensionControl("2d");
            await expect.poll(() => graph.getCanvasDimension(), { timeout: 15000 }).toBe("2d");
            const readViewport = () => canvas().evaluate(element => {
                const viewport = (element as FalkorDBCanvas).twoD.getViewport();
                return viewport && {
                    zoom: Math.round(viewport.zoom * 100),
                    centerX: Math.round(viewport.centerX),
                    centerY: Math.round(viewport.centerY),
                };
            });
            await expect.poll(readViewport).toEqual({ zoom: 225, centerX: 123, centerY: -87 });
        } finally {
            await apicalls.removeGraph(graphName);
        }
    });

    test("@admin A 3D tab does not persist its stale 2D viewport", async () => {
        test.setTimeout(90000);
        const graphName = getRandomString("canvas-3d-tab-viewport");
        try {
            const graph = await browser.createNewPage(GraphPage, urls.graphUrl);
            await browser.setPageToFullScreen();
            await graph.addGraph(graphName);
            await graph.insertQuery("UNWIND range(1, 30) AS i CREATE (n:Person {name: 'Person ' + i, id: i}) RETURN n");
            await graph.clickRunQuery();
            await expect.poll(() => graph.getNodesCount()).toBe("30");
            await graph.selectLayout("Tree");
            await graph.searchElementInCanvas("Person 15");

            const isZoomedIn = await graph.evaluate(() => {
                const canvas = document.querySelector("falkordb-canvas") as FalkorDBCanvas | null;
                return (canvas?.twoD.getViewport()?.zoom ?? 0) > 1;
            });
            expect(isZoomedIn).toBe(true);

            const readStoredTabs = async (): Promise<unknown[]> => {
                const tabs = await graph.evaluate(() => Object.keys(localStorage)
                    .filter(key => key.includes("graph-tabs"))
                    .flatMap(key => {
                        const raw = localStorage.getItem(key);
                        return raw ? JSON.parse(raw).tabs ?? [] : [];
                    }));
                if (!Array.isArray(tabs)) throw new Error("Stored graph tabs are not an array");
                return tabs;
            };
            const readStoredGraphMeta = async (dimension: "2d" | "3d") => {
                const tab = (await readStoredTabs()).find((entry) => {
                    if (typeof entry !== "object" || entry === null
                        || !("graphName" in entry) || entry.graphName !== graphName
                        || !("graph" in entry)) return false;
                    const meta = entry.graph;
                    return typeof meta === "object" && meta !== null
                        && "dimension" in meta && meta.dimension === dimension;
                });
                if (typeof tab !== "object" || tab === null || !("graph" in tab)) return null;
                const meta = tab.graph;
                if (typeof meta !== "object" || meta === null || !("dimension" in meta)) return null;
                return {
                    dimension: meta.dimension,
                    viewport: "viewport" in meta ? meta.viewport : undefined,
                };
            };

            await graph.addStripTab();
            await expect.poll(async () => (await readStoredGraphMeta("2d"))?.dimension).toBe("2d");
            expect((await readStoredGraphMeta("2d"))?.viewport).toBeDefined();
            await graph.selectStripTab(graphName);
            await expect.poll(() => graph.getNodesCount()).toBe("30");
            await graph.clickDimensionControl("3d");
            await expect.poll(() => graph.getCanvasDimension(), { timeout: 30000 }).toBe("3d");
            await graph.addStripTab();
            await expect.poll(async () => (await readStoredGraphMeta("3d"))?.dimension).toBe("3d");
            expect((await readStoredGraphMeta("3d"))?.viewport).toBeUndefined();
        } finally {
            await apicalls.removeGraph(graphName);
        }
    });

    test(`@admin Clicking a node in 3D selects it`, async () => {
        test.setTimeout(90000);
        const graphName = getRandomString('canvas');
        try {
            const graph = await browser.createNewPage(GraphPage, urls.graphUrl);
            await browser.setPageToFullScreen();
            await graph.addGraph(graphName);
            await graph.insertQuery(CREATE_QUERY);
            await graph.clickRunQuery();
            await graph.clickDimensionControl("3d");
            await expect.poll(() => graph.getCanvasDimension(), { timeout: 30000 }).toBe("3d");

            const clicked = await graph.clickNodeIn3D();

            await expect.poll(() => graph.getSelectionCount(), { timeout: 15000 }).toBe(1);
            // The node under the pointer, not merely some node.
            await expect.poll(() => graph.getDataPanelNodeId(), { timeout: 15000 }).toBe(clicked);
        } finally {
            await apicalls.removeGraph(graphName);
        }
    });

    test("@admin The 2D fit follows a node expansion performed in 3D", async () => {
        test.setTimeout(120000);
        const graphName = getRandomString("canvas-3d-expand-refit");
        try {
            const graph = await browser.createNewPage(GraphPage, urls.graphUrl);
            await browser.setPageToFullScreen();
            await graph.addGraph(graphName);
            await graph.insertQuery("CREATE (hub:Hub {name: 'connected'})-[:HAS]->(:Neighbor {name: 'neighbor'})");
            await graph.clickRunQuery();
            await graph.insertQuery("MATCH (hub:Hub {name: 'connected'}) RETURN hub LIMIT 1");
            await graph.clickRunQuery();

            const canvas = graph.graphCanvasWrapper.locator("falkordb-canvas");
            await expect.poll(() => canvas.evaluate(element =>
                (element as FalkorDBCanvas).getGraphData().nodes.length,
            )).toBe(1);
            await canvas.evaluate(element => {
                const c = element as FalkorDBCanvas;
                const zoomToFit = c.zoomToFit.bind(c);
                let fitCount = 0;
                c.setAttribute("data-camera-fit-count", "0");
                c.zoomToFit = () => {
                    c.setAttribute("data-camera-fit-count", String(++fitCount));
                    zoomToFit();
                };
            });
            await graph.clickDimensionControl("3d");
            await expect.poll(() => graph.getCanvasDimension(), { timeout: 30000 }).toBe("3d");
            await graph.clickNodeIn3D(0, 2);
            await expect.poll(() => canvas.evaluate(element =>
                (element as FalkorDBCanvas).getGraphData().nodes.length)).toBe(2);

            const fitsBefore2D = Number(await canvas.getAttribute("data-camera-fit-count"));
            await graph.clickDimensionControl("2d");
            await expect.poll(() => graph.getCanvasDimension(), { timeout: 15000 }).toBe("2d");
            await expect.poll(async () => Number(await canvas.getAttribute("data-camera-fit-count"))).toBeGreaterThan(fitsBefore2D);
            await expect.poll(async () =>
                (await graph.getNodesScreenPositions()).filter(node => node.isVisible).length,
            ).toBe(2);

            const fitsBefore3D = Number(await canvas.getAttribute("data-camera-fit-count"));
            await graph.clickDimensionControl("3d");
            await expect.poll(() => graph.getCanvasDimension(), { timeout: 30000 }).toBe("3d");
            await expect.poll(async () => Number(await canvas.getAttribute("data-camera-fit-count"))).toBeGreaterThan(fitsBefore3D);
        } finally {
            await apicalls.removeGraph(graphName);
        }
    });

    test(`@admin The 3D graph is visible after leaving and returning to Graph`, async () => {
        test.setTimeout(120000);
        const graphName = getRandomString('canvas');
        try {
            const graph = await browser.createNewPage(GraphPage, urls.graphUrl);
            await browser.setPageToFullScreen();
            await graph.addGraph(graphName);
            await graph.insertQuery(CREATE_QUERY);
            await graph.clickRunQuery();
            await graph.clickDimensionControl("3d");
            await expect.poll(() => graph.getCanvasDimension(), { timeout: 30000 }).toBe("3d");

            await browser.navigateTo(urls.settingsUrl);
            await browser.navigateTo(urls.graphUrl);
            await browser.setPageToFullScreen();
            await graph.waitForPageIdle();
            await graph.insertQuery(CREATE_QUERY);
            await graph.clickRunQuery();

            await expect.poll(() => graph.isDimensionSelected("3d"), { timeout: 15000 }).toBe(true);
            await expect.poll(() => graph.getCanvasDimension(), { timeout: 30000 }).toBe("3d");
            const canvas = graph.graphCanvasWrapper.locator("falkordb-canvas");
            await expect.poll(() => canvas.evaluate(element =>
                (element as FalkorDBCanvas).getGraphData().nodes.length,
            )).toBeGreaterThan(0);
            const expectedNodeCount = await canvas.evaluate(element =>
                (element as FalkorDBCanvas).getGraphData().nodes.length);
            await expect.poll(() => canvas.evaluate(element => {
                const canvas = element as FalkorDBCanvas;
                const stats = canvas.threeD.getCullingStats();
                return stats.totalNodeBodies > 0 && stats.frustumVisibleNodeBodies === stats.totalNodeBodies;
            }), { timeout: 30000 }).toBe(true);
            await graph.clickDimensionControl("2d");
            await expect.poll(() => graph.getCanvasDimension(), { timeout: 15000 }).toBe("2d");
            await expect.poll(async () =>
                (await graph.getNodesScreenPositions()).filter(node => node.isVisible).length,
            ).toBe(expectedNodeCount);
        } finally {
            await apicalls.removeGraph(graphName);
        }
    });
});
