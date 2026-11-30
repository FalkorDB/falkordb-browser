import { expect, test, type Locator, type Page, type Request, type Route } from "@playwright/test";
import type { FalkorDBCanvas, ForceGraphConfig } from "@falkordb/canvas";
import type { SessionConnection } from "@/app/components/provider";
import { getRandomString } from "../infra/utils";
import BrowserWrapper from "../infra/ui/browserWrapper";
import ApiCalls from "../logic/api/apiCalls";
import GraphPage from "../logic/POM/graphPage";
import HeaderComponent from "../logic/POM/headerComponent";
import SchemaView from "../logic/POM/schemaView";
import urls from "../config/urls.json";

// Await the real async React handler, not just delivery of its network response.
const doubleClickNode = (canvas: Locator, name: string) => canvas.evaluate(async (element, target) => {
  const c = element as FalkorDBCanvas;
  const config: ForceGraphConfig = Reflect.get(c, "config");
  const click = config.eventHandlers?.onNodeClick;
  if (!click) throw new Error("Missing node click handler");
  const node = c.getGraphData().nodes.find(n => n.data.name === target);
  if (!node) throw new Error(`Missing node ${target}`);
  await click(node, new MouseEvent("click"));
  await click(node, new MouseEvent("click"));
}, name);

const nodeCount = (canvas: Locator) => canvas.evaluate(element => (element as FalkorDBCanvas).getGraphData().nodes.length);

// Regression coverage for the connection/graph ownership guards (idea-6): a
// query captured for one graph must NOT apply its (stale) result after the user
// switched to a different graph while it was in flight.
test.describe("Graph operation race conditions", () => {
  let browser: BrowserWrapper;
  let apiCall: ApiCalls;

  test.beforeEach(async () => {
    browser = new BrowserWrapper();
    apiCall = new ApiCalls();
  });

  test.afterEach(async () => {
    await browser.closeBrowser();
  });

  test("@admin publishes the graph list after overlapping bootstrap refreshes", async () => {
    const graphName = getRandomString("bootstrap-list");
    const graphReceived = Promise.withResolvers<void>();
    const graphDelivered = Promise.withResolvers<void>();
    const firstPin = Promise.withResolvers<void>();
    const laterSessionGet = Promise.withResolvers<Request>();
    const repeatedDiscovery = Promise.withResolvers<void>();
    const repeatedPin = Promise.withResolvers<void>();
    const releaseOneSessionGet = Promise.withResolvers<void>();
    const releaseOtherSessionGets = Promise.withResolvers<void>();
    const releaseGraphs = Promise.withResolvers<void>();
    const releaseAdditionalGraphs = Promise.withResolvers<void>();
    const releasePins = Promise.withResolvers<void>();
    const pins: string[] = [];
    let sessionGets = 0;
    let capturedGraph = false;
    let page: Page | undefined;
    let graphCreated = false;

    try {
      await apiCall.addGraph(graphName);
      graphCreated = true;
      const graph = await browser.createNewPage(GraphPage);
      page = await browser.getPage();
      await page.route("**/api/connections", async route => {
        if (route.request().method() === "GET" && pins.length > 0) {
          repeatedDiscovery.resolve();
          await graphReceived.promise;
        }
        return route.continue();
      });
      await page.route("**/api/auth/session**", async route => {
        if (route.request().method() === "GET") {
          sessionGets += 1;
          if (sessionGets === 2) {
            laterSessionGet.resolve(route.request());
            await releaseOneSessionGet.promise;
          } else if (sessionGets > 2) {
            await releaseOtherSessionGets.promise;
          }
        }
        if (route.request().method() === "POST") {
          const body = route.request().postDataJSON() as { data?: { activeConnectionId?: string } };
          if (body.data?.activeConnectionId) {
            pins.push(body.data.activeConnectionId);
            if (pins.length === 1) firstPin.resolve();
            if (pins.length === 2) repeatedPin.resolve();
            await releasePins.promise;
          }
        }
        return route.continue();
      });
      await page.route("**/api/graph", async route => {
        if (route.request().method() !== "GET") return route.continue();
        const response = await route.fetch();
        expect(response.status()).toBe(200);
        const payload = await response.json() as { opts: string[] };
        expect(payload.opts.includes(graphName)).toBe(true);
        const firstGraph = !capturedGraph;
        if (firstGraph) {
          capturedGraph = true;
          graphReceived.resolve();
        }
        await (firstGraph ? releaseGraphs.promise : releaseAdditionalGraphs.promise);
        await route.fulfill({ response });
        if (firstGraph) graphDelivered.resolve();
      });
      await page.goto(urls.graphUrl, { waitUntil: "domcontentloaded" });
      await firstPin.promise;
      const gatedSessionRequest = await laterSessionGet.promise;
      const sessionResponse = page.waitForResponse(response => response.request() === gatedSessionRequest);
      releaseOneSessionGet.resolve();
      const deliveredSessionResponse = await sessionResponse;
      expect(deliveredSessionResponse.status()).toBe(200);
      expect(await deliveredSessionResponse.finished()).toBeNull();
      await repeatedDiscovery.promise;
      await graphReceived.promise;
      await repeatedPin.promise;
      expect(pins[1] === pins[0]).toBe(true);
      releaseGraphs.resolve();
      releaseAdditionalGraphs.resolve();
      releasePins.resolve();
      releaseOtherSessionGets.resolve();
      await graphDelivered.promise;
      await expect(graph.graphSelector).toBeEnabled();
      await graph.selectGraphByName(graphName);
      await expect(graph.graphSelector).toHaveText(graphName);
    } finally {
      releaseOneSessionGet.resolve();
      releaseOtherSessionGets.resolve();
      releaseGraphs.resolve();
      releaseAdditionalGraphs.resolve();
      releasePins.resolve();
      graphReceived.resolve();
      try {
        await page?.unrouteAll({ behavior: "wait" });
      } finally {
        try {
          await browser.closeBrowser();
        } finally {
          if (graphCreated) {
            const result = await apiCall.removeGraph(graphName);
            expect(result.status).toBe(200);
          }
        }
      }
    }
  });

  test("@admin an older failed bootstrap pin does not unpin a newer pending pin", async () => {
    const graphName = getRandomString("bootstrap-pin-owner");
    const firstPin = Promise.withResolvers<void>();
    const firstPinAction = Promise.withResolvers<"reject" | "continue">();
    const secondPin = Promise.withResolvers<void>();
    const laterSessionGet = Promise.withResolvers<Request>();
    const releaseOneSessionGet = Promise.withResolvers<void>();
    const releaseOtherSessionGets = Promise.withResolvers<void>();
    const releasePins = Promise.withResolvers<void>();
    const releaseDiscovery = Promise.withResolvers<void>();
    const failedPin = Promise.withResolvers<void>();
    const pins: string[] = [];
    let sessionGets = 0;
    let page: Page | undefined;
    let graphCreated = false;

    try {
      await apiCall.addGraph(graphName);
      graphCreated = true;
      const graph = await browser.createNewPage(GraphPage);
      page = await browser.getPage();
      page.on("console", message => {
        if (message.type() === "error" && message.text().includes("Failed to fetch connections:")) {
          failedPin.resolve();
        }
      });
      // Session updates can block startup recovery, so settle the selector before holding them.
      await page.route("**/api/connections", async route => {
        if (route.request().method() === "GET") await releaseDiscovery.promise;
        await route.continue();
      });
      await page.route("**/api/auth/session**", async route => {
        if (route.request().method() === "GET") {
          sessionGets += 1;
          if (sessionGets === 2) {
            laterSessionGet.resolve(route.request());
            await releaseOneSessionGet.promise;
          } else if (sessionGets > 2) {
            await releaseOtherSessionGets.promise;
          }
        }
        if (route.request().method() === "POST") {
          const body = route.request().postDataJSON() as { data?: { activeConnectionId?: string } };
          if (body.data?.activeConnectionId) {
            pins.push(body.data.activeConnectionId);
            if (pins.length === 1) {
              firstPin.resolve();
              if (await firstPinAction.promise === "reject") {
                await route.fulfill({ status: 500, json: { message: "Intentional test rejection" } });
              } else {
                await route.continue();
              }
              return;
            }
            if (pins.length === 2) secondPin.resolve();
            await releasePins.promise;
          }
        }
        await route.continue();
      });

      await page.goto(urls.graphUrl, { waitUntil: "domcontentloaded" });
      await expect(graph.graphSelector).toBeEnabled();
      await graph.selectGraphByName(graphName);
      await expect(graph.graphSelector).toHaveText(graphName);
      releaseDiscovery.resolve();
      await firstPin.promise;
      const gatedSessionRequest = await laterSessionGet.promise;
      const sessionResponse = page.waitForResponse(response => response.request() === gatedSessionRequest);
      releaseOneSessionGet.resolve();
      expect((await sessionResponse).status()).toBe(200);
      await secondPin.promise;
      expect(pins[1]).toBe(pins[0]);
      await expect(graph.graphSelector).toBeEnabled();

      firstPinAction.resolve("reject");
      await failedPin.promise;
      const graphRequest = page.waitForRequest(request =>
        request.method() === "GET" && new URL(request.url()).pathname === "/api/graph"
      );
      await graph.graphSelector.click();
      expect((await graphRequest).headers()["x-connection-id"]).toBe(pins[0]);
    } finally {
      releaseDiscovery.resolve();
      firstPinAction.resolve("continue");
      releaseOneSessionGet.resolve();
      releaseOtherSessionGets.resolve();
      releasePins.resolve();
      try {
        await page?.unrouteAll({ behavior: "wait" });
      } finally {
        try {
          await browser.closeBrowser();
        } finally {
          if (graphCreated) {
            const result = await apiCall.removeGraph(graphName);
            expect(result.status).toBe(200);
          }
        }
      }
    }
  });

  test("@admin a held expansion cannot overwrite another tab or cancel its restore", async () => {
    test.setTimeout(90000);
    const graphName = getRandomString("expand-owner");
    const tabName = getRandomString("expand-target");
    const reached = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    try {
      const graph = await browser.createNewPage(GraphPage, urls.graphUrl);
      const page = await browser.getPage();
      await browser.setPageToFullScreen();
      await page.getByTestId("graphInfoToggle").waitFor();
      await graph.addGraph(graphName);
      await graph.insertQuery("CREATE (a:ExpandOwner {name:'a'})-[:REL]->(b:ExpandOwner {name:'b'}), (c:ExpandOwner {name:'c'}) RETURN a");
      await graph.clickRunQuery();
      const canvas = page.locator("falkordb-canvas");
      await expect.poll(() => canvas.evaluate(element => (element as FalkorDBCanvas).getGraphData().nodes.length)).toBe(1);
      await graph.addStripTab();
      await graph.renameStripTab("New tab", tabName);
      await graph.selectGraphByName(graphName);
      await graph.insertQuery("MATCH (n:ExpandOwner) RETURN n");
      await graph.clickRunQuery();
      await expect.poll(() => canvas.evaluate(element => (element as FalkorDBCanvas).getGraphData().nodes.length)).toBe(3);
      await graph.selectStripTab(graphName);
      await expect.poll(() => canvas.evaluate(element => (element as FalkorDBCanvas).getGraphData().nodes.length)).toBe(1);
      await page.route(`**/api/graph/${graphName}/*`, async route => {
        if (route.request().method() === "GET" && /\/\d+$/.test(new URL(route.request().url()).pathname)) {
          reached.resolve();
          await release.promise;
        }
        await route.continue();
      });
      // Await the real async React handler, not just delivery of its network response.
      const doubleClickFirstNode = () => canvas.evaluate(async element => {
        const c = element as FalkorDBCanvas;
        const config: ForceGraphConfig = Reflect.get(c, "config");
        const click = config.eventHandlers?.onNodeClick;
        if (!click) throw new Error("Missing node click handler");
        const node = c.getGraphData().nodes[0];
        await click(node, new MouseEvent("click"));
        await click(node, new MouseEvent("click"));
      });
      const expanded = doubleClickFirstNode();
      await reached.promise;
      await graph.selectStripTab(tabName);
      await expect.poll(() => canvas.evaluate(element => (element as FalkorDBCanvas).getGraphData().nodes.length)).toBe(3);
      const before = await canvas.evaluate(element => (element as FalkorDBCanvas).getData());
      release.resolve();
      await expanded;
      expect(await canvas.evaluate(element => (element as FalkorDBCanvas).getData())).toEqual(before);
      await graph.selectStripTab(graphName);
      await expect.poll(() => canvas.evaluate(element => (element as FalkorDBCanvas).getGraphData().nodes.length)).toBe(1);
      // The discarded expansion must not leave the node marked expanded: retrying fetches its neighbour.
      await page.unroute(`**/api/graph/${graphName}/*`);
      await doubleClickFirstNode();
      await expect.poll(() => canvas.evaluate(element => (element as FalkorDBCanvas).getGraphData().nodes.length)).toBe(2);
      await graph.selectStripTab(tabName);
      await expect.poll(() => canvas.evaluate(element => (element as FalkorDBCanvas).getGraphData().nodes.length)).toBe(3);
    } finally {
      release.resolve();
      await apiCall.removeGraph(graphName);
    }
  });

  for (const returnToOwner of ["away", "returned", "restoring"] as const) {
  test(`@admin a held create reconciles its owning tab while ${returnToOwner}`, async () => {
    test.setTimeout(90000);
    const graphName = getRandomString("create-owner");
    const tabName = getRandomString("create-target");
    const reached = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    try {
      const graph = await browser.createNewPage(GraphPage, urls.graphUrl);
      const page = await browser.getPage();
      await browser.setPageToFullScreen();
      await page.getByTestId("graphInfoToggle").waitFor();
      await graph.addGraph(graphName);
      await graph.insertQuery("CREATE (a:CreateOwner {name:'a'}), (b:CreateOwner {name:'b'}), (c:CreateOwner {name:'c'}) RETURN a,b,c");
      await graph.clickRunQuery();
      const canvas = page.locator("falkordb-canvas");
      await expect.poll(() => canvas.evaluate(element => (element as FalkorDBCanvas).getGraphData().nodes.length)).toBe(3);
      await graph.addStripTab();
      await graph.renameStripTab("New tab", tabName);
      await graph.selectGraphByName(graphName);
      await graph.insertQuery("MATCH (n:CreateOwner) RETURN n LIMIT 1");
      await graph.clickRunQuery();
      await expect.poll(() => canvas.evaluate(element => (element as FalkorDBCanvas).getGraphData().nodes.length)).toBe(1);
      await graph.selectStripTab(graphName);
      await expect.poll(() => canvas.evaluate(element => (element as FalkorDBCanvas).getGraphData().nodes.length)).toBe(3);
      await page.route(`**/api/graph/${graphName}/*`, async route => {
        if (route.request().method() === "POST") {
          reached.resolve();
          await release.promise;
        }
        await route.continue();
      });
      await graph.clickElementCanvasAddNode();
      await page.getByRole("button", { name: "Add a new node to the graph", exact: true }).click();
      await reached.promise;
      await graph.selectStripTab(tabName);
      await expect.poll(() => canvas.evaluate(element => (element as FalkorDBCanvas).getGraphData().nodes.length)).toBe(1);
      const before = await canvas.evaluate(element => (element as FalkorDBCanvas).getData());
      if (returnToOwner === "restoring") {
        await graph.clickDimensionControl("3d");
        await expect.poll(() => graph.getCanvasDimension(), { timeout: 30000 }).toBe("3d");
        await canvas.evaluate(element => {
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
      }
      if (returnToOwner !== "away") {
        await graph.selectStripTab(graphName);
        if (returnToOwner === "restoring") await expect(canvas).toHaveAttribute("data-restore-waiting", "true");
        else await expect.poll(() => canvas.evaluate(element => (element as FalkorDBCanvas).getGraphData().nodes.length)).toBe(3);
      }
      release.resolve();
      await expect(page.getByTestId("toast").filter({ hasText: "Node created" })).toBeVisible();
      if (returnToOwner === "away") {
        expect(await canvas.evaluate(element => (element as FalkorDBCanvas).getData())).toEqual(before);
        await graph.selectStripTab(graphName);
      } else if (returnToOwner === "restoring") {
        await canvas.dispatchEvent("release-restore");
      }
      await expect.poll(() => canvas.evaluate(element => (element as FalkorDBCanvas).getGraphData().nodes.length)).toBe(4);
    } finally {
      release.resolve();
      await apiCall.removeGraph(graphName);
    }
  });
  }

  test("@admin a held create cannot overwrite another graph after the page remounts", async () => {
    test.setTimeout(90000);
    const graphName = getRandomString("create-remount");
    const otherGraph = getRandomString("create-remount-other");
    const reached = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    try {
      await apiCall.runQuery(otherGraph, "CREATE (:RemountOther {name:'x'}), (:RemountOther {name:'y'})");
      const graph = await browser.createNewPage(GraphPage, urls.graphUrl);
      const page = await browser.getPage();
      const header = new HeaderComponent(page);
      await browser.setPageToFullScreen();
      await page.getByTestId("graphInfoToggle").waitFor();
      await graph.addGraph(graphName);
      await graph.insertQuery("CREATE (a:RemountOwner {name:'a'}) RETURN a");
      await graph.clickRunQuery();
      const canvas = page.locator("falkordb-canvas");
      await expect.poll(() => nodeCount(canvas)).toBe(1);
      await page.route(`**/api/graph/${graphName}/*`, async route => {
        if (route.request().method() === "POST") {
          reached.resolve();
          await release.promise;
        }
        await route.continue();
      });
      await graph.clickElementCanvasAddNode();
      await page.getByRole("button", { name: "Add a new node to the graph", exact: true }).click();
      await reached.promise;
      // Client-side navigation unmounts the page while the providers keep its graph and tab.
      await header.clickOnSettingsBtn();
      await header.clickOnGraphsButton();
      await graph.selectGraphByName(otherGraph);
      await graph.insertQuery("MATCH (n:RemountOther) RETURN n");
      await graph.clickRunQuery();
      await expect.poll(() => nodeCount(canvas)).toBe(2);
      const before = await canvas.evaluate(element => (element as FalkorDBCanvas).getData());
      release.resolve();
      await expect(page.getByTestId("toast").filter({ hasText: "Node created" })).toBeVisible();
      expect(await canvas.evaluate(element => (element as FalkorDBCanvas).getData())).toEqual(before);
      // The server still created the node in the graph the unmounted page owned.
      await expect.poll(async () => {
        const result = await apiCall.runQuery(graphName, "MATCH (n) RETURN count(n) AS c");
        return Number(result.data[0].c);
      }).toBe(2);
    } finally {
      release.resolve();
      await apiCall.removeGraph(graphName);
      await apiCall.removeGraph(otherGraph);
    }
  });

  test("@admin node clicks wait until a delayed tab restore owns the canvas", async () => {
    test.setTimeout(90000);
    const graphName = getRandomString("click-owner");
    const tabName = getRandomString("click-target");
    try {
      const graph = await browser.createNewPage(GraphPage, urls.graphUrl);
      const page = await browser.getPage();
      await browser.setPageToFullScreen();
      await page.getByTestId("graphInfoToggle").waitFor();
      await graph.addGraph(graphName);
      await graph.insertQuery("CREATE (a:ClickOwner {name:'a'})-[:REL]->(b:ClickOwner {name:'b'}), (c:ClickOwner {name:'c'}) RETURN a");
      await graph.clickRunQuery();
      const canvas = page.locator("falkordb-canvas");
      await expect.poll(() => nodeCount(canvas)).toBe(1);
      await doubleClickNode(canvas, "a");
      await expect.poll(() => nodeCount(canvas)).toBe(2);
      await graph.addStripTab();
      await graph.renameStripTab("New tab", tabName);
      await graph.selectGraphByName(graphName);
      await graph.insertQuery("MATCH (n:ClickOwner) RETURN n");
      await graph.clickRunQuery();
      await expect.poll(() => nodeCount(canvas)).toBe(3);
      await graph.clickDimensionControl("3d");
      await expect.poll(() => graph.getCanvasDimension(), { timeout: 30000 }).toBe("3d");
      await canvas.evaluate(element => {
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
      await expect(canvas).toHaveAttribute("data-restore-waiting", "true");
      // The canvas still shows the outgoing tab's "a"; it must not collapse the incoming, expanded "a".
      await doubleClickNode(canvas, "a");
      await canvas.dispatchEvent("release-restore");
      await expect.poll(() => graph.getCanvasDimension()).toBe("2d");
      await expect.poll(() => nodeCount(canvas)).toBe(2);
      await doubleClickNode(canvas, "a");
      await expect.poll(() => nodeCount(canvas)).toBe(1);
    } finally {
      await apiCall.removeGraph(graphName);
    }
  });

  test("@admin a failed expansion fetch lets the next double-click retry", async () => {
    test.setTimeout(90000);
    const graphName = getRandomString("expand-retry");
    const nodeFetch = `**/api/graph/${graphName}/*`;
    try {
      const graph = await browser.createNewPage(GraphPage, urls.graphUrl);
      const page = await browser.getPage();
      await browser.setPageToFullScreen();
      await page.getByTestId("graphInfoToggle").waitFor();
      await graph.addGraph(graphName);
      await graph.insertQuery("CREATE (a:ExpandRetry {name:'a'})-[:REL]->(b:ExpandRetry {name:'b'}) RETURN a");
      await graph.clickRunQuery();
      const canvas = page.locator("falkordb-canvas");
      await expect.poll(() => nodeCount(canvas)).toBe(1);
      let abortedFetches = 0;
      await page.route(nodeFetch, async route => {
        if (route.request().method() === "GET" && /\/\d+$/.test(new URL(route.request().url()).pathname)) {
          abortedFetches += 1;
          await route.abort();
        } else await route.continue();
      });
      await expect(doubleClickNode(canvas, "a")).rejects.toThrow();
      expect(abortedFetches).toBe(1);
      await page.unroute(nodeFetch);
      await doubleClickNode(canvas, "a");
      await expect.poll(() => nodeCount(canvas)).toBe(2);
    } finally {
      await apiCall.removeGraph(graphName);
    }
  });

  test("@admin a successful create is still reported when its canvas repaint is refused", async () => {
    test.setTimeout(90000);
    const graphName = getRandomString("create-refused-paint");
    try {
      const graph = await browser.createNewPage(GraphPage, urls.graphUrl);
      const page = await browser.getPage();
      await browser.setPageToFullScreen();
      await page.getByTestId("graphInfoToggle").waitFor();
      await graph.addGraph(graphName);
      await graph.insertQuery("CREATE (a:CreateOwner {name:'a'}) RETURN a");
      await graph.clickRunQuery();
      const canvas = page.locator("falkordb-canvas");
      await expect.poll(() => canvas.evaluate(element => (element as FalkorDBCanvas).getGraphData().nodes.length)).toBe(1);
      await canvas.evaluate(element => {
        const c = element as FalkorDBCanvas;
        const setDimension = c.setDimension.bind(c);
        let refused = false;
        c.setDimension = async dimension => {
          if (dimension === "2d" && !refused) {
            refused = true;
            element.setAttribute("data-repaint-refused", "true");
            throw new Error("Intentional renderer fallback failure");
          }
          await setDimension(dimension);
        };
      });
      await graph.clickElementCanvasAddNode();
      await page.getByRole("button", { name: "Add a new node to the graph", exact: true }).click();
      await expect(page.getByTestId("toast-destructive")).toContainText("Node created; repaint skipped");
      await expect(page.getByTestId("toast-destructive")).toContainText("The canvas repaint was skipped");
      await expect(canvas).toHaveAttribute("data-repaint-refused", "true");
      await graph.insertQuery("MATCH (n) RETURN n");
      await graph.clickRunQuery();
      await expect.poll(() => canvas.evaluate(element => (element as FalkorDBCanvas).getGraphData().nodes.length)).toBe(2);
    } finally {
      await apiCall.removeGraph(graphName);
    }
  });

  test("@admin a successful delete is still reported when its canvas repaint is refused", async () => {
    test.setTimeout(90000);
    const graphName = getRandomString("delete-refused-paint");
    try {
      const graph = await browser.createNewPage(GraphPage, urls.graphUrl);
      const page = await browser.getPage();
      await browser.setPageToFullScreen();
      await page.getByTestId("graphInfoToggle").waitFor();
      await graph.addGraph(graphName);
      await graph.insertQuery("CREATE (a:DeleteOwner {name:'delete-me'}), (b:DeleteOwner {name:'keep-me'}) RETURN a,b");
      await graph.clickRunQuery();
      await graph.searchElementInCanvas("delete-me");
      const canvas = page.locator("falkordb-canvas");
      await canvas.evaluate(element => {
        const c = element as FalkorDBCanvas;
        const setDimension = c.setDimension.bind(c);
        let refused = false;
        c.setDimension = async dimension => {
          if (dimension === "2d" && !refused) {
            refused = true;
            element.setAttribute("data-repaint-refused", "true");
            throw new Error("Intentional renderer fallback failure");
          }
          await setDimension(dimension);
        };
      });
      await graph.clickDeleteElement();
      await graph.clickDeleteElementConfirm();
      await expect(page.getByTestId("toast-destructive")).toContainText("Deleted; repaint skipped");
      await expect(page.getByTestId("toast-destructive")).toContainText("The canvas repaint was skipped");
      await expect(canvas).toHaveAttribute("data-repaint-refused", "true");
      await graph.insertQuery("MATCH (n) RETURN n");
      await graph.clickRunQuery();
      await expect.poll(() => canvas.evaluate(element => (element as FalkorDBCanvas).getGraphData().nodes.map(node => node.data.name))).toEqual(["keep-me"]);
    } finally {
      await apiCall.removeGraph(graphName);
    }
  });

  for (const preserved of ["pending write", "graph canvas", "schema canvas"] as const) {
  const pendingWrite = preserved === "pending write";
  test(`@admin connection rollback ${pendingWrite ? "discards a pending write" : `renews the preserved ${preserved}`}`, async () => {
    test.setTimeout(90000);
    const graphName = getRandomString("canvas-connection-owner");
    const graph = await browser.createNewPage(SchemaView);
    const page = await browser.getPage();
    const switching = Promise.withResolvers<Route>();
    let pendingSwitch: Route | undefined;
    await page.route("**/api/connections", async route => {
      const response = await route.fetch();
      const payload: { connections: SessionConnection[] } = await response.json();
      const original = payload.connections[0];
      if (!original) throw new Error("Missing active test connection");
      await route.fulfill({ json: { connections: [...payload.connections, { ...original, id: "pending-test-switch" }] } });
    });
    await browser.navigateTo(urls.graphUrl);
    try {
      await graph.addGraph(graphName);
      await graph.insertQuery("CREATE (a:PendingConnection {id: 1})-[:REL]->(c:PendingConnection {id: 3}), (b:PendingConnection {id: 2}) RETURN a,b");
      await graph.clickRunQuery();
      await graph.clickDimensionControl("3d");
      await expect.poll(() => graph.getCanvasDimension(), { timeout: 30000 }).toBe("3d");
      const canvas = page.getByTestId("graphCanvasWrapper").locator("falkordb-canvas");
      if (pendingWrite) {
      await canvas.evaluate(element => {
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
      await graph.clickDimensionControl("2d");
      await graph.insertQuery("UNWIND range(1, 15) AS i CREATE (n:PendingConnection {id: i}) RETURN n");
      await graph.clickRunQuery();
      await expect(canvas).toHaveAttribute("data-restore-waiting", "true");
      }
      if (preserved === "schema canvas") {
        await graph.clickSchemaTab();
        await expect.poll(() => graph.getSchemaLabels()).toEqual(["PendingConnection"]);
        await graph.waitForSchemaToSettle();
      }
      await page.route("**/api/auth/session", async route => {
        if (route.request().method() === "POST") switching.resolve(route);
        else await route.continue();
      });
      await page.getByTestId("connections-dropdown-trigger").click();
      await page.getByTestId("connection-item-pending-test-switch").click();
      pendingSwitch = await switching.promise;
      if (pendingWrite) {
        await canvas.dispatchEvent("release-restore");
        await expect.poll(() => graph.getCanvasDimension()).toBe("2d");
      }
      await pendingSwitch.fulfill({ status: 500, json: { message: "Intentional test rollback" } });
      pendingSwitch = undefined;
      await expect(page.getByTestId("toast-destructive").filter({ hasText: "Failed to switch connection" })).toBeVisible();
      if (preserved === "schema canvas") {
        // Leaving the view snapshots its camera only if the rollback renewed the schema canvas too.
        await graph.setSchemaViewport({ zoom: 1.75, centerX: 123, centerY: -87 });
        await graph.clickGraphTab();
        await expect.poll(() => canvas.evaluate(element => (element as FalkorDBCanvas).getGraphData().nodes.length)).toBe(2);
        await graph.clickSchemaTab();
        await expect.poll(async () => {
          const viewport = await graph.getSchemaViewport();
          return !!viewport && Math.abs(viewport.zoom - 1.75) < 0.05
            && Math.abs(viewport.centerX - 123) < 1 && Math.abs(viewport.centerY + 87) < 1;
        }).toBe(true);
      } else {
        expect(await canvas.evaluate(element => (element as FalkorDBCanvas).getGraphData().nodes.length)).toBe(2);
      }
      if (preserved === "graph canvas") {
        await canvas.evaluate(async element => {
          const c = element as FalkorDBCanvas;
          const config: ForceGraphConfig = Reflect.get(c, "config");
          const click = config.eventHandlers?.onNodeClick;
          if (!click) throw new Error("Missing node click handler");
          const node = c.getGraphData().nodes.find(n => n.data.id === 1);
          if (!node) throw new Error("Missing expansion node");
          await click(node, new MouseEvent("click"));
          await click(node, new MouseEvent("click"));
        });
        await expect.poll(() => canvas.evaluate(element => (element as FalkorDBCanvas).getGraphData().nodes.length)).toBe(3);
      }
    } finally {
      await pendingSwitch?.fulfill({ status: 500, json: { message: "Intentional test rollback" } });
      await apiCall.removeGraph(graphName);
    }
  });
  }

  test("@admin a deletion updates the replacement canvas after a responsive remount", async () => {
    test.setTimeout(90000);
    const graphName = getRandomString("delete-remount");
    let releaseDelete: () => void = () => {};
    const heldDelete = new Promise<void>(resolve => { releaseDelete = resolve; });
    const reachedDelete = Promise.withResolvers<void>();
    try {
      const graph = await browser.createNewPage(GraphPage, urls.graphUrl);
      const page = await browser.getPage();
      await browser.setPageToFullScreen();
      await graph.addGraph(graphName);
      await graph.insertQuery("CREATE (a:DeleteRace {name:'delete-me'}), (b:DeleteRace {name:'keep-me'}) RETURN a,b");
      await graph.clickRunQuery();
      await graph.searchElementInCanvas("delete-me");
      const canvas = page.locator("falkordb-canvas");
      const original = await canvas.elementHandle();
      await page.route(`**/api/graph/${graphName}/*`, async route => {
        if (route.request().method() === "DELETE") {
          reachedDelete.resolve();
          await heldDelete;
        }
        await route.continue();
      });
      await graph.clickDeleteElement();
      await graph.clickDeleteElementConfirm();
      await reachedDelete.promise;
      await page.setViewportSize({ width: 900, height: 1000 });
      await expect.poll(() => canvas.evaluate((element, old) => element !== old, original)).toBe(true);
      await expect.poll(() => canvas.evaluate(element => (element as FalkorDBCanvas).getGraphData().nodes.length)).toBe(2);
      releaseDelete();
      await expect.poll(() => canvas.evaluate(element => (element as FalkorDBCanvas).getGraphData().nodes.length), { timeout: 15000 }).toBe(1);
      await expect(page.getByTestId("toast")).toContainText("deleted");
    } finally {
      releaseDelete();
      await apiCall.removeGraph(graphName);
    }
  });

  for (const switchOwner of ["graph", "tab", "returned-tab"] as const) {
    test(`@admin a pending deletion cannot overwrite a different ${switchOwner}`, async () => {
      test.setTimeout(90000);
      const graphA = getRandomString("delete-owner-a");
      const graphB = getRandomString("delete-owner-b");
      const tabName = getRandomString("delete-owner-tab");
      let releaseDelete: () => void = () => {};
      const heldDelete = new Promise<void>(resolve => { releaseDelete = resolve; });
      const reachedDelete = Promise.withResolvers<void>();
      try {
        const graph = await browser.createNewPage(GraphPage, urls.graphUrl);
        const page = await browser.getPage();
        await browser.setPageToFullScreen();
        await graph.addGraph(graphA);
        await graph.insertQuery("CREATE (a:DeleteOwner {name:'delete-me'}), (b:DeleteOwner {name:'keep-me'}), (c:DeleteOwner {name:'third'}) RETURN a,b");
        await graph.clickRunQuery();
        await graph.searchElementInCanvas("delete-me");
        await page.route(`**/api/graph/${graphA}/*`, async route => {
          if (route.request().method() === "DELETE") {
            reachedDelete.resolve();
            await heldDelete;
          }
          await route.continue();
        });
        await graph.clickDeleteElement();
        await graph.clickDeleteElementConfirm();
        await reachedDelete.promise;
        await graph.clickDeleteElementCancel();

        if (switchOwner !== "graph") {
          await graph.addStripTab();
          await graph.renameStripTab("New tab", tabName);
          await graph.selectGraphByName(graphA);
          await graph.insertQuery("MATCH (n:DeleteOwner) RETURN n");
        } else {
          await graph.addGraph(graphB);
          await graph.insertQuery("CREATE (a:OtherOwner {name:'a'}), (b:OtherOwner {name:'b'}), (c:OtherOwner {name:'c'}) RETURN a,b,c");
        }
        await graph.clickRunQuery();
        const canvas = page.locator("falkordb-canvas");
        await expect.poll(() => canvas.evaluate(element => (element as FalkorDBCanvas).getGraphData().nodes.length)).toBe(3);
        const before = await canvas.evaluate(element => (element as FalkorDBCanvas).getGraphData().nodes.map(node => node.data));
        if (switchOwner === "returned-tab") {
          await graph.selectStripTab(graphA);
          await expect.poll(() => canvas.evaluate(element => (element as FalkorDBCanvas).getGraphData().nodes.length)).toBe(2);
        }
        const deleted = page.waitForResponse(response => response.request().method() === "DELETE"
          && response.url().includes(`/api/graph/${graphA}/`));
        releaseDelete();
        expect((await deleted).ok()).toBe(true);
        await expect(page.getByTestId("toast").filter({ hasText: "deleted" })).toBeVisible();
        if (switchOwner !== "returned-tab") expect(await canvas.evaluate(element => (element as FalkorDBCanvas).getGraphData().nodes.map(node => node.data))).toEqual(before);
        if (switchOwner === "tab") await graph.selectStripTab(graphA);
        else if (switchOwner === "returned-tab") await expect.poll(() => canvas.evaluate(element => (element as FalkorDBCanvas).getGraphData().nodes.length)).toBe(1);
        else await graph.selectGraphByName(graphA);
        await expect.poll(() => canvas.evaluate(element => (element as FalkorDBCanvas).getGraphData().nodes.some(node => node.data.name === "delete-me"))).toBe(false);
      } finally {
        releaseDelete();
        await apiCall.removeGraph(graphA);
        if (switchOwner === "graph") await apiCall.removeGraph(graphB);
      }
    });
  }

  test(`@admin a query held in-flight is discarded after switching graph (no stale apply)`, async () => {
    const graphA = getRandomString("raceA");
    const graphB = getRandomString("raceB");

    try {
      // Distinct node counts so a stale apply is detectable: A=3, B=1.
      await apiCall.addGraph(graphA);
      await apiCall.runQuery(graphA, "CREATE (:N), (:N), (:N)");
      await apiCall.addGraph(graphB);
      await apiCall.runQuery(graphB, "CREATE (:N)");

      const graph = await browser.createNewPage(GraphPage, urls.graphUrl);
      const page = await browser.getPage();

      // Hold graph A's runQuery at its /explain step — a regular fetch (reliably
      // interceptable, unlike the SSE query). At that point A's result has NOT
      // been applied yet, so A is genuinely in-flight when we switch to B.
      let releaseA: () => void = () => { };
      const heldA = new Promise<void>((resolve) => { releaseA = resolve; });
      const holdPattern = `**/api/graph/${graphA}/explain**`;
      await page.route(holdPattern, async (route) => {
        await heldA;
        // The page may be tearing down by the time we release — ignore that.
        await route.continue().catch(() => undefined);
      });

      // Select A (no auto-run), then fire a query and let it block at /explain.
      await graph.selectGraphByName(graphA);
      await graph.insertQuery("MATCH (n) RETURN n");
      await graph.clickEditorRun(); // fire-and-forget — the result is held at /explain
      // Wait until A's runQuery has actually reached (and is paused at) /explain.
      await page.waitForRequest(holdPattern, { timeout: 30000 });

      // Switch to B while A is still in-flight — B's node count (1) loads.
      await graph.selectGraphByName(graphB);
      expect(await graph.getNodesCount()).toBe("1");

      // Release A's stale (3-node) result; the guard must discard it rather than
      // apply it over B.
      const responsePromise = page.waitForResponse((response) => response.url().includes(`/api/graph/${graphA}/explain`));
      releaseA();
      await responsePromise;
      // Small buffer to allow client-side state update scheduling.
      await page.waitForTimeout(200);

      // Still B's data — A's stale result was NOT applied.
      expect(await graph.getNodesCount()).toBe("1");
      await page.unroute(holdPattern).catch(() => undefined);
    } finally {
      await apiCall.removeGraph(graphA).catch(() => undefined);
      await apiCall.removeGraph(graphB).catch(() => undefined);
    }
  });
});
