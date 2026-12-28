import type { Page } from "@playwright/test";
import { expect } from "@playwright/test";
import { test } from "../infra/coverage";
import { initializeLocalStorage } from "../infra/utils";
import ConnectionManagerComponent from "../logic/POM/connectionManagerComponent";
import GraphPage from "../logic/POM/graphPage";
import NavBarComponent from "../logic/POM/headerComponent";
import urls from "../config/urls.json";

// A fixed list, so the header count can show it survived the overlapping refresh
// (the shared database's real list changes under parallel tests).
const graphNames = ["readiness-a", "readiness-b"];

/** Opens the graph page and holds its first connection sync, until `release`. */
async function openDuringFirstSync(page: Page, { failFirstSync = false } = {}) {
  await page.addInitScript(initializeLocalStorage());
  const graph = new GraphPage(page);
  const discovery = Promise.withResolvers<void>();
  const firstSync = Promise.withResolvers<void>();
  const counts = { connections: 0, updates: 0 };
  let failRead = false;

  await page.route("**/api/connections", async route => {
    counts.connections += 1;
    await discovery.promise;
    await route.continue();
  });
  await page.route("**/api/graph", async route => {
    if (route.request().method() !== "GET") {
      await route.continue();
      return;
    }
    await route.fulfill({ json: { opts: graphNames } });
  });
  await page.route("**/api/graph/stubs", route => route.fulfill({ json: { stubs: [] } }));
  await page.route("**/api/auth/session", async route => {
    let fail = failRead;
    if (route.request().method() === "POST") {
      counts.updates += 1;
      fail = failFirstSync && counts.updates === 1;
      if (counts.updates === 1) await firstSync.promise;
    }
    if (fail) await route.fulfill({ status: 500, json: { message: "session failed" } });
    else await route.continue();
  });

  const [connectionInfo, memoryInfo] = await Promise.all([
    page.waitForResponse(response => new URL(response.url()).pathname === "/api/connection-info"),
    page.waitForResponse(response => {
      const url = new URL(response.url());
      return url.pathname === "/api/info" && url.searchParams.get("section") === "memory";
    }),
    page.goto(urls.graphUrl),
  ]);
  expect(connectionInfo.ok()).toBe(true);
  expect(memoryInfo.ok()).toBe(true);
  await expect(graph.memoryValue).toBeVisible();
  discovery.resolve();
  await expect.poll(() => counts.updates).toBe(1);
  await expect(graph.memoryLoadingIndicator).toBeVisible();

  return {
    graph,
    counts,
    releaseFirstSync: firstSync.resolve,
    /** Another tab announcing its session makes this page read its own again. */
    rereadSession: async ({ fail = false } = {}) => {
      failRead = fail;
      const reread = page.waitForResponse(response =>
        new URL(response.url()).pathname === "/api/auth/session" && response.request().method() === "GET");
      await page.evaluate(() => {
        const channel = new BroadcastChannel("next-auth");
        channel.postMessage({ event: "session", data: { trigger: "getSession" } });
        channel.close();
      });
      await reread;
    },
  };
}

async function expectGraphList(page: Page, graph: GraphPage) {
  const navBar = new NavBarComponent(page);
  await expect(graph.graphPage).toHaveAttribute("data-graph-names-ready", "true");
  await navBar.waitForGraphsCountValue();
  await expect.poll(() => navBar.getGraphsCountValue()).toBe(graphNames.length);
  await page.waitForLoadState("networkidle");
}

test("@admin an overlapping session refresh neither repeats the connection sync nor loses the graph list", async ({ page }) => {
  const { graph, counts, releaseFirstSync, rereadSession } = await openDuringFirstSync(page);
  // Marks the session ready although the sync has not finished.
  await rereadSession();
  await expect(graph.memoryValue).toBeVisible();
  releaseFirstSync();
  await expectGraphList(page, graph);
  expect(counts).toEqual({ connections: 1, updates: 1 });
});

test("@admin an overlapping session refresh syncs the connection again when the first sync failed", async ({ page }) => {
  const { graph, counts, releaseFirstSync, rereadSession } = await openDuringFirstSync(page, { failFirstSync: true });
  await rereadSession();
  await expect(graph.memoryValue).toBeVisible();
  expect(counts).toEqual({ connections: 1, updates: 1 });
  releaseFirstSync();
  await expect.poll(() => counts).toEqual({ connections: 2, updates: 2 });
  await expectGraphList(page, graph);
  expect(counts).toEqual({ connections: 2, updates: 2 });
});

test("@admin a session that recovers during the first sync loads its connections again", async ({ page }) => {
  const manager = new ConnectionManagerComponent(page);
  const { graph, counts, releaseFirstSync, rereadSession } = await openDuringFirstSync(page);
  // A failed read signs the page out, and the next one signs it in again.
  await rereadSession({ fail: true });
  await page.waitForURL("**/login");
  await rereadSession();
  await page.waitForURL("**/graph");
  await expect.poll(() => counts).toEqual({ connections: 2, updates: 2 });
  releaseFirstSync();
  await expectGraphList(page, graph);
  expect(counts).toEqual({ connections: 2, updates: 2 });
  await manager.openDropdown();
  await expect(manager.connectionItems).not.toHaveCount(0);
});
