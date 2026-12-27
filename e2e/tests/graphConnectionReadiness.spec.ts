import { expect } from "@playwright/test";
import { test } from "../infra/coverage";
import { initializeLocalStorage } from "../infra/utils";
import GraphPage from "../logic/POM/graphPage";
import NavBarComponent from "../logic/POM/headerComponent";
import urls from "../config/urls.json";

test("@admin overlapping sync for the same connection preserves the graph list", async ({ page }) => {
  await page.addInitScript(initializeLocalStorage());
  const graph = new GraphPage(page);
  const navBar = new NavBarComponent(page);
  // A fixed list, so the header count can show it survived the overlapping sync
  // (the shared database's real list changes under parallel tests).
  const graphNames = ["readiness-a", "readiness-b"];
  let releaseDiscovery!: () => void;
  const discoveryReleased = new Promise<void>(resolve => { releaseDiscovery = resolve; });
  let releaseSecondDiscovery!: () => void;
  const firstGraphStarted = new Promise<void>(resolve => { releaseSecondDiscovery = resolve; });
  let releaseGraphs!: () => void;
  const secondUpdateStarted = new Promise<void>(resolve => { releaseGraphs = resolve; });
  let releaseUpdates!: () => void;
  const updatesReleased = new Promise<void>(resolve => { releaseUpdates = resolve; });
  let releaseFirstUpdate!: () => void;
  const firstUpdateReleased = new Promise<void>(resolve => { releaseFirstUpdate = resolve; });
  let connections = 0;
  let updates = 0;
  let graphRequests = 0;

  await page.route("**/api/connections", async route => {
    connections += 1;
    if (connections === 1) await discoveryReleased;
    if (connections === 2) await firstGraphStarted;
    await route.continue();
  });
  await page.route("**/api/graph", async route => {
    if (route.request().method() !== "GET") {
      await route.continue();
      return;
    }
    graphRequests += 1;
    releaseSecondDiscovery();
    await secondUpdateStarted;
    await route.fulfill({ json: { opts: graphNames } });
  });
  await page.route("**/api/graph/stubs", route => route.fulfill({ json: { stubs: [] } }));
  await page.route("**/api/auth/session", async route => {
    if (route.request().method() === "POST") {
      updates += 1;
      if (updates === 2) releaseGraphs();
      await (updates === 1 ? firstUpdateReleased : updatesReleased);
    }
    await route.continue();
  });

  try {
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
    releaseDiscovery();
    await expect.poll(() => updates).toBe(1);
    await expect(graph.memoryLoadingIndicator).toBeVisible();
    await page.evaluate(() => {
      const channel = new BroadcastChannel("next-auth");
      channel.postMessage({ event: "session", data: { trigger: "getSession" } });
      channel.close();
    });
    await expect.poll(() => connections).toBe(2);
    // The first update's loading state prevents the graph request that releases
    // the second discovery, so let it finish before holding the second update.
    releaseFirstUpdate();
    await expect.poll(() => updates).toBe(2);
    await expect.poll(() => graphRequests).toBeGreaterThan(0);
    await expect(graph.graphPage).toHaveAttribute("data-graph-names-ready", "true");
    await navBar.waitForGraphsCountValue();
    await expect.poll(() => navBar.getGraphsCountValue()).toBe(graphNames.length);
    expect(connections).toBeGreaterThanOrEqual(2);
  } finally {
    releaseDiscovery();
    releaseSecondDiscovery();
    releaseGraphs();
    releaseFirstUpdate();
    releaseUpdates();
  }
});
