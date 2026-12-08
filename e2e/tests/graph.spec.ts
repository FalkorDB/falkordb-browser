/* eslint-disable no-restricted-syntax */
/* eslint-disable no-plusplus */
/* eslint-disable no-await-in-loop */
import { expect, test } from "../infra/coverage";
import fs from "fs";
import {
  getRandomString,
  getQueryRequestParam,
  DEFAULT_CREATE_QUERY,
  CREATE_QUERY,
} from "../infra/utils";
import BrowserWrapper from "../infra/ui/browserWrapper";
import ApiCalls from "../logic/api/apiCalls";
import GraphPage from "../logic/POM/graphPage";
import urls from "../config/urls.json";
import queryData from "../config/queries.json";

test.describe("Graph Tests", () => {
  let browser: BrowserWrapper;
  let apiCall: ApiCalls;

  test.beforeEach(async () => {
    browser = new BrowserWrapper();
    apiCall = new ApiCalls();
  });

  test.afterEach(async () => {
    await browser.closeBrowser();
  });

  test("@admin rejected graph creation keeps its name and allows a successful retry", async () => {
    const graphName = getRandomString("createRetry");
    const graph = await browser.createNewPage(GraphPage, urls.graphUrl);
    const page = await browser.getPage();
    let attempts = 0;
    await page.route(`**/api/graph/${graphName}`, async (route) => {
      if (route.request().method() !== "POST") {
        await route.continue();
        return;
      }
      attempts += 1;
      if (attempts === 1) {
        await route.fulfill({ status: 400, json: { message: "Invalid graph name: retry this operation" } });
      } else {
        await route.continue();
      }
    });
    try {
      await graph.clickCreateGraph();
      await graph.fillCreateGraphInput(graphName);
      await graph.clickConfirmCreateGraph();
      await expect(page.getByText("Invalid graph name: retry this operation", { exact: true })).toBeVisible();
      await expect(graph.insertInput).toHaveValue(graphName);
      await expect(graph.createConfirm).toBeEnabled();
      await expect(page.getByText("Graph created successfully", { exact: true })).toHaveCount(0);
      await graph.clickConfirmCreateGraph();
      await expect(graph.insertInput).toBeHidden();
      await expect.poll(() => graph.getSelectedGraphName()).toBe(graphName);
      await expect(page.getByText("Graph created successfully", { exact: true })).toBeVisible();
      expect(attempts).toBe(2);
      expect((await apiCall.getGraphs()).opts).toContain(graphName);
    } finally {
      try {
        await browser.closeBrowser();
      } finally {
        await apiCall.removeGraph(graphName, "admin");
      }
    }
  });

  test("@admin rejected graph deletion preserves the graph until retry succeeds", async () => {
    const graphName = getRandomString("deleteRetry");
    await apiCall.addGraph(graphName);
    try {
      const graph = await browser.createNewPage(GraphPage, urls.graphUrl);
      const page = await browser.getPage();
      let attempts = 0;
      await page.route(`**/api/graph/${graphName}`, async (route) => {
        if (route.request().method() !== "DELETE") {
          await route.continue();
          return;
        }
        attempts += 1;
        if (attempts === 1) {
          await route.fulfill({ status: 400, json: { message: "Invalid input: deletion rejected" } });
        } else {
          await route.continue();
        }
      });
      await graph.clickSelect();
      await graph.clickManage();
      await graph.clickTableCheckboxByName(graphName);
      await graph.clickDelete();
      await graph.clickDeleteConfirm();
      await expect(graph.deleteConfirm).toBeHidden();
      await expect(page.getByText("Invalid input: deletion rejected", { exact: true })).toBeVisible();
      expect((await apiCall.getGraphs()).opts).toContain(graphName);
      await expect(page.getByText("Graph(s) deleted successfully", { exact: true })).toHaveCount(0);
      await expect(graph.tableCheckboxByName(graphName)).not.toBeChecked();
      await graph.clickTableCheckboxByName(graphName);
      await graph.clickDelete();
      await graph.clickDeleteConfirm();
      await expect(graph.deleteConfirm).toBeHidden();
      await expect(page.getByText("Graph(s) deleted successfully", { exact: true })).toBeVisible();
      await expect.poll(async () => (await apiCall.getGraphs()).opts).not.toContain(graphName);
      expect(attempts).toBe(2);
    } finally {
      try {
        await browser.closeBrowser();
      } finally {
        await apiCall.removeGraph(graphName, "admin");
      }
    }
  });

  test(`@admin Add graph via API -> verify graph exists via UI`, async () => {
    const graphName = getRandomString("graph");
    await apiCall.addGraph(graphName);
    const graph = await browser.createNewPage(GraphPage, urls.graphUrl);
    expect(await graph.verifyGraphExists(graphName)).toBe(true);
    await apiCall.removeGraph(graphName);
  });

  test(`@admin selectGraphByName copes with the opening refresh auto-selecting the only graph`, async () => {
    const graphName = getRandomString("autoSelect");
    const otherName = getRandomString("autoSelect");
    try {
      await apiCall.addGraph(graphName);
      await apiCall.addGraph(otherName);
      const graph = await browser.createNewPage(GraphPage, urls.graphUrl);
      const page = await browser.getPage();
      // Two graphs are listed at load, so nothing is auto-selected yet.
      await expect(graph.select("Graph")).toBeEnabled();
      // The refresh made by opening the list then sees only ours, as when parallel tests drop theirs.
      await page.route("**/api/graph", (route) => (route.request().method() === "GET"
        ? route.fulfill({ json: { opts: [graphName] } })
        : route.continue()));
      await graph.selectGraphByName(graphName);
      await expect(graph.select("Graph")).toHaveText(graphName);
      await expect(graph.search()).toBeHidden();
      // A refresh that selected the target while the list stays open: the helper closes it.
      await graph.clickSelect();
      await expect(graph.search()).toBeVisible();
      await graph.selectGraphByName(graphName);
      await expect(graph.select("Graph")).toHaveText(graphName);
      await expect(graph.search()).toBeHidden();
    } finally {
      // Close first: the page polls the selected graph, which would re-create it.
      await browser.closeBrowser();
      await apiCall.removeGraph(graphName, "admin");
      await apiCall.removeGraph(otherName, "admin");
    }
  });

  test(`@admin Querying a graph whose name ends with a space targets that graph, not a trimmed one`, async () => {
    const trimmedName = getRandomString("trail");
    const graphName = `${trimmedName} `;
    const encodedName = encodeURIComponent(graphName);
    await apiCall.addGraph(encodedName);
    try {
      const graph = await browser.createNewPage(GraphPage, urls.graphUrl);
      await graph.selectGraphByName(graphName);
      await graph.insertQuery("CREATE (:Trail {name: 'x'})");
      await graph.clickRunQuery(false);
      await expect.poll(async () => {
        const response = await apiCall.runQuery(encodedName, "MATCH (n:Trail) RETURN count(n) AS c");
        return Number(response.data[0].c);
      }, { timeout: 15000 }).toBe(1);
      const { opts } = await apiCall.getGraphs("admin");
      expect(opts).toContain(graphName);
      expect(opts).not.toContain(trimmedName);
    } finally {
      await browser.closeBrowser();
      await apiCall.removeGraph(encodedName, "admin");
      if ((await apiCall.getGraphs("admin")).opts.includes(trimmedName)) {
        await apiCall.removeGraph(trimmedName, "admin");
      }
    }
  });

  test(`@admin Validate that the Manage Graphs toolbar and the Delete dialog stay on one row`, async () => {
    const graphName = getRandomString("graph");
    await apiCall.addGraph(graphName);
    try {
      const graph = await browser.createNewPage(GraphPage, urls.graphUrl);
      await graph.clickSelect();
      await graph.clickManage();

      // The wrapping the phone needs must not cost the desktop its single row:
      // here the search box sits beside the actions, not under them.
      const { panel, actions, search } = await graph.manageToolbarLayout();
      const row = [...actions, search];
      expect(new Set(row.map((box) => Math.round(box.y))).size).toBe(1);
      row.forEach((box) => {
        expect(box.x).toBeGreaterThanOrEqual(panel.x);
        expect(box.x + box.width).toBeLessThanOrEqual(panel.x + panel.width);
      });

      await graph.clickTableCheckboxByName(graphName);
      await graph.clickDelete();
      const { dialog, buttons } = await graph.deleteDialogLayout();
      expect(new Set(buttons.map((box) => Math.round(box.y))).size).toBe(1);
      buttons.forEach((box) => {
        expect(box.x).toBeGreaterThanOrEqual(dialog.x);
        expect(box.x + box.width).toBeLessThanOrEqual(dialog.x + dialog.width);
      });
      await graph.clickDeleteCancel();
    } finally {
      await apiCall.removeGraph(graphName);
    }
  });

  test(`@admin Validate that the graphs table hides the Status column when offload is unsupported`, async () => {
    const graphName = getRandomString("graph");
    await apiCall.addGraph(graphName);
    try {
      const graph = await browser.createNewPage(GraphPage, urls.graphUrl);
      await graph.clickSelect();
      await graph.clickManage();
      await expect(graph.manageTableHeader("Name")).toBeVisible();
      await expect(graph.manageTableHeader("Status")).toHaveCount(0);
    } finally {
      await apiCall.removeGraph(graphName);
    }
  });

  test(`@admin Opening the selector stays open when its refresh auto-selects the only remaining graph`, async () => {
    const graphNames = [getRandomString("autoSelectOpen"), getRandomString("autoSelectOpen")];
    try {
      // Two graphs at load, so nothing is auto-selected before the selector opens.
      await Promise.all(graphNames.map((name) => apiCall.addGraph(name)));
      const graph = await browser.createNewPage(GraphPage, urls.graphUrl);
      const page = await browser.getPage();
      expect(await graph.getSelectedGraphName()).toBe("Select Graph");

      // The server now reports a single graph (as when another client deleted
      // the rest), so the refresh made by opening the selector auto-selects it.
      await page.route("**/api/graph", async (route) => {
        if (route.request().method() !== "GET") {
          await route.continue();
          return;
        }
        await route.fulfill({ json: { opts: [graphNames[0]] } });
      });
      await graph.clickSelect();
      await expect.poll(() => graph.getSelectedGraphName()).toBe(graphNames[0]);
      await expect(graph.manage).toBeVisible();
      await graph.clickManage();
      await expect(graph.manageTableHeader("Name")).toBeVisible();
    } finally {
      // Close first: the open page polls the auto-selected graph and could re-create it.
      try {
        await browser.closeBrowser();
      } finally {
        await Promise.all(graphNames.map((name) => apiCall.removeGraph(name, "admin")));
      }
    }
  });

  test(`@admin Change the graphs order -> verify the select list is rendered in that order`, async () => {
    // A shared suffix so the list can be narrowed to these graphs regardless of
    // what else lives on the server.
    const suffix = getRandomString("order");
    // GRAPH.LIST carries no creation time and this browser sees all three at
    // once, so only the name orders are deterministic here.
    const names = [`a-${suffix}`, `m-${suffix}`, `z-${suffix}`];
    try {
      await Promise.all(names.map((name) => apiCall.addGraph(name)));

      const graph = await browser.createNewPage(GraphPage, urls.graphUrl);

      await graph.setGraphsSortOrder("a-z");
      expect(await graph.getGraphNamesInList(suffix, names.length)).toEqual(names);

      await graph.setGraphsSortOrder("z-a");
      expect(await graph.getGraphNamesInList(suffix, names.length)).toEqual([...names].reverse());
    } finally {
      // `removeGraph` only sends the admin cookie when it is told to, and an
      // unauthenticated DELETE is refused with a body rather than a throw — so
      // without the role the cleanup silently leaves the graphs behind.
      await Promise.all(names.map((name) => apiCall.removeGraph(name, "admin")));
    }
  });

  test(`@admin Add graph via API -> remove graph via UI -> validate graph exists via API`, async () => {
    const graphName = getRandomString("graph");
    await apiCall.addGraph(graphName);
    const graph = await browser.createNewPage(GraphPage, urls.graphUrl);
    await graph.removeGraph(graphName);
    await graph.refreshPage();
    const response = await apiCall.getGraphs();
    expect(response.opts.includes(graphName)).toBe(false);
    await apiCall.removeGraph(graphName);
  });

  test(`@admin Remove graph via API -> count it via API -> validate graph stays removed`, async () => {
    // The Manage Graphs table counts each row lazily, so a count can reach the
    // server just after the row's graph was deleted; it must not recreate it.
    const graphName = getRandomString("graph");
    await apiCall.addGraph(graphName);
    try {
      await apiCall.removeGraph(graphName, "admin");
      await expect(apiCall.getGraphCount(graphName)).rejects.toThrow();
      expect((await apiCall.getGraphs("admin")).opts).not.toContain(graphName);
    } finally {
      if ((await apiCall.getGraphs("admin")).opts.includes(graphName)) {
        await apiCall.removeGraph(graphName, "admin");
      }
    }
  });

  test(`@admin Remove graph via API -> read its info via API -> validate graph stays removed`, async () => {
    // The editor and Graph Info panel fetch metadata per graph, so a request can
    // reach the server just after the graph was deleted; it must not recreate it.
    const graphName = getRandomString("graph");
    await apiCall.addGraph(graphName);
    try {
      await apiCall.removeGraph(graphName, "admin");
      for (const type of ["(function)", "(property key)", "(label)", "(relationship type)"] as const) {
        expect((await apiCall.getGraphInfo(graphName, type)).status).toBe(400);
      }
      expect((await apiCall.getGraphs("admin")).opts).not.toContain(graphName);
    } finally {
      if ((await apiCall.getGraphs("admin")).opts.includes(graphName)) {
        await apiCall.removeGraph(graphName, "admin");
      }
    }
  });

  test(`@admin Add graph via UI -> remove graph via API -> Verify graph removal in UI`, async () => {
    const graph = await browser.createNewPage(GraphPage, urls.graphUrl);
    const graphName1 = getRandomString("graph");
    const graphName2 = getRandomString("graph");
    await graph.addGraph(graphName1);
    await graph.addGraph(graphName2);
    await graph.refreshPage();
    await apiCall.removeGraph(graphName1);
    await graph.refreshPage();
    const response = await apiCall.getGraphs();
    expect(response.opts.includes(graphName1)).toBe(false);
    const graphExistsInUI = await graph.verifyGraphExists(graphName1, apiCall);
    expect(graphExistsInUI).toBe(false);
  });

  test(`@admin Create graph -> click the Export Data button -> verify the file has been successfully downloaded`, async () => {
    const graph = await browser.createNewPage(GraphPage, urls.graphUrl);
    const graphName = getRandomString("graph");
    await graph.addGraph(graphName);
    const download = await graph.exportGraphByName(graphName);
    const downloadPath = await download.path();
    expect(fs.existsSync(downloadPath)).toBe(true);
    await apiCall.removeGraph(graphName);
  });

  queryData.queries[0].failedQueries.forEach((query) => {
    test(`@admin Validate failure & error message when user runs an invalid queries: ${query.name}`, async () => {
      const graph = await browser.createNewPage(GraphPage, urls.graphUrl);
      const graphName = getRandomString('graph');
      await graph.addGraph(graphName);
      await graph.insertQuery(query.query);
      await graph.clickRunQuery(false);
      expect(await graph.getNotificationErrorToast()).toBe(true);
      await apiCall.removeGraph(graphName);
    });
  });

  test(`@admin Validate that modifying the graph name updates it correctly`, async () => {
    const graphName = getRandomString("graph");
    await apiCall.addGraph(graphName);
    const graph = await browser.createNewPage(GraphPage, urls.graphUrl);
    await browser.setPageToFullScreen();
    const newGraphName = getRandomString("graph");
    await graph.modifyGraphName(graphName, newGraphName);
    const response = await apiCall.getGraphs();
    expect(response.opts.includes(newGraphName)).toBeTruthy();
    await apiCall.removeGraph(newGraphName);
  });

  test(`@readonly Validate that the button for modifying a graph name is not visible for RO user`, async () => {
    const graphName = getRandomString("graph");
    await apiCall.addGraph(graphName);
    const graph = await browser.createNewPage(GraphPage, urls.graphUrl);
    await browser.setPageToFullScreen();
    expect(await graph.isModifyGraphNameButtonVisible(graphName)).toBeFalsy();
    await apiCall.removeGraph(graphName, "admin");
  });

  test(`@readwrite Validate that creating a graph with an existing name is prevented without a request`, async () => {
    const graphName = getRandomString("graph");
    await apiCall.addGraph(graphName);
    try {
      const graph = await browser.createNewPage(GraphPage, urls.graphUrl);
      const page = await browser.getPage();
      await browser.setPageToFullScreen();
      const writes: string[] = [];
      page.on("request", request => {
        if (request.method() === "POST" && new URL(request.url()).pathname === `/api/graph/${encodeURIComponent(graphName)}`) writes.push(request.url());
      });
      await graph.clickCreateGraph();
      await graph.fillCreateGraphInput(graphName);
      await graph.clickConfirmCreateGraph();
      await graph.expectGraphNameExistsError();
      await expect(graph.insertInput).toHaveValue(graphName);
      await graph.expectNoGraphCreatedToast();
      expect(writes).toEqual([]);
      const { opts } = await apiCall.getGraphs();
      expect(opts.filter(name => name === graphName)).toHaveLength(1);
    } finally {
      await apiCall.removeGraph(graphName);
    }
  });

  test(`@readwrite Validate that a blank graph name is rejected without creating a graph`, async () => {
    const backgroundGraph = getRandomString("backgroundQuery");
    try {
      await apiCall.addGraph(backgroundGraph);
      const graph = await browser.createNewPage(GraphPage, urls.graphUrl);
      const page = await browser.getPage();
      await browser.setPageToFullScreen();
      const writes: string[] = [];
      page.on("request", request => {
        if (request.method() === "POST"
          && /^\/api\/graph(?:\/[^/]*)?$/.test(new URL(request.url()).pathname)
          && getQueryRequestParam(request, "query") === null) writes.push(request.url());
      });
      const backgroundStatus = await page.evaluate(async (name) => {
        const response = await fetch(`/api/graph/${encodeURIComponent(name)}`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ query: "RETURN 1", timeout: 0 }),
        });
        return response.status;
      }, backgroundGraph);
      expect(backgroundStatus).toBe(200);
      await graph.clickCreateGraph();
      await graph.clickConfirmCreateGraph();
      await graph.expectEmptyGraphNameError();
      await expect(graph.insertInput).toBeVisible();
      await graph.dismissErrorToast();
      await graph.fillCreateGraphInput("   ");
      await graph.clickConfirmCreateGraph();
      await graph.expectEmptyGraphNameError();
      await expect(graph.insertInput).toBeVisible();
      await graph.expectNoGraphCreatedToast();
      expect((await apiCall.getGraphs()).opts).not.toContain("   ");
      expect(writes).toEqual([]);
    } finally {
      try {
        await browser.closeBrowser();
      } finally {
        // "   " exists only if the guard regressed; attempt both removals so one failure cannot leak the other.
        const removals = await Promise.allSettled([
          apiCall.removeGraph(encodeURIComponent("   ")),
          apiCall.removeGraph(backgroundGraph, "admin"),
        ]);
        const failed = removals.find((removal) => removal.status === "rejected");
        if (failed) throw failed.reason;
      }
    }
  });

  test(`@readwrite Validate that cancelling the create graph dialog clears the draft name`, async () => {
    const graphName = getRandomString("graph");
    try {
      const graph = await browser.createNewPage(GraphPage, urls.graphUrl);
      const page = await browser.getPage();
      await browser.setPageToFullScreen();
      const writes: string[] = [];
      page.on("request", request => {
        if (request.method() === "POST" && new URL(request.url()).pathname === `/api/graph/${encodeURIComponent(graphName)}`) writes.push(request.url());
      });
      await graph.clickCreateGraph();
      await graph.fillCreateGraphInput(graphName);
      await expect(graph.insertInput).toHaveValue(graphName);
      await graph.clickCreateCancel();
      await expect(graph.insertInput).toBeHidden();
      await graph.clickCreateGraph();
      await expect(graph.insertInput).toHaveValue("");
      expect(writes).toEqual([]);
      expect((await apiCall.getGraphs()).opts).not.toContain(graphName);
    } finally {
      await apiCall.removeGraph(graphName);
    }
  });

  test(`@admin Validate that modifying a graph name to an existing name is prevented`, async () => {
    const graphName1 = getRandomString("graph");
    await apiCall.addGraph(graphName1);
    const graphName2 = getRandomString("graph");
    await apiCall.addGraph(graphName2);
    const graph = await browser.createNewPage(GraphPage, urls.graphUrl);
    await browser.setPageToFullScreen();
    await graph.modifyGraphName(graphName2, graphName1);
    const graphs = await apiCall.getGraphs();
    expect(graphs.opts.includes(graphName1)).toBeTruthy();
    expect(graphs.opts.includes(graphName2)).toBeTruthy();
    await apiCall.removeGraph(graphName1);
    await apiCall.removeGraph(graphName2);
  });

  test(`@readwrite Validate that running multiple queries updates the node and edge count correctly`, async () => {
    const graphName = getRandomString('graph');
    await apiCall.addGraph(graphName);
    const graph = await browser.createNewPage(GraphPage, urls.graphUrl);
    await browser.setPageToFullScreen();
    await graph.selectGraphByName(graphName);
    await graph.insertQuery(DEFAULT_CREATE_QUERY);
    await graph.clickRunQuery();
    const nodes = await graph.getNodesCount();
    const edges = await graph.getEdgesCount();
    expect(parseInt(nodes ?? "0", 10)).toBe(20);
    expect(parseInt(edges ?? "0", 10)).toBe(10);
    await apiCall.removeGraph(graphName);
  });

  test(`@readwrite validate that deleting graph relation doesn't decreases node count`, async () => {
    const graphName = getRandomString("graph");
    await apiCall.addGraph(graphName);
    const graph = await browser.createNewPage(GraphPage, urls.graphUrl);
    await browser.setPageToFullScreen();
    await graph.selectGraphByName(graphName);
    await graph.insertQuery(CREATE_QUERY);
    await graph.clickRunQuery();
    const initCount = parseInt((await graph.getNodesCount()) ?? "", 10);
    await graph.deleteElementByName("knows");
    expect(parseInt((await graph.getNodesCount()) ?? "", 10)).toBe(initCount);
    await apiCall.removeGraph(graphName);
  });

  test(`@readwrite validate that deleting graph connected node decreases relation count by one`, async () => {
    const graphName = getRandomString("graph");
    await apiCall.addGraph(graphName);
    const graph = await browser.createNewPage(GraphPage, urls.graphUrl);
    await browser.setPageToFullScreen();
    await graph.selectGraphByName(graphName);
    await graph.insertQuery(CREATE_QUERY);
    await graph.clickRunQuery();
    const initEdgesCount = await graph.getEdgesCount();
    await graph.deleteElementByName("a");
    const edgesCount = await graph.getEdgesCount();
    expect(parseInt(edgesCount ?? "0", 10)).toBe(
      parseInt(initEdgesCount ?? "0", 10) - 1
    );
    await apiCall.removeGraph(graphName);
  });

  test(`@readwrite validate that deleting graph relation decreases relation count`, async () => {
    const graphName = getRandomString("graph");
    await apiCall.addGraph(graphName);
    const graph = await browser.createNewPage(GraphPage, urls.graphUrl);
    await browser.setPageToFullScreen();
    await graph.selectGraphByName(graphName);
    await graph.insertQuery(CREATE_QUERY);
    await graph.clickRunQuery();
    const initEdgesCount = await graph.getEdgesCount();
    await graph.deleteElementByName("knows");
    const edgesCount = await graph.getEdgesCount();
    expect(parseInt(edgesCount ?? "0", 10)).toBe(
      parseInt(initEdgesCount ?? "0", 10) - 1
    );
    await apiCall.removeGraph(graphName);
  });

  test(`@readwrite validate that deleting graph node decreases node count`, async () => {
    const graphName = getRandomString("graph");
    await apiCall.addGraph(graphName);
    const graph = await browser.createNewPage(GraphPage, urls.graphUrl);
    await browser.setPageToFullScreen();
    await graph.selectGraphByName(graphName);
    await graph.insertQuery(CREATE_QUERY);
    await graph.clickRunQuery();
    const initNodesCount = await graph.getNodesCount();
    await graph.deleteElementByName("a");
    const nodesCount = await graph.getNodesCount();
    expect(parseInt(nodesCount ?? "0", 10)).toBe(
      parseInt(initNodesCount ?? "0", 10) - 1
    );
    await apiCall.removeGraph(graphName);
  });

  test(`@readwrite validate deleting graph relation via the canvas panels`, async () => {
    const graphName = getRandomString("graph");
    await apiCall.addGraph(graphName);
    const graph = await browser.createNewPage(GraphPage, urls.graphUrl);
    await browser.setPageToFullScreen();
    await graph.selectGraphByName(graphName);
    await graph.insertQuery(CREATE_QUERY);
    await graph.clickRunQuery();
    const initEdgesCount = await graph.getEdgesCount();
    await graph.deleteElementByName("knows");
    const edgesCount = await graph.getEdgesCount();
    expect(parseInt(edgesCount ?? "0", 10)).toBe(
      parseInt(initEdgesCount ?? "0", 10) - 1
    );
    await apiCall.removeGraph(graphName);
  });

  test(`@readwrite validate when adding graph node updates the canvas labels`, async () => {
    const graphName = getRandomString("graph");
    await apiCall.addGraph(graphName);
    const graph = await browser.createNewPage(GraphPage, urls.graphUrl);
    await browser.setPageToFullScreen();
    await graph.selectGraphByName(graphName);
    await graph.insertQuery(CREATE_QUERY);
    await graph.clickRunQuery();
    expect(
      await graph.isVisibleLabelsButtonByName("Labels", "person1")
    ).toBeTruthy();
    await apiCall.removeGraph(graphName);
  });

  test(`@readwrite validate adding graph relation updates the canvas relationshipTypes`, async () => {
    const graphName = getRandomString("graph");
    await apiCall.addGraph(graphName);
    const graph = await browser.createNewPage(GraphPage, urls.graphUrl);
    await browser.setPageToFullScreen();
    await graph.selectGraphByName(graphName);
    await graph.insertQuery(CREATE_QUERY);
    await graph.clickRunQuery();
    expect(
      await graph.isVisibleLabelsButtonByName("Relationships", "KNOWS")
    ).toBeTruthy();
    await apiCall.removeGraph(graphName);
  });

  const invalidQueriesRO = [
    {
      query: "CREATE (n:Person { name: 'Alice' }) RETURN n",
      description: "create node query",
    },
    {
      query: "MATCH (n:Person { name: 'Alice' }) SET n.age = 30 RETURN n",
      description: "update node query",
    },
    {
      query: "MATCH (n:Person { name: 'Alice' }) DELETE n",
      description: "delete node query",
    },
    {
      query: "CREATE INDEX ON :Person(name)",
      description: "create index query",
    },
    {
      query: "MERGE (n:Person { name: 'Alice' }) RETURN n",
      description: "merge query that creates node",
    },
    {
      query: "UNWIND [1,2,3] AS x CREATE (:Number {value: x})",
      description: "unwind with create query",
    },
  ];

  invalidQueriesRO.forEach(({ query, description }) => {
    test(`@readonly Validate failure when RO user attempts to execute : ${description}`, async () => {
      const graphName = getRandomString('graph');
      await apiCall.addGraph(graphName);
      const graph = await browser.createNewPage(GraphPage, urls.graphUrl);
      await browser.setPageToFullScreen();
      await graph.selectGraphByName(graphName);
      await graph.insertQuery(query);
      await graph.clickRunQuery(false);
      expect(await graph.getNotificationErrorToast()).toBeTruthy();
      await apiCall.removeGraph(graphName, "admin");
    });
  });

  test(`@readonly Validate success when RO user attempts to execute ro-query`, async () => {
    const graphName = getRandomString("graph");
    await apiCall.addGraph(graphName);
    await apiCall.runQuery(graphName, CREATE_QUERY);
    const graph = await browser.createNewPage(GraphPage, urls.graphUrl);
    await browser.setPageToFullScreen();
    await graph.selectGraphByName(graphName);
    await graph.insertQuery("MATCH (n)-[r]->(m) RETURN n, r, m LIMIT 10");
    await graph.clickRunQuery();
    expect(await graph.getNotificationErrorToast()).toBeFalsy();
    expect(
      await graph.isVisibleLabelsButtonByName("Labels", "person1")
    ).toBeTruthy();
    await apiCall.removeGraph(graphName, "admin");
  });

  const queriesInput = [
    { query: "C", keywords: ["call", "case", "create"] },
  ];
  queriesInput.forEach(({ query, keywords }) => {
    test(`@readwrite Validate auto complete in query search for: ${query}`, async () => {
      const graphName = getRandomString("graph");
      await apiCall.addGraph(graphName);
      const graph = await browser.createNewPage(GraphPage, urls.graphUrl);
      await browser.setPageToFullScreen();
      await graph.selectGraphByName(graphName);
      await graph.insertQuery(query);
      const response = await graph.getQuerySearchListText();
      const hasAny = response.some((s) => keywords.some((k) => s.toLowerCase().includes(k.toLowerCase())));
      expect(hasAny).toBeTruthy();
      await apiCall.removeGraph(graphName);
    });
  });

  test(`@admin run graph query via UI and validate node and edge count via API`, async () => {
    const graphName = getRandomString("graph");
    await apiCall.addGraph(graphName);
    const graph = await browser.createNewPage(GraphPage, urls.graphUrl);
    await browser.setPageToFullScreen();
    await graph.selectGraphByName(graphName);
    await graph.insertQuery(CREATE_QUERY);
    await graph.clickRunQuery();
    const count = await apiCall.getGraphCount(graphName);
    const edgesCount = count.result.edges;
    const nodesCount = count.result.nodes;
    expect(edgesCount).toBe(1);
    expect(nodesCount).toBe(2);
    await apiCall.removeGraph(graphName);
  });

  test(`@readonly Validate that RO user can select graph`, async () => {
    const graphName = getRandomString("graph");
    await apiCall.addGraph(graphName);
    const graph = await browser.createNewPage(GraphPage, urls.graphUrl);
    await graph.selectGraphByName(graphName);
    await graph.waitForCanvasAnimationToEnd();
    expect(await graph.getNotificationErrorToast()).toBeFalsy();
    await apiCall.removeGraph(graphName, "admin");
  });

  test("@admin Duplicate trims new names and rejects whitespace-only input", async () => {
    const source = getRandomString("duplicate");
    const target = getRandomString("copy");
    await apiCall.addGraph(source);
    try {
      const graph = await browser.createNewPage(GraphPage, urls.graphUrl);
      const page = await browser.getPage();
      await browser.setPageToFullScreen();
      await graph.clickSelect();
      await graph.clickManage();
      await graph.searchManagedGraphs(source);
      await graph.clickTableCheckboxByName(source);
      await graph.clickDuplicateGraphBtn();
      const writes: string[] = [];
      page.on("request", request => {
        if (request.method() === "PATCH" && new URL(request.url()).pathname.endsWith("/duplicate")) writes.push(request.url());
      });
      await graph.insertDuplicateGraphInput("   ");
      await graph.submitDuplicateGraph();
      await graph.expectEmptyGraphNameError();
      expect(writes).toEqual([]);
      await graph.insertDuplicateGraphInput(` ${target} `);
      const duplicateResponsePromise = page.waitForResponse(response =>
        response.request().method() === "PATCH" &&
        new URL(response.url()).pathname.endsWith("/duplicate")
      );
      await graph.submitDuplicateGraph();
      const duplicateResponse = await duplicateResponsePromise;
      expect(duplicateResponse.status()).toBe(200);
      const { result: duplicatedName } = await duplicateResponse.json();
      expect(duplicatedName).toBe(target);
      await expect.poll(async () => (await apiCall.getGraphs("admin")).opts, { timeout: 15000 }).toContain(target);
      expect(writes).toHaveLength(1);
      expect(decodeURIComponent(new URL(writes[0]).pathname.split("/")[3])).toBe(target);
      expect((await apiCall.getGraphs("admin")).opts).not.toContain(` ${target} `);
    } finally {
      await browser.closeBrowser();
      await apiCall.removeGraph(source, "admin");
      const { opts } = await apiCall.getGraphs("admin");
      for (const name of [target, ` ${target} `]) {
        if (opts.includes(name)) {
          await apiCall.removeGraph(encodeURIComponent(name), "admin");
        }
      }
    }
  });

  for (const padding of ["leading", "trailing", "both"] as const) {
    test(`@admin Saving an unchanged ${padding}-space graph name does not rename it`, async () => {
      const trimmed = getRandomString("unchanged");
      const source = `${padding !== "trailing" ? " " : ""}${trimmed}${padding !== "leading" ? " " : ""}`;
      await apiCall.runQuery(encodeURIComponent(source), "CREATE (:Preserved {value: 42})");
      try {
        const graph = await browser.createNewPage(GraphPage, urls.graphUrl);
        const page = await browser.getPage();
        await browser.setPageToFullScreen();
        await graph.clickSelect();
        await graph.clickManage();
        await graph.searchManagedGraphs(trimmed);
        await graph.editManagedGraph(source);
        const input = graph.graphNameEditor(source);
        await expect(input).toHaveValue(source);
        const writes: string[] = [];
        page.on("request", request => {
          if (request.method() === "PATCH" && /^\/api\/graph\/[^/]+$/.test(new URL(request.url()).pathname)) writes.push(request.url());
        });
        await graph.submitManagedGraphName(source);
        await expect(input).toHaveCount(0);
        expect(writes).toEqual([]);
        const { opts } = await apiCall.getGraphs("admin");
        expect(opts).toContain(source);
        expect(opts).not.toContain(trimmed);
        const result = await apiCall.runQuery(encodeURIComponent(source), "MATCH (n:Preserved {value: 42}) RETURN count(n) AS c");
        expect(Number(result.data[0].c)).toBe(1);
      } finally {
        await browser.closeBrowser();
        const { opts } = await apiCall.getGraphs("admin");
        for (const name of [source, trimmed]) {
          if (opts.includes(name)) {
            await apiCall.removeGraph(encodeURIComponent(name), "admin");
          }
        }
      }
    });
  }

  test("@admin Saving a padded spelling of an existing graph name does not rename it", async () => {
    const source = getRandomString("unchanged");
    await apiCall.addGraph(source);
    try {
      const graph = await browser.createNewPage(GraphPage, urls.graphUrl);
      const page = await browser.getPage();
      await browser.setPageToFullScreen();
      await graph.clickSelect();
      await graph.clickManage();
      await graph.searchManagedGraphs(source);
      await graph.editManagedGraph(source);
      const input = graph.graphNameEditor(source);
      await input.fill(` ${source} `);
      const writes: string[] = [];
      page.on("request", request => {
        if (request.method() === "PATCH" && /^\/api\/graph\/[^/]+$/.test(new URL(request.url()).pathname)) writes.push(request.url());
      });
      await graph.submitManagedGraphName(source);
      await expect(input).toHaveCount(0);
      expect(writes).toEqual([]);
      const { opts } = await apiCall.getGraphs("admin");
      expect(opts).toContain(source);
      expect(opts).not.toContain(` ${source} `);
    } finally {
      await browser.closeBrowser();
      await apiCall.removeGraph(source, "admin");
    }
  });

  test("@admin Rename trims new names and rejects whitespace-only input", async () => {
    const source = getRandomString("rename");
    const target = getRandomString("renamed");
    await apiCall.addGraph(source);
    try {
      const graph = await browser.createNewPage(GraphPage, urls.graphUrl);
      const page = await browser.getPage();
      await browser.setPageToFullScreen();
      await graph.clickSelect();
      await graph.clickManage();
      await graph.searchManagedGraphs(source);
      await graph.editManagedGraph(source);
      const input = graph.graphNameEditor(source);
      const writes: string[] = [];
      page.on("request", request => {
        if (request.method() === "PATCH" && /^\/api\/graph\/[^/]+$/.test(new URL(request.url()).pathname)) writes.push(request.url());
      });
      await input.fill("   ");
      await input.press("Enter");
      await graph.expectEmptyGraphNameError();
      expect(writes).toEqual([]);
      await expect(input).toBeVisible();
      await input.fill(` ${target} `);
      await input.press("Enter");
      await expect.poll(async () => (await apiCall.getGraphs("admin")).opts).toContain(target);
      expect(writes).toHaveLength(1);
      expect(decodeURIComponent(new URL(writes[0]).pathname.split("/")[3])).toBe(target);
      expect((await apiCall.getGraphs("admin")).opts).not.toContain(` ${target} `);
    } finally {
      await browser.closeBrowser();
      const { opts } = await apiCall.getGraphs("admin");
      for (const name of [source, target, ` ${target} `]) {
        if (opts.includes(name)) {
          await apiCall.removeGraph(encodeURIComponent(name), "admin");
        }
      }
    }
  });

  test(`@admin Validate duplicate graph functionality via UI and verify via API`, async () => {
    const graphName = getRandomString("graph");
    await apiCall.addGraph(graphName);
    await apiCall.runQuery(graphName, CREATE_QUERY);
    const graph = await browser.createNewPage(GraphPage, urls.graphUrl);
    await browser.setPageToFullScreen();
    await graph.duplicateGraph(graphName);
    const duplicatedGraphName = `${graphName} (copy)`;

    // The UI selects the graph the duplicate created
    await expect.poll(() => graph.getSelectedGraphName()).toBe(duplicatedGraphName);

    const response = await apiCall.getGraphs();
    expect(response.opts.includes(duplicatedGraphName)).toBeTruthy();

    const originalCount = await apiCall.getGraphCount(graphName);
    const duplicatedCount = await apiCall.getGraphCount(duplicatedGraphName);
    expect(duplicatedCount.result.nodes).toBe(originalCount.result.nodes);
    expect(duplicatedCount.result.edges).toBe(originalCount.result.edges);
    await apiCall.removeGraph(graphName);
    await apiCall.removeGraph(duplicatedGraphName);
  });

  test(`@admin Validate duplicate graph API returns the new graph's name`, async () => {
    const graphName = getRandomString("graph");
    const duplicatedGraphName = `${graphName} (copy)`;
    await apiCall.addGraph(graphName);
    try {
      await apiCall.runQuery(graphName, CREATE_QUERY);

      const response = await apiCall.duplicateGraph(graphName, duplicatedGraphName);
      expect(response.result).toBe(duplicatedGraphName);

      const duplicatedCount = await apiCall.getGraphCount(duplicatedGraphName);
      const originalCount = await apiCall.getGraphCount(graphName);
      expect(duplicatedCount.result.nodes).toBe(originalCount.result.nodes);
    } finally {
      await apiCall.removeGraph(graphName, "admin");
      // Absent when the duplicate failed
      await apiCall.removeGraph(duplicatedGraphName, "admin").catch(() => undefined);
    }
  });
});
