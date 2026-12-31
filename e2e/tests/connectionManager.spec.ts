import { expect, test } from "../infra/coverage";
import BrowserWrapper from "../infra/ui/browserWrapper";
import ConnectionManagerComponent from "../logic/POM/connectionManagerComponent";
import urls from "../config/urls.json";
import LoginPage from "../logic/POM/loginPage";
import GraphPage from "../logic/POM/graphPage";
import SettingsUsersPage from "../logic/POM/settingsUsersPage";
import { PASSWORD_CHANGE_LOGOUT_TARGET_KEY, PASSWORD_CHANGE_NOTICE_KEY } from "../../lib/password-change-notice.ts";
import ApiCalls from "../logic/api/apiCalls";
import { getRandomString, initializeLocalStorage } from "../infra/utils";
import { user, userRoles } from "../config/user.json";

// The admin login connects as the server's default user.
const ADMIN_USERNAME = "default";
// CI runs a second FalkorDB on 6380 next to the one the tests log in to on 6379; the
// switching test needs it locally too (`docker run -d -p 6380:6379 falkordb/falkordb`).
const PRIMARY_PORT = 6379;
const SECONDARY_SERVER = { host: "localhost", port: 6380 };
const READ_WRITE_USERNAME = userRoles.find(({ role }) => role === "readwrite")!.name;

test("@admin Removed connections cannot be recovered from session fields", async ({ playwright }) => {
  const origin = new URL(urls.loginUrl).origin;
  const request = await playwright.request.newContext({
    baseURL: origin,
    storageState: { cookies: [], origins: [] },
    extraHTTPHeaders: { Origin: origin },
  });
  try {
    const csrf = await (await request.get("/api/auth/csrf")).json();
    const login = await request.post("/api/auth/callback/credentials", {
      headers: { "X-Auth-Return-Redirect": "1" },
      form: {
        csrfToken: csrf.csrfToken, callbackUrl: `${origin}/graph`,
        host: "localhost", port: "6379", username: "", password: "", tls: "false",
      },
    });
    expect(login.ok()).toBe(true);
    expect(new URL((await login.json()).url).searchParams.has("error")).toBe(false);
    expect((await request.get("/api/info")).ok()).toBe(true);
    const { connections }: { connections: { id: string }[] } =
      await (await request.get("/api/connections")).json();
    expect(connections).toHaveLength(1);
    const connectionId = connections[0].id;
    const existing = await request.post("/api/auth/migrate-session");
    expect(existing.status()).toBe(200);
    expect((await existing.json()).connection.id).toBe(connectionId);
    expect(existing.headers()["x-session-invalid"]).toBeUndefined();
    expect((await (await request.get("/api/connections")).json()).connections).toHaveLength(1);
    expect((await request.delete(`/api/connections/${connectionId}`)).ok()).toBe(true);
    const migration = await request.post("/api/auth/migrate-session");
    expect(migration.status()).toBe(401);
    expect((await migration.json()).code).toBe("SESSION_INVALID");
    expect(migration.headers()["x-session-invalid"]).toBe("1");

    const requestHeaders: Record<string, string>[] = [{}, { "X-Connection-Id": connectionId }];
    for (const headers of requestHeaders) {
      const response = await request.get("/api/info", { headers });
      expect(response.status()).toBe(401);
      expect((await response.json()).code).toBe("SESSION_INVALID");
    }
    await request.get("/api/auth/session");
    const remaining = await (await request.get("/api/connections")).json();
    expect(remaining.connections).toEqual([]);
    expect((await request.get("/api/info")).status()).toBe(401);
  } finally {
    try {
      const csrf = await (await request.get("/api/auth/csrf")).json();
      const signout = await request.post("/api/auth/signout", { form: { csrfToken: csrf.csrfToken } });
      if (!signout.ok()) console.warn(`Connection-test sign-out cleanup returned HTTP ${signout.status()}`);
    } catch (error) {
      console.warn("Connection-test sign-out cleanup failed:", error);
    } finally {
      await request.dispose();
    }
  }
});

test.describe("Connection Manager Tests", () => {
  let browser: BrowserWrapper;

  test.beforeEach(async () => {
    browser = new BrowserWrapper();
  });

  test.afterEach(async () => {
    await browser.closeBrowser();
  });

  test(`@admin Verify connections dropdown is visible on graph page`, async () => {
    const connManager = await browser.createNewPage(ConnectionManagerComponent, urls.graphUrl);
    await expect(connManager.dropdownTrigger).toBeVisible();
  });

  test(`@admin Verify connections dropdown shows at least one connection`, async () => {
    const connManager = await browser.createNewPage(ConnectionManagerComponent, urls.graphUrl);
    const count = await connManager.getConnectionCount();
    expect(count).toBeGreaterThanOrEqual(1);
  });

  test(`@admin Verify active connection is marked in dropdown`, async () => {
    const connManager = await browser.createNewPage(ConnectionManagerComponent, urls.graphUrl);
    await connManager.openDropdown();
    expect(await connManager.hasActiveConnection()).toBe(true);
  });

  test(`@admin Verify connection labels contain host and port info`, async () => {
    const connManager = await browser.createNewPage(ConnectionManagerComponent, urls.graphUrl);
    const labels = await connManager.getConnectionLabels();
    expect(labels.length).toBeGreaterThanOrEqual(1);
    // Each label should match format: username@host:port
    for (const label of labels) {
      expect(label).toMatch(/@.*:\d+/);
    }
  });
});

// These tests add and remove connections, so each logs in with its own session
// (not the shared admin storage state) and signs it out afterwards.
test.describe("Connection Manager Tests: own session", () => {
  test.use({ storageState: { cookies: [], origins: [] } });

  let manager: ConnectionManagerComponent;

  test.beforeEach(async ({ page }) => {
    await page.addInitScript(initializeLocalStorage("localhost", 6379));
    await page.goto(urls.loginUrl);
    manager = new ConnectionManagerComponent(page);
    // After login the provider pins the restored connection into the session; let it finish first.
    const initialSync = manager.waitForSessionUpdate();
    await new LoginPage(page).clickConnect();
    const graphUrl = new URL(urls.graphUrl);
    await page.waitForURL(url => url.origin === graphUrl.origin && url.pathname === graphUrl.pathname);
    await initialSync;
  });

  test.afterEach(async ({ page }) => {
    // Keep the exercised document alive until coverage is saved on page close.
    const signOut = await manager.signOutSession();
    expect(signOut.ok()).toBe(true);
    await page.close();
  });

  test(`@admin An empty connection discovery preserves the session for recovery`, async ({ page }) => {
    let signOuts = 0;
    page.on("request", request => {
      if (new URL(request.url()).pathname === "/api/auth/signout" && request.method() === "POST") signOuts += 1;
    });
    const releaseDiscovery = Promise.withResolvers<void>();
    await page.route("**/api/connections", async route => {
      if (route.request().method() !== "GET") return route.continue();
      await releaseDiscovery.promise;
      return route.fulfill({ json: { connections: [] } });
    });
    try {
      await page.reload({ waitUntil: "domcontentloaded" });
    } finally {
      releaseDiscovery.resolve();
    }
    await expect(manager.errorToast("Active connection is unavailable")).toBeVisible();
    await expect(new GraphPage(page).graphPage).toHaveAttribute("aria-busy", "true");
    await manager.openDropdown();
    await expect(manager.addConnectionButton).toBeEnabled();
    const session = await manager.getSession();
    expect(session.ok()).toBe(true);
    expect(await session.json()).toMatchObject({ user: { role: "Admin" } });
    expect(signOuts).toBe(0);
  });

  test(`@admin Verify cancelling last-connection logout preserves the session`, async ({ page }) => {
    let signOutRequests = 0;
    page.on("request", (request) => {
      if (new URL(request.url()).pathname === "/api/auth/signout") signOutRequests += 1;
    });
    await manager.openDropdown();
    await expect(manager.connectionItems).toHaveCount(1);
    await manager.requestRemoval(ADMIN_USERNAME);
    await expect(manager.logoutDialog).toContainText("only connection");
    await manager.cancelRemoval();
    await expect(manager.logoutDialog).toBeHidden();
    expect(manager.getCurrentURL()).toContain(urls.graphUrl);
    expect(signOutRequests).toBe(0);
    await expect(manager.connectionItems).toHaveCount(1);
    const session = await manager.getSession();
    expect(session.ok()).toBe(true);
    expect(await session.json()).toMatchObject({ user: { role: "Admin" } });
  });

  test(`@admin Confirming last-connection logout ends the session`, async ({ page }) => {
    await manager.openDropdown();
    await manager.requestRemoval(ADMIN_USERNAME);
    await expect(manager.logoutDialog).toContainText("only connection");
    const signOut = page.waitForResponse(response =>
      new URL(response.url()).pathname === "/api/auth/signout" && response.request().method() === "POST");
    await manager.confirmRemoval();
    expect((await signOut).ok()).toBe(true);
    const loginUrl = new URL(urls.loginUrl);
    await page.waitForURL(url => url.origin === loginUrl.origin && url.pathname === loginUrl.pathname);
    const session = await manager.getSession();
    expect(session.ok()).toBe(true);
    expect(await session.json()).toBeNull();
    const info = await page.request.get(new URL("/api/info", urls.loginUrl).href);
    expect(info.status()).toBe(401);
  });

  test(`@admin A rejected automatic switch keeps the new connection and reports the failure`, async ({ page }) => {
    await manager.openDropdown();
    const primaryId = await manager.getConnectionId(ADMIN_USERNAME);
    expect(primaryId).toBeTruthy();
    await manager.closeDropdown();
    const currentSession = await manager.getSession();
    expect(currentSession.ok()).toBe(true);
    const unchangedSession = await currentSession.json();
    expect(unchangedSession).toMatchObject({ activeConnectionId: primaryId, user: { role: "Admin" } });
    const { user: { host, port } }: { user: { host: string; port: number } } = unchangedSession;
    let updates = 0;
    await page.route("**/api/auth/session", async (route) => {
      if (route.request().method() !== "POST") {
        await route.continue();
        return;
      }
      updates += 1;
      await route.fulfill({ json: unchangedSession });
    });
    const added = manager.waitForAddConnectionResponse();
    await manager.submitAdditionalConnection(READ_WRITE_USERNAME, user.password, { host, port });
    expect((await added).ok()).toBe(true);
    await expect(manager.errorToast("Connection added but switch failed")).toBeVisible();
    await expect(manager.addDialog).toBeVisible();
    await manager.closeAddDialog();
    await manager.openDropdown();
    await expect(manager.connectionItems).toHaveCount(2);
    await expect(manager.activeMarkerForUser(ADMIN_USERNAME)).toHaveCount(1);
    await expect(manager.activeMarkerForUser(READ_WRITE_USERNAME)).toHaveCount(0);
    const session = await manager.getSession();
    expect(session.ok()).toBe(true);
    expect(await session.json()).toMatchObject({ activeConnectionId: primaryId, user: { role: "Admin" } });
    expect(updates).toBe(1);
  });

  test(`@admin Verify a rejected additional connection keeps the form editable for retry`, async ({ page }) => {
    const submittedPasswords: unknown[] = [];
    page.on("request", (request) => {
      if (request.method() !== "POST" || new URL(request.url()).pathname !== "/api/connections") return;
      submittedPasswords.push(request.postDataJSON().password);
    });
    const rejectedResponse = manager.waitForAddConnectionResponse();
    await manager.submitAdditionalConnection(READ_WRITE_USERNAME, "first-attempt");
    const response = await rejectedResponse;
    expect(response.status()).toBe(400);
    expect(await response.json()).toMatchObject({
      code: "invalid_credentials",
      message: "Invalid credentials. Please check your username and password.",
    });
    await expect(manager.addConnectionSubmit).toBeDisabled();
    await expect(manager.addDialog).toContainText("Invalid credentials. Please check your username and password.");
    await manager.fillAdditionalPassword(user.password);
    await expect(manager.addConnectionSubmit).toBeEnabled();
    await manager.submitConnectionForm();
    await expect(manager.addDialog).toBeHidden();
    expect(submittedPasswords).toEqual(["first-attempt", user.password]);
    await manager.openDropdown();
    await expect(manager.connectionItems).toHaveCount(2);
    await expect(manager.connectionForUser(READ_WRITE_USERNAME)).toContainText(user.ReadWrite);
    await expect(manager.activeMarkerForUser(READ_WRITE_USERNAME)).toHaveCount(1);
  });

  test(`@admin Verify switching connections moves the active marker, the session and the graph list`, async ({ page }) => {
    test.setTimeout(60_000);
    const apiCall = new ApiCalls();
    const graph = new GraphPage(page);
    const suffix = getRandomString("switch");
    const primaryGraph = `primary-${suffix}`;
    const secondaryGraph = `secondary-${suffix}`;
    await manager.openDropdown();
    const primaryId = await manager.getConnectionIdOnPort(PRIMARY_PORT);
    expect(primaryId).toBeTruthy();
    await manager.closeDropdown();
    let secondaryId: string | undefined;
    let cleanup: PromiseSettledResult<number>[] = [];
    try {
      await apiCall.addGraphOnConnection(page.request, primaryGraph, primaryId!);
      await manager.submitAdditionalConnection(ADMIN_USERNAME, "", SECONDARY_SERVER);
      await expect(manager.addDialog).toBeHidden();
      await manager.openDropdown();
      secondaryId = await manager.getConnectionIdOnPort(SECONDARY_SERVER.port);
      expect(secondaryId).toBeTruthy();
      await apiCall.addGraphOnConnection(page.request, secondaryGraph, secondaryId!);
      await expect(manager.activeMarkerOnPort(SECONDARY_SERVER.port)).toHaveCount(1);
      await expect(manager.activeMarkerOnPort(PRIMARY_PORT)).toHaveCount(0);
      await manager.closeDropdown();

      const switchConnection = async (port: number, connectionId: string, graphName: string) => {
        const switchedSession = manager.waitForSessionUpdate();
        await manager.openDropdown();
        await manager.selectConnectionOnPort(port);
        expect(await (await switchedSession).json()).toMatchObject({ activeConnectionId: connectionId });
        await manager.openDropdown();
        await expect(manager.connectionItems).toHaveCount(2);
        await expect(manager.activeMarkerOnPort(port)).toHaveCount(1);
        await manager.closeDropdown();
        await expect.poll(() => graph.readGraphNamesInList(suffix)).toEqual([graphName]);
        await graph.closeGraphList();
      };
      // The list shows only the active server's graphs.
      await switchConnection(PRIMARY_PORT, primaryId!, primaryGraph);
      await switchConnection(SECONDARY_SERVER.port, secondaryId!, secondaryGraph);
    } finally {
      cleanup = await Promise.allSettled([
        apiCall.removeGraphOnConnection(page.request, primaryGraph, primaryId!),
        ...(secondaryId ? [apiCall.removeGraphOnConnection(page.request, secondaryGraph, secondaryId)] : []),
      ]);
    }
    // Reached only when the scenario passed, so a cleanup failure never masks its error.
    expect(cleanup.map((result) => (result.status === "fulfilled" ? result.value : result.reason))).toEqual(cleanup.map(() => 200));
  });

  test(`@admin Escape still closes the connections menu when an error toast arrived after it opened`, async ({ page }) => {
    // Worded so that the toast shows it as it is: an unknown message is replaced by a generic one.
    const lateFailure = "You do not have permission to read the connection details.";
    let failLoad!: () => void;
    const loadFailed = new Promise<void>((resolve) => { failLoad = resolve; });
    await page.route("**/api/connection-info", async (route) => {
      await loadFailed;
      await route.fulfill({ status: 400, json: { message: lateFailure } });
    });
    // Other tests' graphs must not be auto-selected: if one is deleted while it loads, its
    // error toast replaces the one below (only one toast is shown at a time).
    await page.route("**/api/graph", (route) => route.fulfill({ json: { opts: [] } }));
    const requested = page.waitForRequest("**/api/connection-info");
    await page.goto(urls.graphUrl);
    await requested;
    await manager.openDropdown();
    failLoad();
    // The toast takes the first Escape, so the menu may need a second one.
    await expect(manager.errorToast(lateFailure)).toBeVisible();
    await manager.closeDropdown();
  });

  test(`@admin Verify a self-password change answered after a connection switch keeps the new connection signed in`, async ({ page }) => {
    const username = getRandomString("selfPassword");
    const usersPage = new SettingsUsersPage(page);
    const patchConnectionIds: (string | undefined)[] = [];
    let signOutRequests = 0;
    let markPatchReceived!: () => void;
    const patchReceived = new Promise<void>((resolve) => { markPatchReceived = resolve; });
    let releasePatch!: () => void;
    const patchReleased = new Promise<void>((resolve) => { releasePatch = resolve; });
    page.on("request", (request) => {
      if (new URL(request.url()).pathname === "/api/auth/signout") signOutRequests += 1;
    });
    await page.route(/\/api\/user(?:\/.*)?$/, async (route) => {
      const request = route.request();
      if (request.method() === "GET") {
        await route.fulfill({ json: { result: [{ username, role: "Admin", keys: ["*"] }] } });
      } else if (request.method() === "PATCH") {
        patchConnectionIds.push(request.headers()["x-connection-id"]);
        markPatchReceived();
        await patchReleased;
        await route.fulfill({ json: {
          message: "User role updated",
          requiresReauthentication: true,
          aclSaveStatus: "saved",
          reauthenticationConnection: { host: "localhost", port: SECONDARY_SERVER.port, username, tls: false },
        } });
      } else {
        await route.fallback();
      }
    });

    await manager.submitAdditionalConnection(ADMIN_USERNAME, "", SECONDARY_SERVER);
    await expect(manager.addDialog).toBeHidden();
    await manager.openDropdown();
    const primaryId = await manager.getConnectionIdOnPort(PRIMARY_PORT);
    const secondaryId = await manager.getConnectionIdOnPort(SECONDARY_SERVER.port);
    expect(primaryId).toBeTruthy();
    expect(secondaryId).toBeTruthy();
    await expect(manager.activeMarkerOnPort(SECONDARY_SERVER.port)).toHaveCount(1);
    await manager.closeDropdown();

    await page.goto(urls.settingsUrl);
    await usersPage.navigateToUserTab();
    await usersPage.clickUserCheckboxBtn(username);
    await usersPage.clickOnEditUserBtn();
    await usersPage.fillEditUserForm({ password: "NewPassword1!" });
    await usersPage.clickOnSubmitEditUser();
    await patchReceived;
    expect(patchConnectionIds).toEqual([secondaryId]);

    // Close the drawer and switch while the PATCH on the secondary connection is pending.
    await usersPage.closeUserForm();
    const switchedSession = manager.waitForSessionUpdate();
    await manager.openDropdown();
    await manager.selectConnectionOnPort(PRIMARY_PORT);
    expect(await (await switchedSession).json()).toMatchObject({ activeConnectionId: primaryId });
    releasePatch();

    await expect(usersPage.warningToastDescription.filter({ hasText: "changed after you switched connections" }))
      .toContainText(`${username}@localhost:${SECONDARY_SERVER.port}`);
    expect(new URL(page.url()).pathname).toBe(new URL(urls.settingsUrl).pathname);
    expect(signOutRequests).toBe(0);
    expect(await page.evaluate(
      (keys) => keys.map((key) => window.sessionStorage.getItem(key)),
      [PASSWORD_CHANGE_NOTICE_KEY, PASSWORD_CHANGE_LOGOUT_TARGET_KEY],
    )).toEqual([null, null]);
    const session = await manager.getSession();
    expect(session.ok()).toBe(true);
    expect(await session.json()).toMatchObject({ activeConnectionId: primaryId, user: { role: "Admin" } });
  });

  test.describe("with an added read-write connection", () => {
    test.beforeEach(async () => {
      const session = await manager.getSession();
      expect(session.ok()).toBe(true);
      const { user: { host, port } }: { user: { host: string; port: number } } = await session.json();
      await manager.submitAdditionalConnection(READ_WRITE_USERNAME, user.password, { host, port });
      await expect(manager.addDialog).toBeHidden();
    });

    test(`@admin A pending removal cannot be dismissed until the request finishes`, async ({ page }) => {
      await manager.openDropdown();
      const inactiveId = await manager.getConnectionId(ADMIN_USERNAME);
      const activeId = await manager.getConnectionId(READ_WRITE_USERNAME);
      if (!inactiveId || !activeId) throw new Error("Expected both connection IDs");
      let releaseDelete!: () => void;
      const deleteGate = new Promise<void>(resolve => { releaseDelete = resolve; });
      let notifyDelete!: () => void;
      const deleteStarted = new Promise<void>(resolve => { notifyDelete = resolve; });
      let deleteCount = 0;
      await page.route("**/api/connections/*", async route => {
        if (route.request().method() !== "DELETE") {
          await route.continue();
          return;
        }
        deleteCount += 1;
        notifyDelete();
        await deleteGate;
        await route.continue();
      });
      const deleteResponse = page.waitForResponse(response =>
        new URL(response.url()).pathname === `/api/connections/${inactiveId}` &&
        response.request().method() === "DELETE");
      try {
        await manager.requestRemoval(ADMIN_USERNAME);
        await manager.confirmRemoval();
        await deleteStarted;
        await expect(manager.logoutCancel).toBeDisabled();
        await manager.dismissRemovalWithEscape();
        await expect(manager.logoutDialog).toBeVisible();
        const pending = await page.request.get(new URL("/api/connections", page.url()).href);
        expect(pending.ok()).toBe(true);
        const { connections }: { connections: { id: string }[] } = await pending.json();
        expect(connections.map(connection => connection.id)).toEqual(expect.arrayContaining([inactiveId, activeId]));
        expect(connections).toHaveLength(2);
      } finally {
        releaseDelete();
      }
      expect((await deleteResponse).ok()).toBe(true);
      await expect(manager.logoutDialog).toBeHidden();
      await expect(manager.connectionItems).toHaveCount(1);
      await expect(manager.activeMarkerForUser(READ_WRITE_USERNAME)).toHaveCount(1);
      const remaining = await page.request.get(new URL("/api/connections", page.url()).href);
      expect(remaining.ok()).toBe(true);
      expect((await remaining.json()).connections).toEqual([expect.objectContaining({ id: activeId })]);
      expect(deleteCount).toBe(1);
    });

    test(`@admin Verify adding a connection selects it and activates its role`, async () => {
      await manager.openDropdown();
      const secondaryId = await manager.getConnectionId(READ_WRITE_USERNAME);
      expect(secondaryId).toBeTruthy();
      await expect(manager.activeMarkerForUser(READ_WRITE_USERNAME)).toHaveCount(1);
      await expect(manager.connectionForUser(READ_WRITE_USERNAME)).toContainText(user.ReadWrite);
      const session = await manager.getSession();
      expect(session.ok()).toBe(true);
      expect(await session.json()).toMatchObject({ activeConnectionId: secondaryId, user: { role: user.ReadWrite } });
    });

    test(`@admin A stale removal confirmation cannot sign out a changed connection list`, async ({ page }) => {
      await manager.openDropdown();
      const removedFromListId = await manager.getConnectionId(READ_WRITE_USERNAME);
      if (!removedFromListId) throw new Error("Expected the connection ID");
      await manager.requestRemoval(READ_WRITE_USERNAME);
      await expect(manager.logoutDialog).toBeVisible();
      let deletes = 0;
      let signOuts = 0;
      page.on("request", request => {
        const path = new URL(request.url()).pathname;
        if (request.method() === "DELETE" && path.startsWith("/api/connections/")) deletes += 1;
        if (path === "/api/auth/signout") signOuts += 1;
      });
      await page.route("**/api/auth/session", async route => {
        const response = await route.fetch();
        if (!response.ok()) throw new Error(`Session request returned HTTP ${response.status()}`);
        const session: { user?: { id?: string } } = await response.json();
        if (!session.user?.id) throw new Error("Expected an authenticated session identity");
        session.user.id = `${session.user.id}-changed`;
        return route.fulfill({ response, json: session });
      });
      await page.route("**/api/connections", async route => {
        if (route.request().method() !== "GET") return route.continue();
        const response = await route.fetch();
        if (!response.ok()) throw new Error(`Connection list returned HTTP ${response.status()}`);
        const body: { connections: { id: string }[] } = await response.json();
        body.connections = body.connections.filter(connection => connection.id !== removedFromListId);
        return route.fulfill({ response, json: body });
      });
      const update = manager.waitForSessionUpdate();
      await page.evaluate(() => {
        const channel = new BroadcastChannel("next-auth");
        channel.postMessage({ event: "session", data: { trigger: "getSession" } });
        channel.close();
      });
      expect((await update).ok()).toBe(true);
      await expect(manager.dropdownTrigger).toBeEnabled();
      await manager.confirmRemoval();
      await expect(manager.errorToast("Connection list changed")).toBeVisible();
      await expect(manager.logoutDialog).toBeHidden();
      expect(deletes).toBe(0);
      expect(signOuts).toBe(0);
      const remaining = await page.request.get(new URL("/api/connections", page.url()).href);
      expect(remaining.ok()).toBe(true);
      expect((await remaining.json()).connections).toHaveLength(2);
    });

    test(`@admin A failed replacement after active removal can be selected again`, async ({ page }) => {
      await manager.openDropdown();
      const primaryId = await manager.getConnectionId(ADMIN_USERNAME);
      if (!primaryId) throw new Error("Expected the remaining connection ID");
      let updates = 0;
      await page.route("**/api/auth/session", async route => {
        if (route.request().method() !== "POST") return route.continue();
        updates += 1;
        if (updates === 1) return route.fulfill({ status: 500, json: { message: "Intentional session update failure" } });
        return route.continue();
      });

      await manager.requestRemoval(READ_WRITE_USERNAME);
      await manager.confirmRemoval();
      await expect(manager.errorToast("Failed to switch to remaining connection")).toBeVisible();
      await expect(manager.logoutDialog).toBeHidden();
      await expect(manager.connectionItems).toHaveCount(1);
      await expect(manager.activeMarkerForUser(ADMIN_USERNAME)).toHaveCount(0);
      const retry = manager.waitForSessionUpdate();
      await manager.selectConnection(ADMIN_USERNAME);
      expect(await (await retry).json()).toMatchObject({ activeConnectionId: primaryId, connectionUpdateAccepted: true });
      await manager.openDropdown();
      await expect(manager.activeMarkerForUser(ADMIN_USERNAME)).toHaveCount(1);
      const session = await manager.getSession();
      expect(session.ok()).toBe(true);
      expect(await session.json()).toMatchObject({ activeConnectionId: primaryId, user: { role: "Admin" } });
      expect(updates).toBe(2);
    });

    test(`@admin A graph selected in Manage Graphs is not selected after a connection switch`, async ({ page }) => {
      const apiCall = new ApiCalls();
      const graph = new GraphPage(page);
      const graphName = getRandomString("switchSelection");
      await apiCall.addGraph(graphName);
      try {
        // The page may have loaded an empty list, which disables the selector: load it again.
        const initialSync = manager.waitForSessionUpdate();
        await manager.refreshPage();
        await initialSync;
        // Both connections reach the same server, so the graph is in both lists.
        await graph.clickSelect();
        await graph.clickManage();
        await graph.clickTableCheckboxByName(graphName);
        await expect(graph.tableCheckboxByName(graphName)).toBeChecked();
        await page.keyboard.press("Escape");
        await expect(graph.tableCheckboxByName(graphName)).toHaveCount(0);
        const sessionUpdate = manager.waitForSessionUpdate();
        await manager.openDropdown();
        await manager.selectConnection(ADMIN_USERNAME);
        await sessionUpdate;
        await graph.clickSelect();
        await graph.clickManage();
        await expect(graph.tableCheckboxByName(graphName)).toBeVisible();
        await expect(graph.tableCheckboxByName(graphName)).not.toBeChecked();
      } finally {
        await apiCall.removeGraph(graphName, "admin");
      }
    });

    test(`@admin A connection removal interrupted by a network error can be retried`, async ({ page }) => {
      await manager.openDropdown();
      const inactiveId = await manager.getConnectionId(ADMIN_USERNAME);
      const activeId = await manager.getConnectionId(READ_WRITE_USERNAME);
      if (!inactiveId || !activeId) throw new Error("Expected both connection IDs");
      let attempts = 0;
      await page.route(`**/api/connections/${inactiveId}`, async route => {
        if (route.request().method() !== "DELETE") {
          await route.continue();
          return;
        }
        attempts += 1;
        if (attempts === 1) await route.abort("connectionfailed");
        else await route.continue();
      });

      await manager.requestRemoval(ADMIN_USERNAME);
      await manager.confirmRemoval();
      await expect(manager.errorToast("Failed to remove connection")).toBeVisible();
      await expect(manager.logoutDialog).toBeHidden();
      await expect(manager.connectionItems).toHaveCount(2);
      await expect(manager.activeMarkerForUser(READ_WRITE_USERNAME)).toHaveCount(1);
      const retained = await page.request.get(new URL("/api/connections", page.url()).href);
      expect(retained.ok()).toBe(true);
      const { connections }: { connections: { id: string }[] } = await retained.json();
      expect(connections).toHaveLength(2);
      expect(connections.map(connection => connection.id)).toEqual(expect.arrayContaining([inactiveId, activeId]));
      const session = await manager.getSession();
      expect(session.ok()).toBe(true);
      expect(await session.json()).toMatchObject({ activeConnectionId: activeId, user: { role: user.ReadWrite } });

      const removal = page.waitForResponse(response =>
        new URL(response.url()).pathname === `/api/connections/${inactiveId}` &&
        response.request().method() === "DELETE");
      await manager.requestRemoval(ADMIN_USERNAME);
      await manager.confirmRemoval();
      expect((await removal).ok()).toBe(true);
      await expect(manager.logoutDialog).toBeHidden();
      await expect(manager.connectionItems).toHaveCount(1);
      await expect(manager.activeMarkerForUser(READ_WRITE_USERNAME)).toHaveCount(1);
      const remaining = await page.request.get(new URL("/api/connections", page.url()).href);
      expect(remaining.ok()).toBe(true);
      expect((await remaining.json()).connections).toEqual([expect.objectContaining({ id: activeId })]);
      expect(attempts).toBe(2);
    });

    test(`@admin Selecting the active connection does not update the session`, async ({ page }) => {
      await manager.openDropdown();
      const activeId = await manager.getConnectionId(READ_WRITE_USERNAME);
      expect(activeId).toBeTruthy();
      let updates = 0;
      page.on("request", (request) => {
        if (request.method() === "POST" && new URL(request.url()).pathname === "/api/auth/session") updates += 1;
      });
      await manager.selectConnection(READ_WRITE_USERNAME);
      await manager.openDropdown();
      await expect(manager.activeMarkerForUser(READ_WRITE_USERNAME)).toHaveCount(1);
      const session = await manager.getSession();
      expect(session.ok()).toBe(true);
      expect(await session.json()).toMatchObject({ activeConnectionId: activeId, user: { role: user.ReadWrite } });
      expect(await manager.getLastActiveConnectionId()).toBe(activeId);
      expect(updates).toBe(0);
    });

    test(`@admin A connection switch succeeds when remembering it fails`, async ({ page }) => {
      await manager.openDropdown();
      const primaryId = await manager.getConnectionId(ADMIN_USERNAME);
      const activeId = await manager.getConnectionId(READ_WRITE_USERNAME);
      if (!primaryId || !activeId) throw new Error("Expected both connection IDs");
      await expect.poll(() => manager.getLastActiveConnectionId()).toBe(activeId);
      await page.evaluate(() => {
        const setItem = Storage.prototype.setItem;
        Storage.prototype.setItem = function (key, value) {
          if (this === localStorage && key === "lastActiveConnectionId") {
            throw new DOMException("Storage unavailable", "QuotaExceededError");
          }
          return setItem.call(this, key, value);
        };
      });

      const update = manager.waitForSessionUpdate();
      await manager.selectConnection(ADMIN_USERNAME);
      expect(await (await update).json()).toMatchObject({ activeConnectionId: primaryId, user: { role: "Admin" } });
      await manager.openDropdown();
      await expect(manager.activeMarkerForUser(ADMIN_USERNAME)).toHaveCount(1);
      await expect(manager.activeMarkerForUser(READ_WRITE_USERNAME)).toHaveCount(0);
      expect(await manager.getLastActiveConnectionId()).toBe(activeId);
      const session = await manager.getSession();
      expect(await session.json()).toMatchObject({ activeConnectionId: primaryId, user: { role: "Admin" } });
    });

    test(`@admin A rejected connection switch preserves the active connection and can be retried`, async ({ page }) => {
      await manager.openDropdown();
      const primaryId = await manager.getConnectionId(ADMIN_USERNAME);
      const activeId = await manager.getConnectionId(READ_WRITE_USERNAME);
      expect(primaryId).toBeTruthy();
      expect(activeId).toBeTruthy();
      const currentSession = await manager.getSession();
      expect(currentSession.ok()).toBe(true);
      const unchangedSession = await currentSession.json();
      expect(unchangedSession).toMatchObject({ activeConnectionId: activeId, user: { role: user.ReadWrite } });
      let updates = 0;
      await page.route("**/api/auth/session", async (route) => {
        if (route.request().method() !== "POST") {
          await route.continue();
          return;
        }
        updates += 1;
        if (updates === 1) {
          await route.fulfill({ json: { ...unchangedSession, connectionUpdateAccepted: false } });
        } else {
          await route.continue();
        }
      });
      await manager.selectConnection(ADMIN_USERNAME);
      await expect(manager.errorToast("Failed to switch connection")).toBeVisible();
      await manager.openDropdown();
      await expect(manager.activeMarkerForUser(READ_WRITE_USERNAME)).toHaveCount(1);
      await expect(manager.activeMarkerForUser(ADMIN_USERNAME)).toHaveCount(0);
      const rejectedSession = await manager.getSession();
      expect(rejectedSession.ok()).toBe(true);
      expect(await rejectedSession.json()).toMatchObject({ activeConnectionId: activeId, user: { role: user.ReadWrite } });

      const retriedUpdate = manager.waitForSessionUpdate();
      await manager.selectConnection(ADMIN_USERNAME);
      expect(await (await retriedUpdate).json()).toMatchObject({ activeConnectionId: primaryId, user: { role: "Admin" } });
      await manager.openDropdown();
      await expect(manager.activeMarkerForUser(ADMIN_USERNAME)).toHaveCount(1);
      await expect(manager.activeMarkerForUser(READ_WRITE_USERNAME)).toHaveCount(0);
      expect(updates).toBe(2);
    });

    for (const retryUser of [ADMIN_USERNAME, READ_WRITE_USERNAME]) {
      test(`@admin An unconfirmed switch hides the active marker until ${retryUser} is confirmed`, async ({ page }) => {
        await manager.openDropdown();
        const primaryId = await manager.getConnectionId(ADMIN_USERNAME);
        const previousId = await manager.getConnectionId(READ_WRITE_USERNAME);
        if (!primaryId || !previousId) throw new Error("Expected both connection IDs");
        let updates = 0;
        await page.route("**/api/auth/session", async route => {
          if (route.request().method() !== "POST") return route.continue();
          updates += 1;
          if (updates !== 1) return route.continue();
          const response = await route.fetch();
          if (!response.ok()) throw new Error(`Session update returned HTTP ${response.status()}`);
          const session = await response.json();
          delete session.connectionUpdateAccepted;
          return route.fulfill({ response, json: session });
        });

        await manager.selectConnection(ADMIN_USERNAME);
        await expect(manager.errorToast("Failed to switch connection")).toBeVisible();
        await manager.openDropdown();
        await expect(manager.activeMarkerForUser(ADMIN_USERNAME)).toHaveCount(0);
        await expect(manager.activeMarkerForUser(READ_WRITE_USERNAME)).toHaveCount(0);
        await expect(manager.addConnectionButton).toBeEnabled();
        await expect(new GraphPage(page).graphPage).toHaveAttribute("aria-busy", "true");
        const session = await manager.getSession();
        expect(session.ok()).toBe(true);
        expect(await session.json()).toMatchObject({ activeConnectionId: primaryId });

        const retry = manager.waitForSessionUpdate();
        await manager.selectConnection(retryUser);
        expect(await (await retry).json()).toMatchObject({
          activeConnectionId: retryUser === ADMIN_USERNAME ? primaryId : previousId,
          connectionUpdateAccepted: true,
        });
        await manager.openDropdown();
        await expect(manager.activeMarkerForUser(retryUser)).toHaveCount(1);
        await expect(new GraphPage(page).graphPage).toHaveAttribute("aria-busy", "false");
        expect(updates).toBe(2);
      });
    }

    test("@admin connection switches are mirrored across browser tabs and reloads", async ({ page }) => {
      await expect(manager.currentUser).toHaveText(READ_WRITE_USERNAME);
      const otherPage = await page.context().newPage();
      try {
        const otherManager = new ConnectionManagerComponent(otherPage);
        await otherPage.goto(urls.graphUrl);
        await expect(otherManager.currentUser).toHaveText(READ_WRITE_USERNAME);

        await otherManager.openDropdown();
        await otherManager.selectConnection(ADMIN_USERNAME);
        await expect(otherManager.currentUser).toHaveText(ADMIN_USERNAME);
        await expect(manager.currentUser).toHaveText(ADMIN_USERNAME);

        for (const tab of [manager, otherManager]) {
          await tab.openDropdown();
          await expect(tab.activeMarkerForUser(ADMIN_USERNAME)).toHaveCount(1);
          await expect(tab.activeMarkerForUser(READ_WRITE_USERNAME)).toHaveCount(0);
          await tab.closeDropdown();
        }

        await page.reload();
        await expect(manager.currentUser).toHaveText(ADMIN_USERNAME);
        await manager.openDropdown();
        await expect(manager.activeMarkerForUser(ADMIN_USERNAME)).toHaveCount(1);
        await manager.closeDropdown();

        await otherPage.reload();
        await expect(otherManager.currentUser).toHaveText(ADMIN_USERNAME);
        await otherManager.openDropdown();
        await expect(otherManager.activeMarkerForUser(ADMIN_USERNAME)).toHaveCount(1);
      } finally {
        await otherPage.close();
      }
    });

    test("@admin a delayed session read cannot overwrite a newer connection update", async ({ page }) => {
      await manager.openDropdown();
      const primaryId = await manager.getConnectionId(ADMIN_USERNAME);
      const targetId = await manager.getConnectionId(READ_WRITE_USERNAME);
      if (!primaryId || !targetId) throw new Error("Expected both connection IDs");
      const initialUpdate = manager.waitForSessionUpdate();
      await manager.selectConnection(ADMIN_USERNAME);
      expect((await initialUpdate).ok()).toBe(true);

      const otherPage = await page.context().newPage();
      const staleStarted = Promise.withResolvers<void>();
      const releaseStale = Promise.withResolvers<void>();
      let staleRead: Promise<string> | null = null;
      try {
        const otherManager = new ConnectionManagerComponent(otherPage);
        const [otherSync] = await Promise.all([
          otherManager.waitForSessionUpdate(),
          otherPage.goto(urls.graphUrl),
        ]);
        const syncedSession: { activeConnectionId: string } = await otherSync.json();
        expect(syncedSession.activeConnectionId === primaryId).toBe(true);
        await page.route(url => url.pathname === "/api/auth/session" && url.searchParams.has("stale_session_probe"), async route => {
          try {
            const response = await route.fetch();
            expect(response.headersArray().some(header =>
              header.name.toLowerCase() === "set-cookie"
              && /^(?:__Secure-)?authjs\.session-token(?:\.\d+)?=/.test(header.value)
            )).toBe(true);
            staleStarted.resolve();
            await releaseStale.promise;
            await route.fulfill({ response });
          } catch (error) {
            staleStarted.reject(error);
            throw error;
          }
        });
        staleRead = page.evaluate(async () => {
          const response = await fetch("/api/auth/session?stale_session_probe=1");
          if (!response.ok) throw new Error(`Session read returned HTTP ${response.status}`);
          const session: { activeConnectionId: string } = await response.json();
          return session.activeConnectionId;
        });
        await staleStarted.promise;
        await otherManager.openDropdown();
        const update = otherManager.waitForSessionUpdate();
        await otherManager.selectConnection(READ_WRITE_USERNAME);
        const updatedSession: { activeConnectionId: string; connectionUpdateAccepted: boolean } = await (await update).json();
        expect(updatedSession.activeConnectionId === targetId && updatedSession.connectionUpdateAccepted).toBe(true);
        const beforeRelease: { activeConnectionId: string } = await (await otherManager.getSession()).json();
        expect(beforeRelease.activeConnectionId === targetId).toBe(true);
        releaseStale.resolve();
        expect(await staleRead === primaryId).toBe(true);
        const afterRelease: { activeConnectionId: string } = await (await otherManager.getSession()).json();
        expect(afterRelease.activeConnectionId === targetId, "A stale read must not undo the newer connection update").toBe(true);
      } finally {
        releaseStale.resolve();
        if (staleRead) await Promise.allSettled([staleRead]);
        await otherPage.close();
      }
    });

    for (const targetPresent of [true, false]) {
      test(`@admin discovery follows a changed session when its active connection is ${targetPresent ? "present" : "missing"}`, async ({ page }) => {
        await manager.openDropdown();
        const targetId = await manager.getConnectionId(READ_WRITE_USERNAME);
        if (!targetId) throw new Error("Expected the target connection");
        const initialUpdate = manager.waitForSessionUpdate();
        await manager.selectConnection(ADMIN_USERNAME);
        expect((await initialUpdate).ok()).toBe(true);

        const otherPage = await page.context().newPage();
        const staleGate = Promise.withResolvers<void>();
        const staleStarted = Promise.withResolvers<void>();
        let discoveries = 0;
        let signOuts = 0;
        try {
          const otherManager = new ConnectionManagerComponent(otherPage);
          const [otherSync] = await Promise.all([
            otherManager.waitForSessionUpdate(),
            otherPage.goto(urls.graphUrl),
          ]);
          expect(otherSync.ok()).toBe(true);
          page.on("request", request => {
            if (new URL(request.url()).pathname === "/api/auth/signout") signOuts += 1;
          });
          await page.route("**/api/connections", async route => {
            if (route.request().method() !== "GET") return route.continue();
            discoveries += 1;
            if (discoveries === 1) {
              staleStarted.resolve();
              await staleGate.promise;
              return route.fulfill({ json: { connections: [] } });
            }
            if (targetPresent) return route.continue();
            const response = await route.fetch();
            if (!response.ok()) throw new Error(`Connection list returned HTTP ${response.status()}`);
            const body: { connections: { id: string }[] } = await response.json();
            body.connections = body.connections.filter(connection => connection.id !== targetId);
            return route.fulfill({ response, json: body });
          });
          await page.reload();
          await staleStarted.promise;
          await otherManager.openDropdown();
          const update = otherManager.waitForSessionUpdate();
          await otherManager.selectConnection(READ_WRITE_USERNAME);
          expect(await (await update).json()).toMatchObject({
            activeConnectionId: targetId,
            connectionUpdateAccepted: true,
          });
          await page.evaluate(() => {
            const channel = new BroadcastChannel("next-auth");
            channel.postMessage({ event: "session", data: { trigger: "getSession" } });
            channel.close();
          });
          await expect(manager.currentUser).toHaveText(READ_WRITE_USERNAME);
          await expect.poll(() => discoveries).toBe(2);
          staleGate.resolve();

          if (targetPresent) {
            await manager.openDropdown();
            await expect(manager.activeMarkerForUser(READ_WRITE_USERNAME)).toHaveCount(1);
            await expect(new GraphPage(page).graphPage).toHaveAttribute("aria-busy", "false");
          } else {
            await expect(manager.errorToast("Active connection is unavailable")).toBeVisible();
            await expect(new GraphPage(page).graphPage).toHaveAttribute("aria-busy", "true");
            await manager.openDropdown();
            await expect(manager.activeMarkerForUser(ADMIN_USERNAME)).toHaveCount(0);
            await expect(manager.addConnectionButton).toBeEnabled();
          }
          expect(signOuts).toBe(0);
          expect((await manager.getSession()).ok()).toBe(true);
        } finally {
          staleGate.resolve();
          await otherPage.close();
        }
      });
    }

    test(`@admin Verify the selected connection persists across reload with both connections present`, async () => {
      await manager.openDropdown();
      const primaryId = await manager.getConnectionId(ADMIN_USERNAME);
      expect(primaryId).toBeTruthy();
      const sessionUpdate = manager.waitForSessionUpdate();
      await manager.selectConnection(ADMIN_USERNAME);
      const updatedSession = await sessionUpdate;
      expect(updatedSession.ok()).toBe(true);
      expect(await updatedSession.json()).toMatchObject({ activeConnectionId: primaryId, user: { role: "Admin" } });
      await expect.poll(() => manager.getLastActiveConnectionId()).toBe(primaryId);
      const persistedSession = manager.waitForSessionUpdate();
      await manager.refreshPage();
      const persisted = await persistedSession;
      expect(persisted.ok()).toBe(true);
      expect(await persisted.json()).toMatchObject({ activeConnectionId: primaryId, user: { role: "Admin" } });
      await manager.openDropdown();
      await expect(manager.connectionItems).toHaveCount(2);
      await expect(manager.activeMarkerForUser(ADMIN_USERNAME)).toHaveCount(1);
      await expect(manager.connectionForUser(READ_WRITE_USERNAME)).toContainText(user.ReadWrite);
    });

    test(`@admin Verify removing an inactive connection preserves the active one across reload`, async () => {
      await manager.openDropdown();
      const primaryId = await manager.getConnectionId(ADMIN_USERNAME);
      expect(primaryId).toBeTruthy();
      const switchedSession = manager.waitForSessionUpdate();
      await manager.selectConnection(ADMIN_USERNAME);
      expect(await (await switchedSession).json()).toMatchObject({ activeConnectionId: primaryId, user: { role: "Admin" } });
      await manager.openDropdown();
      await manager.requestRemoval(READ_WRITE_USERNAME);
      await expect(manager.logoutDialog).toContainText("other connections will remain active");
      await manager.confirmRemoval();
      await expect(manager.logoutDialog).toBeHidden();
      await expect(manager.connectionItems).toHaveCount(1);
      await expect(manager.activeMarkerForUser(ADMIN_USERNAME)).toHaveCount(1);
      // The reload below closes the menu; after the removal dialog, Escape leaves it open.
      const restoredSession = manager.waitForSessionUpdate();
      await manager.refreshPage();
      const restored = await restoredSession;
      expect(restored.ok()).toBe(true);
      expect(await restored.json()).toMatchObject({ activeConnectionId: primaryId, user: { role: "Admin" } });
      await manager.openDropdown();
      await expect(manager.connectionItems).toHaveCount(1);
      await expect(manager.connectionForUser(ADMIN_USERNAME)).toContainText("Admin");
    });

    test(`@admin Verify cancelling a removal keeps the connection and confirming it removes only that one`, async ({ page }) => {
      const deleteRequests: string[] = [];
      page.on("request", (request) => {
        const { pathname } = new URL(request.url());
        if (request.method() === "DELETE" && pathname.startsWith("/api/connections/")) deleteRequests.push(pathname);
      });
      await manager.openDropdown();
      const primaryId = await manager.getConnectionId(ADMIN_USERNAME);
      const secondaryId = await manager.getConnectionId(READ_WRITE_USERNAME);
      expect(primaryId).toBeTruthy();
      expect(secondaryId).toBeTruthy();
      await manager.requestRemoval(ADMIN_USERNAME);
      await expect(manager.logoutDialog).toContainText("other connections will remain active");
      await manager.cancelRemoval();
      await expect(manager.logoutDialog).toBeHidden();
      await expect(manager.connectionItems).toHaveCount(2);
      await expect(manager.activeMarkerForUser(READ_WRITE_USERNAME)).toHaveCount(1);
      expect(deleteRequests).toEqual([]);
      const keptSession = await manager.getSession();
      expect(keptSession.ok()).toBe(true);
      expect(await keptSession.json()).toMatchObject({ activeConnectionId: secondaryId, user: { role: user.ReadWrite } });
      await manager.requestRemoval(ADMIN_USERNAME);
      await manager.confirmRemoval();
      await expect(manager.logoutDialog).toBeHidden();
      await expect(manager.connectionItems).toHaveCount(1);
      await expect(manager.connectionForUser(ADMIN_USERNAME)).toHaveCount(0);
      await expect(manager.activeMarkerForUser(READ_WRITE_USERNAME)).toHaveCount(1);
      expect(deleteRequests).toEqual([`/api/connections/${primaryId}`]);
      const session = await manager.getSession();
      expect(session.ok()).toBe(true);
      expect(await session.json()).toMatchObject({ activeConnectionId: secondaryId, user: { role: user.ReadWrite } });
    });

    test(`@admin Verify a failed removal retains both connections and retry switches to the remaining one`, async ({ page }) => {
      let attempts = 0;
      let replacementUpdateStarted = false;
      const releaseReplacementUpdate = Promise.withResolvers<void>();
      await page.route("**/api/connections/*", async (route) => {
        if (route.request().method() !== "DELETE") {
          await route.continue();
          return;
        }
        attempts += 1;
        if (attempts === 1) {
          await route.fulfill({ status: 404, json: { message: "Connection not found" } });
        } else {
          await route.continue();
        }
      });
      await page.route("**/api/auth/session", async route => {
        if (route.request().method() === "POST" && attempts === 2) {
          replacementUpdateStarted = true;
          await releaseReplacementUpdate.promise;
        }
        await route.continue();
      });
      await manager.openDropdown();
      const primaryId = await manager.getConnectionId(ADMIN_USERNAME);
      expect(primaryId).toBeTruthy();
      try {
        await manager.requestRemoval(READ_WRITE_USERNAME);
        await manager.confirmRemoval();
        await expect(manager.logoutDialog).toBeHidden();
        await expect(manager.errorToast("Failed to remove connection")).toBeVisible();
        await expect(manager.connectionItems).toHaveCount(2);
        await expect(manager.activeMarkerForUser(READ_WRITE_USERNAME)).toHaveCount(1);
        await manager.requestRemoval(READ_WRITE_USERNAME);
        await manager.confirmRemoval();
        await expect(manager.logoutDialog).toBeHidden();
        await expect(manager.connectionItems).toHaveCount(1);
        await expect.poll(() => replacementUpdateStarted).toBe(true);
        await expect(manager.activeMarkerForUser(ADMIN_USERNAME)).toHaveCount(0);
        const update = manager.waitForSessionUpdate();
        releaseReplacementUpdate.resolve();
        expect((await update).ok()).toBe(true);
        await expect(manager.activeMarkerForUser(ADMIN_USERNAME)).toHaveCount(1);
        const session = await manager.getSession();
        expect(session.ok()).toBe(true);
        expect(await session.json()).toMatchObject({ activeConnectionId: primaryId, user: { role: "Admin" } });
        expect(attempts).toBe(2);
      } finally {
        releaseReplacementUpdate.resolve();
      }
    });
  });
});
