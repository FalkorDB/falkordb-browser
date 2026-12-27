import { expect } from "@playwright/test";
import { test } from "../infra/coverage";
import { initializeLocalStorage } from "../infra/utils";
import GraphPage from "../logic/POM/graphPage";
import NavBarComponent from "../logic/POM/headerComponent";
import urls from "../config/urls.json";

test("@admin an overlapping session refresh neither repeats the connection sync nor loses the graph list", async ({ page }) => {
  await page.addInitScript(initializeLocalStorage());
  const graph = new GraphPage(page);
  const navBar = new NavBarComponent(page);
  // A fixed list, so the header count can show it survived the overlapping refresh
  // (the shared database's real list changes under parallel tests).
  const graphNames = ["readiness-a", "readiness-b"];
  let releaseDiscovery!: () => void;
  const discoveryReleased = new Promise<void>(resolve => { releaseDiscovery = resolve; });
  let releaseUpdate!: () => void;
  const updateReleased = new Promise<void>(resolve => { releaseUpdate = resolve; });
  let connections = 0;
  let updates = 0;

  await page.route("**/api/connections", async route => {
    connections += 1;
    await discoveryReleased;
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
    if (route.request().method() === "POST") {
      updates += 1;
      await updateReleased;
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
    // Another tab announcing its session makes this page read its own again, which marks
    // the session ready although the sync has not finished.
    const reread = page.waitForResponse(response =>
      new URL(response.url()).pathname === "/api/auth/session" && response.request().method() === "GET");
    await page.evaluate(() => {
      const channel = new BroadcastChannel("next-auth");
      channel.postMessage({ event: "session", data: { trigger: "getSession" } });
      channel.close();
    });
    await reread;
    await expect(graph.memoryValue).toBeVisible();
    releaseUpdate();
    await expect(graph.graphPage).toHaveAttribute("data-graph-names-ready", "true");
    await navBar.waitForGraphsCountValue();
    await expect.poll(() => navBar.getGraphsCountValue()).toBe(graphNames.length);
    await page.waitForLoadState("networkidle");
    expect(connections).toBe(1);
    expect(updates).toBe(1);
  } finally {
    releaseDiscovery();
    releaseUpdate();
  }
});
