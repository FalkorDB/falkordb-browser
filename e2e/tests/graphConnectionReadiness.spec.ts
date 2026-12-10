import { expect, type Page, type Request } from "@playwright/test";
import { test } from "../infra/coverage";
import { initializeLocalStorage } from "../infra/utils";
import GraphPage from "../logic/POM/graphPage";
import NavBarComponent from "../logic/POM/headerComponent";
import ConnectionManagerComponent from "../logic/POM/connectionManagerComponent";
import urls from "../config/urls.json";

async function refreshSession(page: Page): Promise<void> {
  await page.evaluate(() => {
    const channel = new BroadcastChannel("next-auth");
    channel.postMessage({ event: "session", data: { trigger: "getSession" } });
    channel.close();
  });
}

for (const failure of [
  { name: "unavailable", response: { status: 503, json: { message: "Temporarily unavailable" } } },
  { name: "malformed", response: { status: 200, json: { connections: null } } },
]) {
  test(`@admin ${failure.name} connection discovery requires an explicit retry and preserves the session`, async ({ page }) => {
    await page.addInitScript(initializeLocalStorage());
    const connections = new ConnectionManagerComponent(page);
    const retryGate = Promise.withResolvers<void>();
    let discoveries = 0;
    let signOuts = 0;
    page.on("request", request => {
      if (new URL(request.url()).pathname === "/api/auth/signout") signOuts += 1;
    });
    await page.route("**/api/connections", async route => {
      if (route.request().method() !== "GET") return route.continue();
      discoveries += 1;
      if (discoveries === 1) return route.fulfill(failure.response);
      await retryGate.promise;
      return route.continue();
    });

    try {
      await page.goto(urls.graphUrl);
      await connections.openDropdown();
      await expect(connections.retryDiscovery).toBeVisible();
      await expect(connections.connectionItems).toHaveCount(0);
      await expect(connections.addConnectionButton).toHaveAttribute("aria-disabled", "true");
      expect(discoveries).toBe(1);
      expect(signOuts).toBe(0);
      const update = connections.waitForSessionUpdate();
      await connections.retryDiscovery.click();
      await expect.poll(() => discoveries).toBe(2);
      retryGate.resolve();
      expect((await update).ok()).toBe(true);
      await connections.openDropdown();
      await expect(connections.connectionItems.first()).toBeVisible();
      await expect(connections.retryDiscovery).toHaveCount(0);
      expect(discoveries).toBe(2);
      expect(signOuts).toBe(0);
      expect((await connections.getSession()).ok()).toBe(true);
    } finally {
      retryGate.resolve();
    }
  });
}

test("@admin changing session identity clears stale connections and ignores an old discovery", async ({ page }) => {
  await page.addInitScript(initializeLocalStorage());
  const connections = new ConnectionManagerComponent(page);
  const discoveryGate = Promise.withResolvers<void>();
  const staleDiscovery = Promise.withResolvers<Request>();
  let changeIdentity = false;
  let holdDiscovery = false;
  let discoveries = 0;
  let signOuts = 0;
  page.on("request", request => {
    if (new URL(request.url()).pathname === "/api/auth/signout") signOuts += 1;
  });
  await page.goto(urls.graphUrl);
  await connections.openDropdown();
  await expect(connections.connectionItems.first()).toBeVisible();
  await connections.closeDropdown();
  await page.route("**/api/auth/session", async route => {
    if (route.request().method() !== "GET" || !changeIdentity) return route.continue();
    changeIdentity = false;
    const response = await route.fetch();
    const session: { user?: { id?: string } } = await response.json();
    if (!session.user?.id) throw new Error("Expected an authenticated session identity");
    session.user.id = `${session.user.id}-changed`;
    return route.fulfill({ response, json: session });
  });
  await page.route("**/api/connections", async route => {
    if (route.request().method() !== "GET") return route.continue();
    discoveries += 1;
    if (holdDiscovery) {
      holdDiscovery = false;
      staleDiscovery.resolve(route.request());
      await discoveryGate.promise;
      return route.fulfill({ json: { connections: [] } });
    }
    return route.continue();
  });

  try {
    changeIdentity = true;
    holdDiscovery = true;
    await refreshSession(page);
    const staleRequest = await staleDiscovery.promise;
    await expect(connections.trigger).toBeDisabled();
    const update = connections.waitForSessionUpdate();
    await refreshSession(page);
    expect((await update).ok()).toBe(true);
    await connections.openDropdown();
    await expect(connections.connectionItems.first()).toBeVisible();
    discoveryGate.resolve();
    const staleResponse = await staleRequest.response();
    if (!staleResponse) throw new Error("Held discovery had no response");
    expect(await staleResponse.finished()).toBeNull();
    expect(discoveries).toBe(2);
    expect((await connections.getSession()).ok()).toBe(true);
    await expect(connections.connectionItems.first()).toBeVisible();
    expect(signOuts).toBe(0);
  } finally {
    discoveryGate.resolve();
  }
});

test("@admin a new session waits for an earlier connection update before discovery", async ({ page }) => {
  await page.addInitScript(initializeLocalStorage());
  const connections = new ConnectionManagerComponent(page);
  const firstUpdate = Promise.withResolvers<void>();
  const updateGate = Promise.withResolvers<void>();
  let useNewIdentity = false;
  let newIdentity: string | null = null;
  let updates = 0;
  await page.route("**/api/auth/session", async route => {
    const method = route.request().method();
    if (method === "GET" && !useNewIdentity) return route.continue();
    if (method === "POST") {
      updates += 1;
      if (updates === 1) {
        firstUpdate.resolve();
        await updateGate.promise;
      }
    } else if (method !== "GET") {
      return route.continue();
    }
    const response = await route.fetch();
    if (!response.ok()) throw new Error(`Session request returned HTTP ${response.status()}`);
    const session: { user?: { id?: string } } = await response.json();
    if (!session.user?.id) throw new Error("Expected an authenticated session identity");
    newIdentity ??= `${session.user.id}-changed`;
    session.user.id = newIdentity;
    return route.fulfill({ response, json: session });
  });

  try {
    await page.goto(urls.graphUrl);
    await firstUpdate.promise;
    useNewIdentity = true;
    await refreshSession(page);
    await expect(connections.waitingForConnectionUpdate).toBeVisible();
    expect(updates).toBe(1);
    updateGate.resolve();
    await expect(connections.waitingForConnectionUpdate).toBeHidden();
    await connections.openDropdown();
    await expect(connections.connectionItems.first()).toBeVisible();
    expect(updates).toBe(2);
  } finally {
    updateGate.resolve();
  }
});

test("@admin session refresh during discovery preserves the graph list without overlapping syncs", async ({ page }) => {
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
  const graphsReleased = new Promise<void>(resolve => { releaseGraphs = resolve; });
  let releaseUpdates!: () => void;
  const updatesReleased = new Promise<void>(resolve => { releaseUpdates = resolve; });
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
    await graphsReleased;
    await route.fulfill({ json: { opts: graphNames } });
  });
  await page.route("**/api/graph/stubs", route => route.fulfill({ json: { stubs: [] } }));
  await page.route("**/api/auth/session", async route => {
    if (route.request().method() === "POST") {
      updates += 1;
      await updatesReleased;
    }
    await route.continue();
  });

  try {
    await page.goto(urls.graphUrl);
    await expect(graph.memoryValue).toBeVisible();
    releaseDiscovery();
    await expect.poll(() => updates).toBe(1);
    await expect(graph.memoryLoadingIndicator).toBeVisible();
    await expect.poll(() => graphRequests).toBeGreaterThan(0);
    const refreshedSession = page.waitForResponse(response =>
      new URL(response.url()).pathname === "/api/auth/session" && response.request().method() === "GET",
    );
    await refreshSession(page);
    expect((await refreshedSession).ok()).toBe(true);
    releaseGraphs();
    await expect(graph.graphPage).toHaveAttribute("data-graph-names-ready", "true");
    await navBar.waitForGraphsCountValue();
    await expect.poll(() => navBar.getGraphsCountValue()).toBe(graphNames.length);
    expect(connections).toBe(1);
    expect(updates).toBe(1);
  } finally {
    releaseDiscovery();
    releaseSecondDiscovery();
    releaseGraphs();
    releaseUpdates();
  }
});
