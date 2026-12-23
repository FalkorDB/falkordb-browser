import { expect, test } from "../infra/coverage";
import urls from "../config/urls.json";
import ChatComponent from "../logic/POM/chatComponent";
import ConnectionManagerComponent from "../logic/POM/connectionManagerComponent";
import GraphPage from "../logic/POM/graphPage";
import HeaderComponent from "../logic/POM/headerComponent";
import LoginPage from "../logic/POM/loginPage";
import SettingsTabsPage from "../logic/POM/settingsTabsPage";
import SettingsUsersPage from "../logic/POM/settingsUsersPage";
import { getRandomString } from "../infra/utils";
import { REAUTHENTICATION_HANDOFF_COOKIE } from "../../lib/reauthentication-handoff.ts";
import type { Page } from "@playwright/test";

async function login(page: Page, origin: string, connection: { host: string; port: number }): Promise<void> {
  const csrf = await (await page.request.get(`${origin}/api/auth/csrf`)).json();
  const response = await page.request.post(`${origin}/api/auth/callback/credentials`, {
    headers: { Origin: origin, "X-Auth-Return-Redirect": "1" },
    form: {
      csrfToken: csrf.csrfToken, callbackUrl: `${origin}/graph`, host: connection.host,
      port: String(connection.port), username: "default", password: "", tls: "false",
    },
  });
  expect(response.ok(), await response.text()).toBe(true);
}

async function notifySessionChanged(page: Page, trigger: "signout" | "getSession"): Promise<void> {
  await page.evaluate(value => {
    const channel = new BroadcastChannel("next-auth");
    channel.postMessage({ event: "session", data: { trigger: value } });
    channel.close();
  }, trigger);
}

for (const invalidation of ["invalid-session", "empty-discovery"] as const) {
  test(`@admin ${invalidation} in another tab waits for a pending password change`, async ({ page }, testInfo) => {
    const origin = new URL(testInfo.project.use.baseURL ?? urls.localHost).origin;
    const initial = await (await page.request.get(`${origin}/api/auth/session`)).json();
    const database = { host: initial.user.host, port: initial.user.port };
    await login(page, origin, database);
    const id: string = (await (await page.request.get(`${origin}/api/auth/session`)).json()).activeConnectionId;
    const username = getRandomString("crossTabPassword");
    const connection = { host: "remote.example.test", port: 6380, username, tls: true };
    const target = `/login?host=${connection.host}&port=${connection.port}&username=${username}&tls=true&signedOut=true`;
    const received = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const callbacks: string[] = [];
    const context = page.context();
    try {
      await page.addInitScript(activeId => {
        localStorage.setItem("tutorial", "false");
        localStorage.setItem("whatsNewSeen", "v999.0.0");
        localStorage.setItem("lastActiveConnectionId", activeId);
      }, id);
      await page.route(/\/api\/user(?:\/.*)?$/, async route => {
        if (route.request().method() === "GET") {
          await route.fulfill({ json: { result: [{ username, role: "Admin", keys: ["*"] }] } });
        } else if (route.request().method() === "PATCH") {
          received.resolve();
          await release.promise;
          await route.fulfill({
            json: { message: "User updated", requiresReauthentication: true, aclSaveStatus: "saved", reauthenticationConnection: connection },
            headers: { "Set-Cookie": `${REAUTHENTICATION_HANDOFF_COOKIE}=opaque-${username}; Path=/api/auth; HttpOnly; SameSite=Lax; Max-Age=300` },
          });
        } else {
          await route.fallback();
        }
      });
      await context.route("**/api/auth/signout*", async route => {
        const callback = new URLSearchParams(route.request().postData() ?? "").get("callbackUrl") ?? "";
        callbacks.push(callback);
        const handoff = (await context.cookies()).find(cookie => cookie.name === REAUTHENTICATION_HANDOFF_COOKIE);
        await context.clearCookies();
        if (handoff) await context.addCookies([handoff]);
        await route.fulfill({ json: { url: new URL(callback, origin).toString() } });
      });
      await page.goto(`${origin}/graph`);
      const manager = new ConnectionManagerComponent(page);
      await manager.openDropdown();
      await expect(manager.activeMarkerForId(id)).toHaveCount(1);
      await manager.closeDropdown();
      await new HeaderComponent(page).openSettings();
      const users = new SettingsUsersPage(page);
      await users.navigateToUserTab();
      await users.startEditUser(username, { password: "NewPassword1!" });
      await received.promise;

      const otherTab = await context.newPage();
      const path = invalidation === "invalid-session" ? "/api/connection-info" : "/api/connections";
      await otherTab.route(`**${path}`, route => invalidation === "invalid-session"
        ? route.fulfill({ status: 401, headers: { "X-Session-Invalid": "1" }, json: { message: "Session expired", code: "SESSION_INVALID" } })
        : route.fulfill({ json: { connections: [] } }));
      const observed = otherTab.waitForResponse(response => new URL(response.url()).pathname === path);
      await otherTab.goto(`${origin}/settings`);
      await observed;
      await otherTab.waitForLoadState("networkidle");
      expect(callbacks).toEqual([]);
      await expect(page).toHaveURL(url => url.pathname === "/settings");

      release.resolve();
      await expect(new LoginPage(page).usernameField).toHaveValue(username);
      await expect(page).toHaveURL(url => url.pathname === "/login");
      expect(new URL(page.url()).searchParams.has("host")).toBe(false);
      expect(new URL(page.url()).searchParams.has("username")).toBe(false);
      if (invalidation === "invalid-session") {
        await expect(otherTab).toHaveURL(url => url.pathname === "/login");
      }
      expect(callbacks[0]).toBe(target);
    } finally {
      release.resolve();
      await context.unrouteAll({ behavior: "wait" });
      await page.unrouteAll({ behavior: "wait" });
    }
  });
}

test("@admin a popup does not inherit the reauthentication target after automatic logout fails", async ({ page }, testInfo) => {
  const origin = new URL(testInfo.project.use.baseURL ?? urls.localHost).origin;
  const initial = await (await page.request.get(`${origin}/api/auth/session`)).json();
  await login(page, origin, { host: initial.user.host, port: initial.user.port });
  const id: string = (await (await page.request.get(`${origin}/api/auth/session`)).json()).activeConnectionId;
  const username = getRandomString("crossTabFailure");
  const connection = { host: "remote.example.test", port: 6380, username, tls: true };
  const context = page.context();
  const callbacks: string[] = [];
  let signOuts = 0;
  let signedOut = false;
  try {
    await page.addInitScript(activeId => {
      localStorage.setItem("tutorial", "false");
      localStorage.setItem("whatsNewSeen", "v999.0.0");
      localStorage.setItem("lastActiveConnectionId", activeId);
    }, id);
    await page.route(/\/api\/user(?:\/.*)?$/, async route => {
      if (route.request().method() === "GET") {
        await route.fulfill({ json: { result: [{ username, role: "Admin", keys: ["*"] }] } });
      } else if (route.request().method() === "PATCH") {
        await route.fulfill({ json: { message: "User updated", requiresReauthentication: true, aclSaveStatus: "saved", reauthenticationConnection: connection } });
      } else {
        await route.fallback();
      }
    });
    await context.route("**/api/auth/session*", async route => {
      if (signedOut) await route.fulfill({ json: null });
      else await route.fallback();
    });
    await context.route("**/api/auth/signout*", async route => {
      signOuts += 1;
      if (signOuts === 1) {
        await route.abort("failed");
        return;
      }
      const callback = new URLSearchParams(route.request().postData() ?? "").get("callbackUrl") ?? "";
      callbacks.push(callback);
      signedOut = true;
      await context.clearCookies();
      await route.fulfill({ json: { url: new URL(callback, origin).toString() } });
    });
    await page.goto(`${origin}/graph`);
    const manager = new ConnectionManagerComponent(page);
    await manager.openDropdown();
    await expect(manager.activeMarkerForId(id)).toHaveCount(1);
    await manager.closeDropdown();
    await new HeaderComponent(page).openSettings();
    const otherTab = await context.newPage();
    await otherTab.goto(`${origin}/settings`);
    const users = new SettingsUsersPage(page);
    await users.navigateToUserTab();
    await page.evaluate(() => sessionStorage.setItem("passwordChangeLogoutTarget", "/login?host=stale.example.test"));
    await users.editUser(username, { password: "NewPassword1!" });
    await expect(users.warningToastDescription.filter({ hasText: /automatic sign-out failed/ })).toBeVisible();
    expect(await page.evaluate(() => sessionStorage.getItem("passwordChangeLogoutTarget"))).toBeNull();
    const popupPromise = page.waitForEvent("popup");
    await page.evaluate(url => { window.open(url, "_blank"); }, `${origin}/settings`);
    const popup = await popupPromise;
    await popup.waitForLoadState("networkidle");
    await otherTab.route(/\/api\/connection-info$/, route => signedOut
      ? route.fallback()
      : route.fulfill({ status: 401, headers: { "X-Session-Invalid": "1" }, json: { message: "Session expired", code: "SESSION_INVALID" } }));
    await otherTab.reload();
    await expect(new LoginPage(page).usernameField).toHaveValue(username);
    await expect(page).toHaveURL(url => url.pathname === "/login");
    expect(new URL(page.url()).searchParams.has("host")).toBe(false);
    expect(new URL(page.url()).searchParams.has("username")).toBe(false);
    await expect(otherTab).toHaveURL(url => url.pathname === "/login");
    expect(new URL(otherTab.url()).searchParams.has("username")).toBe(false);
    await expect.poll(() => {
      const url = new URL(popup.url());
      return `${url.pathname}${url.search}`;
    }).toBe("/login");
    await expect(new LoginPage(popup).passwordChangedMessage).toBeHidden();
    expect(callbacks).toEqual(["/login"]);
  } finally {
    await context.unrouteAll({ behavior: "wait" });
    await page.unrouteAll({ behavior: "wait" });
  }
});

for (const outcome of ["confirmed", "unknown", "failed", "other-user"] as const) {
  test(`@admin a ${outcome} password change finishing after a switch preserves the new session`, async ({ page }, testInfo) => {
    const origin = new URL(testInfo.project.use.baseURL ?? urls.localHost).origin;
    const initial = await (await page.request.get(`${origin}/api/auth/session`)).json();
    const connection = { host: initial.user.host, port: initial.user.port };
    await login(page, origin, connection);
    const originalId: string = (await (await page.request.get(`${origin}/api/auth/session`)).json()).activeConnectionId;
    const replacement = await page.request.post(`${origin}/api/connections`, {
      headers: { Origin: origin },
      data: { ...connection, host: connection.host === "localhost" ? "127.0.0.1" : "localhost", username: "default", password: "", tls: false },
    });
    expect(replacement.status(), await replacement.text()).toBe(201);
    const replacementId: string = (await replacement.json()).connection.id;
    const username = getRandomString("passwordOwner");
    const manager = new ConnectionManagerComponent(page);
    const users = new SettingsUsersPage(page);
    const patchReceived = Promise.withResolvers<void>();
    const releasePatch = Promise.withResolvers<void>();
    let signOuts = 0;
    let saves = 0;
    try {
      await page.addInitScript(id => {
        localStorage.setItem("tutorial", "false");
        localStorage.setItem("whatsNewSeen", "v999.0.0");
        localStorage.setItem("lastActiveConnectionId", id);
      }, originalId);
      await page.route(/\/api\/user(?:\/.*)?$/, async route => {
        if (route.request().url().endsWith("/api/user/save")) {
          saves += 1;
          await route.fulfill({ json: { message: "Saved" } });
        } else if (route.request().method() === "GET") {
          await route.fulfill({ json: { result: [{ username, role: "Admin", keys: ["*"] }] } });
        } else if (route.request().method() === "PATCH") {
          expect(route.request().headers()["x-connection-id"]).toBe(originalId);
          patchReceived.resolve();
          await releasePatch.promise;
          await route.fulfill({ status: outcome === "failed" ? 400 : outcome === "unknown" ? 202 : 200, json: outcome === "other-user" ? {
            message: "User updated", requiresReauthentication: false,
          } : outcome === "failed" ? {
            message: "Password change failed",
          } : {
            message: "Password change response",
            requiresReauthentication: true,
            passwordChangeStatus: outcome === "unknown" ? "unknown" : "changed",
            aclSaveStatus: outcome === "unknown" ? "unknown" : "saved",
            reauthenticationConnection: { ...connection, username, tls: false },
          } });
        } else {
          await route.fallback();
        }
      });
      await page.route("**/api/auth/signout*", async route => {
        signOuts += 1;
        await route.fulfill({ json: { url: `${origin}/login` } });
      });
      await page.goto(`${origin}/graph`);
      await manager.openDropdown();
      await expect(manager.activeMarkerForId(originalId)).toHaveCount(1);
      await manager.closeDropdown();
      await new HeaderComponent(page).openSettings();
      await users.navigateToUserTab();
      await users.startEditUser(username, { password: "NewPassword1!" });
      await patchReceived.promise;
      await users.closeUserForm();
      const update = manager.waitForSessionUpdate();
      await manager.selectConnectionById(replacementId);
      expect((await update).ok()).toBe(true);
      const replacementHost = connection.host === "localhost" ? "127.0.0.1" : "localhost";
      await expect(page.getByText(`${replacementHost}:${connection.port}`, { exact: true })).toBeVisible();
      releasePatch.resolve();
      await expect(users.warningToastDescription).toContainText(
        outcome === "failed" || outcome === "other-user" ? username : `${username}@${connection.host}:${connection.port}`,
      );
      await expect(users.warningToastDescription).toContainText(
        outcome === "other-user" ? "not saved to disk" : outcome === "failed" ? "failed (HTTP 400)" : outcome === "unknown" ? "may or may not have changed" : "changed after you switched connections",
      );
      expect(signOuts).toBe(0);
      expect(saves).toBe(0);
      expect((await (await manager.getSession()).json()).activeConnectionId).toBe(replacementId);
      await expect(page).toHaveURL(url => url.pathname === "/settings");
    } finally {
      releasePatch.resolve();
      await page.unrouteAll({ behavior: "wait" });
      const removed = await page.request.delete(`${origin}/api/connections/${replacementId}`, {
        headers: { Origin: origin },
      });
      expect(removed.ok(), await removed.text()).toBe(true);
      expect((await manager.signOutSession()).ok()).toBe(true);
    }
  });
}

test("@admin an unacknowledged switch blocks queries until explicitly recovered", async ({ page }, testInfo) => {
  const origin = new URL(testInfo.project.use.baseURL ?? urls.localHost).origin;
  const session = await page.request.get(`${origin}/api/auth/session`);
  expect(session.ok()).toBe(true);
  const { user } = await session.json();
  const connection = { host: user.host, port: user.port };
  await login(page, origin, connection);
  const current = await (await page.request.get(`${origin}/api/auth/session`)).json();
  const originalId: string = current.activeConnectionId;
  const added = await page.request.post(`${origin}/api/connections`, {
    headers: { Origin: origin },
    data: { ...connection, username: "default", password: "", tls: false },
  });
  expect(added.status(), await added.text()).toBe(201);
  const replacementId: string = (await added.json()).connection.id;
  const graphName = getRandomString("unconfirmed-switch");
  const manager = new ConnectionManagerComponent(page);
  const graph = new GraphPage(page);
  let graphCreated = false;
  const queryOwners: (string | null)[] = [];
  const udfOwners: (string | null)[] = [];
  try {
    const created = await page.request.post(`${origin}/api/graph/${encodeURIComponent(graphName)}`, {
      headers: { Origin: origin, "X-Connection-Id": originalId },
    });
    expect(created.ok(), await created.text()).toBe(true);
    graphCreated = true;
    await page.addInitScript(id => {
      localStorage.setItem("tutorial", "false");
      localStorage.setItem("whatsNewSeen", "v999.0.0");
      localStorage.setItem("lastActiveConnectionId", id);
    }, originalId);
    await page.goto(`${origin}/graph`);
    await graph.selectGraphByName(graphName);
    await graph.insertQuery("RETURN 1");
    await manager.openDropdown();
    await expect(manager.activeMarkerForId(originalId)).toHaveCount(1);
    let stripped = false;
    await page.route("**/api/auth/session", async route => {
      if (route.request().method() !== "POST" || stripped) return route.fallback();
      stripped = true;
      const response = await route.fetch();
      const updated = await response.json();
      delete updated.connectionUpdateAccepted;
      await route.fulfill({ response, json: updated });
    });
    page.on("request", request => {
      if (new URL(request.url()).pathname === "/api/udf") {
        udfOwners.push(request.headers()["x-connection-id"] ?? null);
      }
    });
    const update = manager.waitForSessionUpdate();
    await manager.selectConnectionById(replacementId);
    expect((await update).ok()).toBe(true);
    expect(stripped).toBe(true);
    expect((await (await manager.getSession()).json()).activeConnectionId).toBe(replacementId);
    await expect(manager.errorToast("Connection unavailable")).toBeVisible();
    page.on("request", request => {
      const url = new URL(request.url());
      if (url.pathname === `/api/graph/${graphName}` && request.method() === "POST") {
        queryOwners.push(url.searchParams.get("connectionId"));
      }
    });
    await expect(graph.editorRun).toBeDisabled();
    await expect(graph.inertEditorContainer).toHaveCount(1);
    expect(udfOwners).toHaveLength(0);
    await graph.pressKey("Control+Enter");
    expect(queryOwners).toHaveLength(0);
    const retry = manager.waitForSessionUpdate();
    await manager.selectConnectionById(replacementId);
    expect((await retry).ok()).toBe(true);
    await manager.openDropdown();
    await expect(manager.activeMarkerForId(replacementId)).toHaveCount(1);
    await manager.closeDropdown();
    await expect.poll(() => udfOwners).toContain(replacementId);
    await graph.selectGraphByName(graphName);
    await graph.insertQuery("RETURN 1");
    await graph.clickEditorRun();
    await expect.poll(() => queryOwners).toContain(replacementId);
  } finally {
    if (graphCreated) {
      const deleted = await page.request.delete(`${origin}/api/graph/${encodeURIComponent(graphName)}`, {
        headers: { Origin: origin, "X-Connection-Id": originalId },
      });
      expect(deleted.ok(), await deleted.text()).toBe(true);
    }
    const removed = await page.request.delete(`${origin}/api/connections/${replacementId}`, {
      headers: { Origin: origin },
    });
    expect(removed.ok(), await removed.text()).toBe(true);
    expect((await manager.signOutSession()).ok()).toBe(true);
  }
});

test("@admin Chat does not dispatch during an unresolved connection switch", async ({ page }, testInfo) => {
  const origin = new URL(testInfo.project.use.baseURL ?? urls.localHost).origin;
  const session = await page.request.get(`${origin}/api/auth/session`);
  expect(session.ok()).toBe(true);
  const { user } = await session.json();
  const connection = { host: user.host, port: user.port };
  await login(page, origin, connection);
  const originalId: string = (await (await page.request.get(`${origin}/api/auth/session`)).json()).activeConnectionId;
  const added = await page.request.post(`${origin}/api/connections`, {
    headers: { Origin: origin },
    data: { ...connection, username: "default", password: "", tls: false },
  });
  expect(added.status(), await added.text()).toBe(201);
  const replacementId: string = (await added.json()).connection.id;
  const graphName = getRandomString("chat-switch");
  const manager = new ConnectionManagerComponent(page);
  const chat = new ChatComponent(page);
  const held = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  let graphCreated = false;
  let chatRequests = 0;
  let update: ReturnType<ConnectionManagerComponent["waitForSessionUpdate"]> | undefined;
  try {
    const created = await page.request.post(`${origin}/api/graph/${encodeURIComponent(graphName)}`, {
      headers: { Origin: origin, "X-Connection-Id": originalId },
    });
    expect(created.ok(), await created.text()).toBe(true);
    graphCreated = true;
    await page.addInitScript(id => {
      localStorage.setItem("chatModelSource", "local");
      localStorage.setItem("model", "gpt-4o-mini");
      localStorage.setItem("tutorial", "false");
      localStorage.setItem("whatsNewSeen", "v999.0.0");
      localStorage.setItem("lastActiveConnectionId", id);
    }, originalId);
    await page.goto(`${origin}/graph`);
    await chat.selectGraphByName(graphName);
    await chat.openChat();
    await chat.fillChatInput("Must not send during switch");
    await page.route("**/api/chat", async route => {
      chatRequests += 1;
      await route.fulfill({ json: { answer: "Unexpected request" } });
    });
    await page.route("**/api/auth/session", async route => {
      if (route.request().method() !== "POST") return route.fallback();
      held.resolve();
      await release.promise;
      await route.continue();
    });
    await manager.selectConnectionById(replacementId);
    await held.promise;
    update = manager.waitForSessionUpdate();
    await chat.pressEnterInChatInput();
    await expect(manager.errorToast("Connection unavailable")).toBeVisible();
    expect(chatRequests).toBe(0);
  } finally {
    release.resolve();
    await page.unrouteAll({ behavior: "wait" });
    if (update) await update;
    if (graphCreated) {
      const deleted = await page.request.delete(`${origin}/api/graph/${encodeURIComponent(graphName)}`, {
        headers: { Origin: origin, "X-Connection-Id": originalId },
      });
      expect(deleted.ok(), await deleted.text()).toBe(true);
    }
    const removed = await page.request.delete(`${origin}/api/connections/${replacementId}`, {
      headers: { Origin: origin },
    });
    expect(removed.ok(), await removed.text()).toBe(true);
    expect((await manager.signOutSession()).ok()).toBe(true);
  }
});

test("@admin Chat discards a response when a connection switch starts", async ({ page }, testInfo) => {
  const origin = new URL(testInfo.project.use.baseURL ?? urls.localHost).origin;
  const session = await page.request.get(`${origin}/api/auth/session`);
  expect(session.ok()).toBe(true);
  const { user } = await session.json();
  const connection = { host: user.host, port: user.port };
  await login(page, origin, connection);
  const originalId: string = (await (await page.request.get(`${origin}/api/auth/session`)).json()).activeConnectionId;
  const added = await page.request.post(`${origin}/api/connections`, {
    headers: { Origin: origin },
    data: { ...connection, username: "default", password: "", tls: false },
  });
  expect(added.status(), await added.text()).toBe(201);
  const replacementId: string = (await added.json()).connection.id;
  const graphName = getRandomString("chat-stale");
  const manager = new ConnectionManagerComponent(page);
  const chat = new ChatComponent(page);
  const chatHeld = Promise.withResolvers<void>();
  const releaseChat = Promise.withResolvers<void>();
  const switchHeld = Promise.withResolvers<void>();
  const releaseSwitch = Promise.withResolvers<void>();
  let graphCreated = false;
  let update: ReturnType<ConnectionManagerComponent["waitForSessionUpdate"]> | undefined;
  try {
    const created = await page.request.post(`${origin}/api/graph/${encodeURIComponent(graphName)}`, {
      headers: { Origin: origin, "X-Connection-Id": originalId },
    });
    expect(created.ok(), await created.text()).toBe(true);
    graphCreated = true;
    await page.addInitScript(id => {
      localStorage.setItem("chatModelSource", "local");
      localStorage.setItem("model", "gpt-4o-mini");
      localStorage.setItem("tutorial", "false");
      localStorage.setItem("whatsNewSeen", "v999.0.0");
      localStorage.setItem("lastActiveConnectionId", id);
    }, originalId);
    await page.goto(`${origin}/graph`);
    await chat.selectGraphByName(graphName);
    await chat.openChat();
    await page.route("**/api/chat", async route => {
      chatHeld.resolve();
      await releaseChat.promise;
      await route.fulfill({ json: { answer: "Stale Chat answer" } });
    });
    await page.route("**/api/auth/session", async route => {
      if (route.request().method() !== "POST") return route.fallback();
      switchHeld.resolve();
      await releaseSwitch.promise;
      await route.continue();
    });
    await chat.fillChatInput("Original question");
    await chat.pressEnterInChatInput();
    await chatHeld.promise;
    await manager.selectConnectionById(replacementId);
    await switchHeld.promise;
    update = manager.waitForSessionUpdate();
    await chat.fillChatInput("Keep this draft");
    await expect(chat.chatSendButton).toBeDisabled();
    releaseChat.resolve();
    await expect(chat.chatSendButton).toBeEnabled();
    await expect(chat.chatMessagesList).not.toContainText("Stale Chat answer");
    await expect(chat.chatInput).toHaveValue("Keep this draft");
  } finally {
    releaseChat.resolve();
    releaseSwitch.resolve();
    await page.unrouteAll({ behavior: "wait" });
    if (update) await update;
    if (graphCreated) {
      const deleted = await page.request.delete(`${origin}/api/graph/${encodeURIComponent(graphName)}`, {
        headers: { Origin: origin, "X-Connection-Id": originalId },
      });
      expect(deleted.ok(), await deleted.text()).toBe(true);
    }
    const removed = await page.request.delete(`${origin}/api/connections/${replacementId}`, {
      headers: { Origin: origin },
    });
    expect(removed.ok(), await removed.text()).toBe(true);
    expect((await manager.signOutSession()).ok()).toBe(true);
  }
});

test("@admin an overlapping switch stays blocked until the older update settles and a retry succeeds", async ({ page }, testInfo) => {
  const origin = new URL(testInfo.project.use.baseURL ?? urls.localHost).origin;
  const session = await page.request.get(`${origin}/api/auth/session`);
  expect(session.ok()).toBe(true);
  const { user } = await session.json();
  const connection = { host: user.host, port: user.port };
  await login(page, origin, connection);
  const originalId: string = (await (await page.request.get(`${origin}/api/auth/session`)).json()).activeConnectionId;
  const ids: string[] = [];
  const graphName = getRandomString("overlapping-switch");
  const manager = new ConnectionManagerComponent(page);
  const graph = new GraphPage(page);
  const held = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const queryOwners: (string | null)[] = [];
  let graphCreated = false;
  try {
    for (let i = 0; i < 2; i += 1) {
      const added = await page.request.post(`${origin}/api/connections`, {
        headers: { Origin: origin },
        data: { ...connection, username: "default", password: "", tls: false },
      });
      expect(added.status(), await added.text()).toBe(201);
      ids.push((await added.json()).connection.id);
    }
    const created = await page.request.post(`${origin}/api/graph/${encodeURIComponent(graphName)}`, {
      headers: { Origin: origin, "X-Connection-Id": originalId },
    });
    expect(created.ok(), await created.text()).toBe(true);
    graphCreated = true;
    await page.addInitScript(id => {
      localStorage.setItem("tutorial", "false");
      localStorage.setItem("whatsNewSeen", "v999.0.0");
      localStorage.setItem("lastActiveConnectionId", id);
    }, originalId);
    await page.goto(`${origin}/graph`);
    await graph.selectGraphByName(graphName);
    let intercepted = false;
    await page.route("**/api/auth/session", async route => {
      if (route.request().method() !== "POST" || intercepted) return route.fallback();
      intercepted = true;
      const response = await route.fetch();
      held.resolve();
      await release.promise;
      await route.fulfill({ response });
    });
    const firstUpdate = manager.waitForSessionUpdate();
    await manager.selectConnectionById(ids[0]);
    await held.promise;
    await manager.selectConnectionById(ids[1]);
    await expect(manager.errorToast("Connection unavailable")).toBeVisible();
    page.on("request", request => {
      const url = new URL(request.url());
      if (url.pathname === `/api/graph/${graphName}` && request.method() === "POST") {
        queryOwners.push(url.searchParams.get("connectionId"));
      }
    });
    await expect(graph.editorRun).toBeDisabled();
    await expect(graph.inertEditorContainer).toHaveCount(1);
    await graph.pressKey("Control+Enter");
    expect(queryOwners).toHaveLength(0);
    release.resolve();
    expect((await firstUpdate).ok()).toBe(true);
    await expect.poll(async () => (await (await manager.getSession()).json()).activeConnectionId).toBe(ids[0]);
    await expect(graph.editorRun).toBeDisabled();
    const retry = manager.waitForSessionUpdate();
    await manager.selectConnectionById(ids[1]);
    expect((await retry).ok()).toBe(true);
    await manager.openDropdown();
    await expect(manager.activeMarkerForId(ids[1])).toHaveCount(1);
    await manager.closeDropdown();
    await graph.selectGraphByName(graphName);
    await graph.insertQuery("RETURN 1");
    await expect(graph.editorRun).toBeEnabled();
    await graph.clickEditorRun();
    await expect.poll(() => queryOwners).toContain(ids[1]);
  } finally {
    release.resolve();
    if (graphCreated) {
      const deleted = await page.request.delete(`${origin}/api/graph/${encodeURIComponent(graphName)}`, {
        headers: { Origin: origin, "X-Connection-Id": originalId },
      });
      expect(deleted.ok(), await deleted.text()).toBe(true);
    }
    for (const id of ids) {
      const removed = await page.request.delete(`${origin}/api/connections/${id}`, { headers: { Origin: origin } });
      expect(removed.ok(), await removed.text()).toBe(true);
    }
    expect((await manager.signOutSession()).ok()).toBe(true);
  }
});

for (const switchConnection of [false, true]) {
  test(`@admin Chat invalidation ${switchConnection ? "after switching preserves the new connection" : "signs out its current connection"}`, async ({ page }, testInfo) => {
    const origin = new URL(testInfo.project.use.baseURL ?? urls.localHost).origin;
    const session = await page.request.get(`${origin}/api/auth/session`);
    expect(session.ok()).toBe(true);
    const { user } = await session.json();
    const connection = { host: user.host, port: user.port };
    await login(page, origin, connection);
    const current = await (await page.request.get(`${origin}/api/auth/session`)).json();
    const originalId: string = current.activeConnectionId;
    const added = await page.request.post(`${origin}/api/connections`, {
      headers: { Origin: origin },
      data: { ...connection, username: "default", password: "", tls: false },
    });
    expect(added.status(), await added.text()).toBe(201);
    const replacementId: string = (await added.json()).connection.id;
    const graph = getRandomString("chat-owner");
    let graphCreated = false;
    let signOuts = 0;
    const manager = new ConnectionManagerComponent(page);
    const chat = new ChatComponent(page);
    try {
      const created = await page.request.post(`${origin}/api/graph/${encodeURIComponent(graph)}`, {
        headers: { Origin: origin, "X-Connection-Id": originalId },
      });
      expect(created.ok(), await created.text()).toBe(true);
      graphCreated = true;
      await page.addInitScript(id => {
        localStorage.setItem("chatModelSource", "local");
        localStorage.setItem("model", "gpt-4o-mini");
        localStorage.setItem("tutorial", "false");
        localStorage.setItem("whatsNewSeen", "v999.0.0");
        localStorage.setItem("lastActiveConnectionId", id);
        const fetchOriginal = window.fetch;
        window.fetch = (input, init) => {
          const url = input instanceof Request ? input.url : String(input);
          const pathname = new URL(url, location.href).pathname;
          if (pathname === "/api/auth/csrf" && Reflect.get(window, "__chatResponseHeaderRead")) {
            Reflect.set(window, "__chatSignOutStarted", true);
          }
          if (pathname !== "/api/chat") return fetchOriginal(input, init);
          Reflect.set(window, "__chatRequestConnection", new Headers(init?.headers).get("X-Connection-Id"));
          return new Promise<Response>(resolve => {
            Reflect.set(window, "__releaseChatResponse", () => {
              const response = new Response('{"code":"SESSION_INVALID"}', {
                status: 401, headers: { "X-Session-Invalid": "1" },
              });
              const get = response.headers.get.bind(response.headers);
              response.headers.get = name => {
                const value = get(name);
                if (name.toLowerCase() === "x-session-invalid") {
                  Reflect.set(window, "__chatResponseHeaderRead", true);
                }
                return value;
              };
              resolve(response);
              queueMicrotask(() => queueMicrotask(() => Reflect.set(window, "__chatResponseProcessed", true)));
            });
          });
        };
      }, originalId);
      await page.route("**/api/auth/signout*", async route => {
        signOuts += 1;
        await route.fulfill({ json: { url: `${origin}/login` } });
      });
      await page.goto(`${origin}/graph`);
      const documentStart = await page.evaluate(() => performance.timeOrigin);
      await chat.selectGraphByName(graph);
      await chat.openChat();
      await chat.fillChatInput("Test ownership");
      await chat.pressEnterInChatInput();
      await expect.poll(() => page.evaluate(() => Reflect.get(window, "__chatRequestConnection"))).toBe(originalId);
      if (switchConnection) {
        const updated = manager.waitForSessionUpdate();
        await manager.selectConnectionById(replacementId);
        expect((await updated).ok()).toBe(true);
        await expect.poll(async () => (await (await manager.getSession()).json()).activeConnectionId).toBe(replacementId);
      }
      expect(await page.evaluate(() => performance.timeOrigin)).toBe(documentStart);
      await page.evaluate(() => Reflect.get(window, "__releaseChatResponse")());
      await page.waitForFunction(() => Reflect.get(window, "__chatResponseProcessed") === true);
      if (switchConnection) {
        expect(await page.evaluate(() => Reflect.get(window, "__chatSignOutStarted"))).not.toBe(true);
        await page.waitForLoadState("networkidle");
        expect(signOuts).toBe(0);
        expect(new URL(page.url()).pathname).toBe("/graph");
      } else {
        await expect.poll(() => signOuts).toBe(1);
      }
    } finally {
      if (graphCreated) {
        const deleted = await page.request.delete(`${origin}/api/graph/${encodeURIComponent(graph)}`, {
          headers: { Origin: origin, "X-Connection-Id": originalId },
        });
        expect(deleted.ok(), await deleted.text()).toBe(true);
      }
      const removed = await page.request.delete(`${origin}/api/connections/${replacementId}`, {
        headers: { Origin: origin },
      });
      expect(removed.ok(), await removed.text()).toBe(true);
      expect((await manager.signOutSession()).ok()).toBe(true);
    }
  });
}

for (const [available, staleList] of [
  [true, "empty"],
  [false, "empty"],
  [true, "nonempty"],
  [false, "nonempty"],
] as const) {
  test(`@admin stale ${staleList} discovery reconciles a changed session when its connection is ${available ? "available" : "missing"}`, async ({ page }, testInfo) => {
    const origin = new URL(testInfo.project.use.baseURL ?? urls.localHost).origin;
    const initial = await (await page.request.get(`${origin}/api/auth/session`)).json();
    const connection = { host: initial.user.host, port: initial.user.port };
    await login(page, origin, connection);
    const original = await (await page.request.get(`${origin}/api/auth/session`)).json();
    const replacement = {
      ...connection,
      host: connection.host === "localhost" ? "127.0.0.1" : "localhost",
      username: "default",
      password: "",
      tls: false,
    };
    const added = await page.request.post(`${origin}/api/connections`, {
      headers: { Origin: origin },
      data: replacement,
    });
    expect(added.status(), await added.text()).toBe(201);
    const replacementId: string = (await added.json()).connection.id;
    const connectionsResponse = await page.request.get(`${origin}/api/connections`);
    expect(connectionsResponse.ok()).toBe(true);
    const oldConnections = (await connectionsResponse.json()).connections.filter(
      (item: { id: string }) => item.id === original.activeConnectionId,
    );
    expect(oldConnections).toHaveLength(1);
    const manager = new ConnectionManagerComponent(page);
    const connectionInfoOwners: string[] = [];
    page.on("response", response => {
      if (new URL(response.url()).pathname === "/api/connection-info" && response.ok()) {
        const owner = response.request().headers()["x-connection-id"];
        if (owner) connectionInfoOwners.push(owner);
      }
    });
    try {
      await page.addInitScript(({ originalId, replacementId, available, staleConnections }) => {
        localStorage.setItem("tutorial", "false");
        localStorage.setItem("whatsNewSeen", "v999.0.0");
        localStorage.setItem("lastActiveConnectionId", originalId);
        const addListener = BroadcastChannel.prototype.addEventListener;
        BroadcastChannel.prototype.addEventListener = function (
          this: BroadcastChannel,
          type: string,
          listener: EventListenerOrEventListenerObject,
          options?: boolean | AddEventListenerOptions,
        ) {
          addListener.call(this, type, listener, options);
          if (this.name === "next-auth" && type === "message") {
            Reflect.set(window, "__sessionListenerReady", true);
          }
        };
        const fetchOriginal = window.fetch;
        let held = false;
        window.fetch = (input, init) => {
          const url = input instanceof Request ? input.url : String(input);
          const pathname = new URL(url, location.href).pathname;
          if (pathname === "/api/auth/signout" && Reflect.get(window, "__discoveryReleased")) {
            Reflect.set(window, "__discoverySignOutStarted", true);
          }
          if (pathname !== "/api/connections" || (init?.method ?? "GET") !== "GET") {
            return fetchOriginal(input, init);
          }
          if (held) {
            return fetchOriginal(input, init).then(async response => {
              if (available || Reflect.get(window, "__allowDiscovery") || !response.ok) return response;
              const json = await response.json();
              return Response.json({
                ...json,
                connections: json.connections.filter((connection: { id: string }) => connection.id !== replacementId),
              });
            });
          }
          held = true;
          return new Promise<Response>(resolve => {
            Reflect.set(window, "__releaseEmptyDiscovery", () => {
              const response = Response.json({ connections: staleConnections });
              Reflect.set(window, "__discoveryReleased", true);
              resolve(response);
              queueMicrotask(() => queueMicrotask(() => Reflect.set(window, "__emptyDiscoveryProcessed", true)));
            });
          });
        };
      }, {
        originalId: original.activeConnectionId,
        replacementId,
        available,
        staleConnections: staleList === "empty" ? [] : oldConnections,
      });
      await page.route("**/api/auth/signout*", async route => {
        await route.fulfill({ json: { url: `${origin}/login` } });
      });
      await page.goto(`${origin}/graph`, { waitUntil: "domcontentloaded" });
      await page.waitForFunction(() => typeof Reflect.get(window, "__releaseEmptyDiscovery") === "function");
      await page.waitForFunction(() => Reflect.get(window, "__sessionListenerReady") === true);
      const csrf = await (await page.request.get(`${origin}/api/auth/csrf`)).json();
      const update = await page.request.post(`${origin}/api/auth/session`, {
        headers: { Origin: origin },
        data: { csrfToken: csrf.csrfToken, data: { activeConnectionId: replacementId } },
      });
      expect(update.ok(), await update.text()).toBe(true);
      expect((await update.json()).activeConnectionId).toBe(replacementId);
      await notifySessionChanged(page, "getSession");
      await expect(page.getByText(`${replacement.host}:${replacement.port}`, { exact: true })).toBeVisible();
      await page.evaluate(() => Reflect.get(window, "__releaseEmptyDiscovery")());
      await page.waitForFunction(() => Reflect.get(window, "__emptyDiscoveryProcessed") === true);
      if (available) {
        await manager.openDropdown();
        await expect(manager.activeMarkerForId(replacementId)).toHaveCount(1);
        await expect.poll(() => connectionInfoOwners).toContain(replacementId);
      } else {
        await expect(manager.errorToast("Connection unavailable")).toBeVisible();
        await page.reload({ waitUntil: "domcontentloaded" });
        await page.waitForFunction(() => typeof Reflect.get(window, "__releaseEmptyDiscovery") === "function");
        await page.evaluate(() => Reflect.get(window, "__releaseEmptyDiscovery")());
        await expect(manager.errorToast("Connection unavailable")).toBeVisible();
        expect((await (await manager.getSession()).json()).activeConnectionId).toBe(replacementId);
        const configOwners: (string | null)[] = [];
        const udfOwners: (string | null)[] = [];
        const userOwners: (string | null)[] = [];
        page.on("request", request => {
          if (new URL(request.url()).pathname === "/api/graph/config") {
            configOwners.push(request.headers()["x-connection-id"] ?? null);
          }
          if (new URL(request.url()).pathname === "/api/udf") {
            udfOwners.push(request.headers()["x-connection-id"] ?? null);
          }
          if (new URL(request.url()).pathname === "/api/user" && request.method() === "GET") {
            userOwners.push(request.headers()["x-connection-id"] ?? null);
          }
        });
        await new HeaderComponent(page).openSettings();
        const settingsTabs = new SettingsTabsPage(page);
        await settingsTabs.clickConfigurationsTab();
        await expect.poll(() => settingsTabs.getCurrentTabText()).toContain("Configurations");
        expect(configOwners).toHaveLength(0);
        expect(udfOwners).toHaveLength(0);
        expect(userOwners).toHaveLength(0);
        await manager.openDropdown();
        await expect(manager.activeMarkerForId(original.activeConnectionId)).toHaveCount(0);
        await expect(manager.activeMarkerForId(replacementId)).toHaveCount(0);
        await page.evaluate(() => Reflect.set(window, "__allowDiscovery", true));
        await manager.retryConnectionVerification();
        await manager.openDropdown();
        await expect(manager.activeMarkerForId(replacementId)).toHaveCount(1);
        await expect.poll(() => connectionInfoOwners).toContain(replacementId);
        await expect.poll(() => configOwners).toContain(replacementId);
        await manager.closeDropdown();
        await new HeaderComponent(page).openSettings();
        await settingsTabs.clickUsersTab();
        await expect.poll(() => userOwners).toContain(replacementId);
      }
      expect((await (await manager.getSession()).json()).activeConnectionId).toBe(replacementId);
      expect(await page.evaluate(() => Reflect.get(window, "__discoverySignOutStarted"))).not.toBe(true);
    } finally {
      const removed = await page.request.delete(`${origin}/api/connections/${replacementId}`, {
        headers: { Origin: origin },
      });
      expect(removed.ok(), await removed.text()).toBe(true);
      expect((await manager.signOutSession()).ok()).toBe(true);
    }
  });
}

for (const savedDifferent of [false, true]) {
test(`@admin an unconfirmed ${savedDifferent ? "different" : "same"}-connection bootstrap stays blocked until retry`, async ({ page }, testInfo) => {
  const origin = new URL(testInfo.project.use.baseURL ?? urls.localHost).origin;
  const initial = await (await page.request.get(`${origin}/api/auth/session`)).json();
  const connection = { host: initial.user.host, port: initial.user.port };
  await login(page, origin, connection);
  const session = await (await page.request.get(`${origin}/api/auth/session`)).json();
  const added = await page.request.post(`${origin}/api/connections`, {
    headers: { Origin: origin },
    data: { ...connection, username: "default", password: "", tls: false },
  });
  expect(added.status(), await added.text()).toBe(201);
  const replacementId: string = (await added.json()).connection.id;
  const targetId: string = savedDifferent ? replacementId : session.activeConnectionId;
  const manager = new ConnectionManagerComponent(page);
  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  let intercepted = false;
  try {
    await page.addInitScript(id => {
      localStorage.setItem("tutorial", "false");
      localStorage.setItem("whatsNewSeen", "v999.0.0");
      localStorage.setItem("lastActiveConnectionId", id);
    }, targetId);
    await page.route("**/api/auth/session", async route => {
      if (route.request().method() !== "POST" || intercepted) return route.fallback();
      intercepted = true;
      started.resolve();
      await release.promise;
      await route.fulfill({ json: { ...session, connectionUpdateAccepted: false } });
    });
    await page.goto(`${origin}/graph`, { waitUntil: "domcontentloaded" });
    await started.promise;
    if (savedDifferent) {
      await manager.openDropdown();
      await expect(manager.activeMarkerForId(targetId)).toHaveCount(0);
      await manager.closeDropdown();
    }
    release.resolve();
    await expect(manager.errorToast("Connection unavailable")).toBeVisible();
    await manager.selectConnectionById(targetId);
    await manager.openDropdown();
    await expect(manager.activeMarkerForId(targetId)).toHaveCount(1);
  } finally {
    release.resolve();
    await page.unrouteAll({ behavior: "wait" });
    const removed = await page.request.delete(`${origin}/api/connections/${replacementId}`, { headers: { Origin: origin } });
    expect(removed.ok(), await removed.text()).toBe(true);
    expect((await manager.signOutSession()).ok()).toBe(true);
  }
});
}

test("@admin a new login waits for an older bootstrap and resumes discovery", async ({ page }, testInfo) => {
  const origin = new URL(testInfo.project.use.baseURL ?? urls.localHost).origin;
  const initial = await (await page.request.get(`${origin}/api/auth/session`)).json();
  const connection = { host: initial.user.host, port: initial.user.port };
  await login(page, origin, connection);
  const oldId: string = (await (await page.request.get(`${origin}/api/auth/session`)).json()).activeConnectionId;
  const manager = new ConnectionManagerComponent(page);
  const bootstrapStarted = Promise.withResolvers<void>();
  const releaseBootstrap = Promise.withResolvers<void>();
  const navigationReached = Promise.withResolvers<void>();
  const releaseNavigation = Promise.withResolvers<void>();
  let intercepted = false;
  try {
    await page.addInitScript(id => {
      localStorage.setItem("tutorial", "false");
      localStorage.setItem("whatsNewSeen", "v999.0.0");
      localStorage.setItem("lastActiveConnectionId", id);
    }, oldId);
    await page.route("**/api/auth/session", async route => {
      if (route.request().method() !== "POST" || intercepted) return route.fallback();
      intercepted = true;
      bootstrapStarted.resolve();
      await releaseBootstrap.promise;
      await route.abort("failed");
    });
    await page.route(url => url.origin === origin && url.pathname === "/login", async route => {
      navigationReached.resolve();
      await releaseNavigation.promise;
      await route.continue();
    });
    await page.goto(`${origin}/graph`, { waitUntil: "domcontentloaded" });
    await bootstrapStarted.promise;
    expect((await manager.signOutSession()).ok()).toBe(true);
    await notifySessionChanged(page, "signout");
    await Promise.race([navigationReached.promise, page.waitForURL(/\/login/)]);
    await login(page, origin, connection);
    const newId: string = (await (await page.request.get(`${origin}/api/auth/session`)).json()).activeConnectionId;
    expect(newId).not.toBe(oldId);
    await notifySessionChanged(page, "getSession");
    await expect(manager.errorToast("Connection unavailable")).toBeVisible();
    releaseBootstrap.resolve();
    await manager.openDropdown();
    await expect(manager.activeMarkerForId(newId)).toHaveCount(1);
  } finally {
    releaseBootstrap.resolve();
    releaseNavigation.resolve();
    await page.unrouteAll({ behavior: "wait" });
    expect((await manager.signOutSession()).ok()).toBe(true);
  }
});

test("@admin a successful old bootstrap response requires a fresh sign-in", async ({ page }, testInfo) => {
  const origin = new URL(testInfo.project.use.baseURL ?? urls.localHost).origin;
  const initial = await (await page.request.get(`${origin}/api/auth/session`)).json();
  const connection = { host: initial.user.host, port: initial.user.port };
  await login(page, origin, connection);
  const oldId: string = (await (await page.request.get(`${origin}/api/auth/session`)).json()).activeConnectionId;
  const oldCookies = await page.context().cookies();
  const manager = new ConnectionManagerComponent(page);
  const bootstrapStarted = Promise.withResolvers<void>();
  const releaseBootstrap = Promise.withResolvers<void>();
  let newCookies: typeof oldCookies = [];
  let intercepted = false;
  try {
    await page.addInitScript(id => {
      localStorage.setItem("tutorial", "false");
      localStorage.setItem("whatsNewSeen", "v999.0.0");
      localStorage.setItem("lastActiveConnectionId", id);
    }, oldId);
    await page.route("**/api/auth/session", async route => {
      if (route.request().method() !== "POST" || intercepted) return route.fallback();
      intercepted = true;
      const response = await route.fetch();
      expect(response.ok()).toBe(true);
      bootstrapStarted.resolve();
      await releaseBootstrap.promise;
      await route.fulfill({ response });
    });
    await page.goto(`${origin}/graph`, { waitUntil: "domcontentloaded" });
    await bootstrapStarted.promise;
    await login(page, origin, connection);
    const newId: string = (await (await page.request.get(`${origin}/api/auth/session`)).json()).activeConnectionId;
    expect(newId).not.toBe(oldId);
    newCookies = await page.context().cookies();
    await notifySessionChanged(page, "getSession");
    await expect(manager.errorToast("Connection unavailable")).toBeVisible();
    const delivered = page.waitForResponse(response => response.url().endsWith("/api/auth/session") && response.request().method() === "POST");
    releaseBootstrap.resolve();
    await delivered;
    const loginPage = new LoginPage(page);
    await expect(loginPage.sessionChangedMessage).toBeVisible();
    await loginPage.fillHost(connection.host);
    await loginPage.fillPort(String(connection.port));
    await loginPage.fillUsername("default");
    await loginPage.clickConnect();
    await page.waitForURL(url => url.pathname === "/graph");
    const reauthenticatedId: string = (await (await page.request.get(`${origin}/api/auth/session`)).json()).activeConnectionId;
    expect(reauthenticatedId).not.toBe(oldId);
    expect(reauthenticatedId).not.toBe(newId);
    await manager.openDropdown();
    await expect(manager.activeMarkerForId(reauthenticatedId)).toHaveCount(1);
  } finally {
    releaseBootstrap.resolve();
    await page.unrouteAll({ behavior: "wait" });
    expect((await manager.signOutSession()).ok()).toBe(true);
    for (const cookies of [oldCookies, newCookies]) {
      if (cookies.length === 0) continue;
      await page.context().clearCookies();
      await page.context().addCookies(cookies);
      expect((await manager.signOutSession()).ok()).toBe(true);
    }
  }
});

test("@admin a pending same-connection bootstrap cannot be overtaken by a manual switch", async ({ page }, testInfo) => {
  const origin = new URL(testInfo.project.use.baseURL ?? urls.localHost).origin;
  const initial = await (await page.request.get(`${origin}/api/auth/session`)).json();
  const connection = { host: initial.user.host, port: initial.user.port };
  await login(page, origin, connection);
  const originalId: string = (await (await page.request.get(`${origin}/api/auth/session`)).json()).activeConnectionId;
  const added = await page.request.post(`${origin}/api/connections`, {
    headers: { Origin: origin },
    data: { ...connection, username: "default", password: "", tls: false },
  });
  expect(added.status(), await added.text()).toBe(201);
  const replacementId: string = (await added.json()).connection.id;
  const manager = new ConnectionManagerComponent(page);
  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  let intercepted = false;
  try {
    await page.addInitScript(id => {
      localStorage.setItem("tutorial", "false");
      localStorage.setItem("whatsNewSeen", "v999.0.0");
      localStorage.setItem("lastActiveConnectionId", id);
    }, originalId);
    await page.route("**/api/auth/session", async route => {
      if (route.request().method() !== "POST" || intercepted) return route.fallback();
      intercepted = true;
      started.resolve();
      await release.promise;
      await route.continue();
    });
    await page.goto(`${origin}/graph`, { waitUntil: "domcontentloaded" });
    await started.promise;
    const refreshed = page.waitForResponse(response =>
      new URL(response.url()).pathname === "/api/auth/session" && response.request().method() === "GET");
    await notifySessionChanged(page, "getSession");
    await refreshed;
    await manager.selectConnectionById(replacementId);
    await expect(manager.errorToast("Connection unavailable")).toBeVisible();
    await manager.openDropdown();
    await expect(manager.activeMarkerForId(replacementId)).toHaveCount(0);
    await manager.closeDropdown();
    const bootstrapResponse = page.waitForResponse(response =>
      new URL(response.url()).pathname === "/api/auth/session" && response.request().method() === "POST"
      && response.request().postDataJSON().data?.activeConnectionId === originalId);
    release.resolve();
    await bootstrapResponse;
    await manager.openDropdown();
    await manager.retryConnectionVerification();
    await manager.openDropdown();
    await expect(manager.activeMarkerForId(originalId)).toHaveCount(1);
    await manager.selectConnectionById(replacementId);
    await manager.openDropdown();
    await expect(manager.activeMarkerForId(replacementId)).toHaveCount(1);
  } finally {
    release.resolve();
    await page.unrouteAll({ behavior: "wait" });
    const removed = await page.request.delete(`${origin}/api/connections/${replacementId}`, { headers: { Origin: origin } });
    expect(removed.ok(), await removed.text()).toBe(true);
    expect((await manager.signOutSession()).ok()).toBe(true);
  }
});

test("@admin a connection switch succeeds when its saved preference cannot be written", async ({ page }, testInfo) => {
  const origin = new URL(testInfo.project.use.baseURL ?? urls.localHost).origin;
  const initial = await (await page.request.get(`${origin}/api/auth/session`)).json();
  const connection = { host: initial.user.host, port: initial.user.port };
  await login(page, origin, connection);
  const originalId: string = (await (await page.request.get(`${origin}/api/auth/session`)).json()).activeConnectionId;
  const added = await page.request.post(`${origin}/api/connections`, {
    headers: { Origin: origin },
    data: { ...connection, username: "default", password: "", tls: false },
  });
  expect(added.status(), await added.text()).toBe(201);
  const replacementId: string = (await added.json()).connection.id;
  const manager = new ConnectionManagerComponent(page);
  try {
    await page.addInitScript(id => {
      localStorage.setItem("tutorial", "false");
      localStorage.setItem("whatsNewSeen", "v999.0.0");
      localStorage.setItem("lastActiveConnectionId", id);
    }, originalId);
    await page.goto(`${origin}/graph`);
    await manager.openDropdown();
    await expect(manager.activeMarkerForId(originalId)).toHaveCount(1);
    await page.evaluate(() => {
      const setItem = Storage.prototype.setItem;
      Storage.prototype.setItem = function (key, value) {
        if (key === "lastActiveConnectionId") {
          throw new DOMException("Storage unavailable", "QuotaExceededError");
        }
        return setItem.call(this, key, value);
      };
    });
    await manager.selectConnectionById(replacementId);
    await expect(page.getByText("Connection preference unavailable", { exact: true })).toBeVisible();
    await manager.openDropdown();
    await expect(manager.activeMarkerForId(replacementId)).toHaveCount(1);
  } finally {
    const removed = await page.request.delete(`${origin}/api/connections/${replacementId}`, { headers: { Origin: origin } });
    expect(removed.ok(), await removed.text()).toBe(true);
    expect((await manager.signOutSession()).ok()).toBe(true);
  }
});

for (const discoveryFirst of [false, true]) {
  test(`@admin discovery ${discoveryFirst ? "before" : "after"} a failed switch can recover the session connection`, async ({ page }, testInfo) => {
    const origin = new URL(testInfo.project.use.baseURL ?? urls.localHost).origin;
    const initial = await (await page.request.get(`${origin}/api/auth/session`)).json();
    const connection = { host: initial.user.host, port: initial.user.port };
    await login(page, origin, connection);
    const originalId: string = (await (await page.request.get(`${origin}/api/auth/session`)).json()).activeConnectionId;
    const ids: string[] = [];
    const switchStarted = Promise.withResolvers<void>();
    const releaseSwitch = Promise.withResolvers<void>();
    const discoveryStarted = Promise.withResolvers<void>();
    const releaseDiscovery = Promise.withResolvers<void>();
    const manager = new ConnectionManagerComponent(page);
    let updatedSession: object = {};
    let heldSwitch = false;
    const configOwners: (string | null)[] = [];
    try {
      for (const host of [connection.host, connection.host === "localhost" ? "127.0.0.1" : "localhost"]) {
        const added = await page.request.post(`${origin}/api/connections`, {
          headers: { Origin: origin },
          data: { ...connection, host, username: "default", password: "", tls: false },
        });
        expect(added.status(), await added.text()).toBe(201);
        ids.push((await added.json()).connection.id);
      }
      await page.addInitScript(id => {
        localStorage.setItem("tutorial", "false");
        localStorage.setItem("whatsNewSeen", "v999.0.0");
        localStorage.setItem("lastActiveConnectionId", id);
      }, originalId);
      await page.goto(`${origin}/graph`);
      await manager.openDropdown();
      await expect(manager.activeMarkerForId(originalId)).toHaveCount(1);
      await page.route("**/api/connections", async route => {
        if (route.request().method() !== "GET") return route.fallback();
        const response = await route.fetch();
        discoveryStarted.resolve();
        await releaseDiscovery.promise;
        await route.fulfill({ response });
      });
      await page.route("**/api/auth/session", async route => {
        if (route.request().method() !== "POST" || heldSwitch) return route.fallback();
        heldSwitch = true;
        switchStarted.resolve();
        await releaseSwitch.promise;
        await route.fulfill({ json: { ...updatedSession, connectionUpdateAccepted: false } });
      });
      const switching = manager.waitForSessionUpdate();
      await manager.selectConnectionById(ids[0]);
      await switchStarted.promise;
      const csrf = await (await page.request.get(`${origin}/api/auth/csrf`)).json();
      const update = await page.request.post(`${origin}/api/auth/session`, {
        headers: { Origin: origin },
        data: { csrfToken: csrf.csrfToken, data: { activeConnectionId: ids[1] } },
      });
      expect(update.ok(), await update.text()).toBe(true);
      updatedSession = await update.json();
      await notifySessionChanged(page, "getSession");
      await discoveryStarted.promise;
      if (discoveryFirst) {
        const discovery = page.waitForResponse(response => new URL(response.url()).pathname === "/api/connections");
        releaseDiscovery.resolve();
        await discovery;
      }
      releaseSwitch.resolve();
      expect((await switching).ok()).toBe(true);
      await expect(page.getByText("The connection switch could not be confirmed.", { exact: true })).toBeVisible();
      if (discoveryFirst) {
        await manager.openDropdown();
        await manager.retryConnectionVerification();
      } else {
        releaseDiscovery.resolve();
      }
      await expect.poll(async () => (await (await manager.getSession()).json()).activeConnectionId).toBe(ids[1]);
      await manager.openDropdown();
      await expect(manager.activeMarkerForId(ids[1])).toHaveCount(1);
      await manager.closeDropdown();
      page.on("request", request => {
        if (new URL(request.url()).pathname === "/api/graph/config") {
          configOwners.push(request.headers()["x-connection-id"] ?? null);
        }
      });
      await new HeaderComponent(page).openSettings();
      await new SettingsTabsPage(page).clickConfigurationsTab();
      await expect.poll(() => configOwners).toContain(ids[1]);
    } finally {
      releaseSwitch.resolve();
      releaseDiscovery.resolve();
      await page.unrouteAll({ behavior: "wait" });
      for (const id of ids) {
        const removed = await page.request.delete(`${origin}/api/connections/${id}`, { headers: { Origin: origin } });
        expect(removed.ok(), await removed.text()).toBe(true);
      }
      expect((await manager.signOutSession()).ok()).toBe(true);
    }
  });
}

test("@admin an older switch cannot reopen dispatch after another tab changes the session", async ({ page }, testInfo) => {
  const origin = new URL(testInfo.project.use.baseURL ?? urls.localHost).origin;
  const initial = await (await page.request.get(`${origin}/api/auth/session`)).json();
  const connection = { host: initial.user.host, port: initial.user.port };
  await login(page, origin, connection);
  const originalId: string = (await (await page.request.get(`${origin}/api/auth/session`)).json()).activeConnectionId;
  const ids: string[] = [];
  const manager = new ConnectionManagerComponent(page);
  const held = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  try {
    for (const host of [connection.host, connection.host === "localhost" ? "127.0.0.1" : "localhost"]) {
      const added = await page.request.post(`${origin}/api/connections`, {
        headers: { Origin: origin },
        data: { ...connection, host, username: "default", password: "", tls: false },
      });
      expect(added.status(), await added.text()).toBe(201);
      ids.push((await added.json()).connection.id);
    }
    await page.addInitScript(id => {
      localStorage.setItem("tutorial", "false");
      localStorage.setItem("whatsNewSeen", "v999.0.0");
      localStorage.setItem("lastActiveConnectionId", id);
    }, originalId);
    await page.goto(`${origin}/graph`);
    await manager.openDropdown();
    await expect(manager.activeMarkerForId(originalId)).toHaveCount(1);
    let intercepted = false;
    await page.route("**/api/auth/session", async route => {
      if (route.request().method() !== "POST" || intercepted) return route.fallback();
      intercepted = true;
      const response = await route.fetch();
      held.resolve();
      await release.promise;
      await route.fulfill({ response });
    });
    const delayedUpdate = manager.waitForSessionUpdate();
    await manager.selectConnectionById(ids[0]);
    await held.promise;
    const csrf = await (await page.request.get(`${origin}/api/auth/csrf`)).json();
    const update = await page.request.post(`${origin}/api/auth/session`, {
      headers: { Origin: origin },
      data: { csrfToken: csrf.csrfToken, data: { activeConnectionId: ids[1] } },
    });
    expect(update.ok(), await update.text()).toBe(true);
    await notifySessionChanged(page, "getSession");
    const otherHost = connection.host === "localhost" ? "127.0.0.1" : "localhost";
    await expect(page.getByText(`${otherHost}:${connection.port}`, { exact: true })).toBeVisible();
    release.resolve();
    expect((await delayedUpdate).ok()).toBe(true);
    await expect(manager.errorToast("Connection unavailable")).toBeVisible();
    await manager.openDropdown();
    await expect(manager.activeMarkerForId(ids[0])).toHaveCount(0);
    await expect(manager.activeMarkerForId(ids[1])).toHaveCount(0);
    await expect.poll(async () => (await (await manager.getSession()).json()).activeConnectionId).toBe(ids[0]);
    await manager.retryConnectionVerification();
    await manager.openDropdown();
    await expect(manager.activeMarkerForId(ids[0])).toHaveCount(1);
  } finally {
    release.resolve();
    await page.unrouteAll({ behavior: "wait" });
    for (const id of ids) {
      const removed = await page.request.delete(`${origin}/api/connections/${id}`, { headers: { Origin: origin } });
      expect(removed.ok(), await removed.text()).toBe(true);
    }
    expect((await manager.signOutSession()).ok()).toBe(true);
  }
});

test("@admin a stale bootstrap update cannot reopen dispatch after another tab changes the session", async ({ page }, testInfo) => {
  const origin = new URL(testInfo.project.use.baseURL ?? urls.localHost).origin;
  const initial = await (await page.request.get(`${origin}/api/auth/session`)).json();
  const connection = { host: initial.user.host, port: initial.user.port };
  await login(page, origin, connection);
  const originalId: string = (await (await page.request.get(`${origin}/api/auth/session`)).json()).activeConnectionId;
  const replacementHost = connection.host === "localhost" ? "127.0.0.1" : "localhost";
  const added = await page.request.post(`${origin}/api/connections`, {
    headers: { Origin: origin },
    data: { ...connection, host: replacementHost, username: "default", password: "", tls: false },
  });
  expect(added.status(), await added.text()).toBe(201);
  const replacementId: string = (await added.json()).connection.id;
  const manager = new ConnectionManagerComponent(page);
  const held = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  let intercepted = false;
  let bootstrapUpdates = 0;
  try {
    await page.addInitScript(id => {
      localStorage.setItem("tutorial", "false");
      localStorage.setItem("whatsNewSeen", "v999.0.0");
      localStorage.setItem("lastActiveConnectionId", id);
    }, originalId);
    await page.route("**/api/auth/session", async route => {
      if (route.request().method() !== "POST") return route.fallback();
      bootstrapUpdates += 1;
      if (intercepted) return route.fallback();
      intercepted = true;
      const response = await route.fetch();
      held.resolve();
      await release.promise;
      await route.fulfill({ response });
    });
    await page.goto(`${origin}/graph`, { waitUntil: "domcontentloaded" });
    await held.promise;
    const csrf = await (await page.request.get(`${origin}/api/auth/csrf`)).json();
    const update = await page.request.post(`${origin}/api/auth/session`, {
      headers: { Origin: origin },
      data: { csrfToken: csrf.csrfToken, data: { activeConnectionId: replacementId } },
    });
    expect(update.ok(), await update.text()).toBe(true);
    await notifySessionChanged(page, "getSession");
    await expect(page.getByText(`${replacementHost}:${connection.port}`, { exact: true })).toBeVisible();
    release.resolve();
    await expect(manager.errorToast("Connection unavailable")).toBeVisible();
    expect(bootstrapUpdates).toBe(1);
    await manager.openDropdown();
    await expect(manager.activeMarkerForId(originalId)).toHaveCount(0);
    await expect(manager.activeMarkerForId(replacementId)).toHaveCount(0);
    await expect.poll(async () => (await (await manager.getSession()).json()).activeConnectionId).toBe(originalId);
    await manager.retryConnectionVerification();
    await manager.openDropdown();
    await expect(manager.activeMarkerForId(originalId)).toHaveCount(1);
  } finally {
    release.resolve();
    await page.unrouteAll({ behavior: "wait" });
    const removed = await page.request.delete(`${origin}/api/connections/${replacementId}`, {
      headers: { Origin: origin },
    });
    expect(removed.ok(), await removed.text()).toBe(true);
    expect((await manager.signOutSession()).ok()).toBe(true);
  }
});

test("@admin manual password logout clears results before another user signs in", async ({ page, playwright }, testInfo) => {
  const origin = new URL(testInfo.project.use.baseURL ?? urls.localHost).origin;
  const initial = await (await page.request.get(`${origin}/api/auth/session`)).json();
  const connection = { host: initial.user.host, port: initial.user.port };
  await login(page, origin, connection);
  const admin = await playwright.request.newContext({
    baseURL: origin, extraHTTPHeaders: { Origin: origin }, storageState: testInfo.project.use.storageState,
  });
  const username = getRandomString("reauth");
  const editedUser = getRandomString("editing");
  const graphName = getRandomString("reauthGraph");
  const marker = getRandomString("privateResult");
  const password = "Test111@";
  let userCreated = false;
  let graphCreated = false;
  try {
    const createdUser = await admin.post("/api/user", { data: { username, password, role: "Read-Write", keys: ["*"] } });
    expect(createdUser.status(), await createdUser.text()).toBe(201);
    userCreated = true;
    const createdGraph = await admin.post(`/api/graph/${encodeURIComponent(graphName)}`);
    expect(createdGraph.ok(), await createdGraph.text()).toBe(true);
    graphCreated = true;
    await page.route("**/api/graph", route => route.request().method() === "GET"
      ? route.fulfill({ json: { opts: [graphName] } }) : route.fallback());
    await page.addInitScript(() => {
      localStorage.setItem("tutorial", "false");
      localStorage.setItem("whatsNewSeen", "v999.0.0");
    });
    await page.goto(`${origin}/graph`);
    const graph = new GraphPage(page);
    await graph.selectGraphByName(graphName);
    await graph.insertQuery(`RETURN '${marker}' AS secret`);
    await graph.clickRunQuery(false);
    await graph.clickTableTab();
    await expect(graph.resultRow(marker)).toBeVisible();
    await page.route(/\/api\/user(?:\/.*)?$/, async route => {
      if (route.request().method() === "GET") {
        await route.fulfill({ json: { result: [{ username: editedUser, role: "Admin", keys: ["*"] }] } });
      } else if (route.request().method() === "PATCH") {
        await route.fulfill({
          json: { message: "User updated", requiresReauthentication: true, aclSaveStatus: "saved",
            reauthenticationConnection: { ...connection, username: "default", tls: false } },
          headers: { "Set-Cookie": `${REAUTHENTICATION_HANDOFF_COOKIE}=opaque; Path=/api/auth; HttpOnly; SameSite=Lax; Max-Age=300` },
        });
      } else {
        await route.fallback();
      }
    });
    let signOuts = 0;
    await page.route("**/api/auth/signout*", async route => {
      signOuts += 1;
      if (signOuts === 1) await route.fulfill({ json: { url: `${origin}/api/auth/error?error=Configuration` } });
      else await route.fallback();
    });
    const header = new HeaderComponent(page);
    await header.openSettings();
    const users = new SettingsUsersPage(page);
    await users.navigateToUserTab();
    await users.editUser(editedUser, { password: "ChangedPassword1!" });
    await expect(users.warningToastDescription.filter({ hasText: /automatic sign-out failed\. Sign out manually/ })).toBeVisible();
    await header.openLogoutDialog();
    await header.confirmLogout();
    await expect(page).toHaveURL(url => url.pathname === "/login");
    const loginPage = new LoginPage(page);
    await expect(loginPage.hostField).toHaveValue(connection.host);
    await expect(loginPage.portField).toHaveValue(String(connection.port));
    await expect(loginPage.usernameField).toHaveValue("default");
    expect(new URL(page.url()).searchParams.has("host")).toBe(false);
    expect(new URL(page.url()).searchParams.has("username")).toBe(false);
    await loginPage.fillUsername(username);
    await loginPage.fillPassword(password);
    await loginPage.clickConnect();
    await expect(page).toHaveURL(url => url.pathname === "/graph");
    await expect(graph.select()).toContainText(graphName);
    await expect(page.getByTestId("tableTab")).toBeDisabled();
    await expect(graph.resultRow(marker)).toHaveCount(0);
  } finally {
    await page.unrouteAll({ behavior: "wait" });
    try {
      if (graphCreated) {
        const deleted = await admin.delete(`/api/graph/${encodeURIComponent(graphName)}`);
        expect(deleted.ok(), await deleted.text()).toBe(true);
      }
    } finally {
      try {
        if (userCreated) {
          const deleted = await admin.delete("/api/user", { data: { users: [{ username }] } });
          expect(deleted.ok(), await deleted.text()).toBe(true);
        }
      } finally {
        await admin.dispose();
      }
    }
  }
});

test("@admin logout clears graph results before navigation completes", async ({ page, playwright }, testInfo) => {
  const origin = new URL(testInfo.project.use.baseURL ?? urls.localHost).origin;
  const admin = await playwright.request.newContext({
    baseURL: origin,
    extraHTTPHeaders: { Origin: origin },
    storageState: testInfo.project.use.storageState,
  });
  const session = await page.request.get(`${origin}/api/auth/session`);
  expect(session.ok()).toBe(true);
  const { user } = await session.json();
  await login(page, origin, { host: user.host, port: user.port });
  const graphName = getRandomString("logout-reset");
  const marker = getRandomString("private-result");
  const graph = new GraphPage(page);
  const manager = new ConnectionManagerComponent(page);
  const navigationReached = Promise.withResolvers<void>();
  const releaseNavigation = Promise.withResolvers<void>();
  let graphCreated = false;
  try {
    const created = await admin.post(`/api/graph/${encodeURIComponent(graphName)}`);
    expect(created.ok(), await created.text()).toBe(true);
    graphCreated = true;
    await page.addInitScript(() => {
      localStorage.setItem("tutorial", "false");
      localStorage.setItem("whatsNewSeen", "v999.0.0");
    });
    await page.goto(`${origin}/graph`);
    await graph.selectGraphByName(graphName);
    await graph.insertQuery(`RETURN '${marker}' AS secret`);
    await graph.clickRunQuery(false);
    await graph.clickTableTab();
    await expect(graph.resultRow(marker)).toBeVisible();
    await page.route(url => url.origin === origin && url.pathname === "/login", async route => {
      navigationReached.resolve();
      await releaseNavigation.promise;
      await route.continue();
    });
    expect((await manager.signOutSession()).ok()).toBe(true);
    await notifySessionChanged(page, "signout");
    await navigationReached.promise;
    await expect(graph.resultRow(marker)).toHaveCount(0);
  } finally {
    releaseNavigation.resolve();
    await page.unrouteAll({ behavior: "wait" });
    try {
      if (graphCreated) {
        const deleted = await admin.delete(`/api/graph/${encodeURIComponent(graphName)}`);
        expect(deleted.ok(), await deleted.text()).toBe(true);
      }
    } finally {
      await admin.dispose();
    }
  }
});

test("@admin an old unpinned invalidation cannot sign out a later login", async ({ page }, testInfo) => {
  const origin = new URL(testInfo.project.use.baseURL ?? urls.localHost).origin;
  const session = await page.request.get(`${origin}/api/auth/session`);
  expect(session.ok()).toBe(true);
  const { user } = await session.json();
  const connection = { host: user.host, port: user.port };
  await login(page, origin, connection);

  const releaseDiscovery = Promise.withResolvers<void>();
  const navigationReached = Promise.withResolvers<void>();
  const releaseNavigation = Promise.withResolvers<void>();
  let signOuts = 0;
  const manager = new ConnectionManagerComponent(page);
  try {
    await page.addInitScript(() => {
      localStorage.setItem("tutorial", "false");
      localStorage.setItem("whatsNewSeen", "v999.0.0");
      const fetchOriginal = window.fetch;
      let held = false;
      window.fetch = (input, init) => {
        const url = input instanceof Request ? input.url : String(input);
        if (!held && !sessionStorage.getItem("ownershipResponseHeld")
            && new URL(url, location.href).pathname === "/api/connection-info") {
          held = true;
          sessionStorage.setItem("ownershipResponseHeld", "1");
          const headers = new Headers(init?.headers);
          Reflect.set(window, "__ownershipUnpinned", !headers.has("X-Connection-Id"));
          return new Promise<Response>(resolve => {
            Reflect.set(window, "__releaseOwnershipResponse", () => {
              const response = new Response('{"code":"SESSION_INVALID"}', {
                status: 401, headers: { "X-Session-Invalid": "1" },
              });
              const get = response.headers.get.bind(response.headers);
              response.headers.get = name => {
                const value = get(name);
                if (name.toLowerCase() === "x-session-invalid") {
                  queueMicrotask(() => Reflect.set(window, "__ownershipResponseProcessed", true));
                }
                return value;
              };
              resolve(response);
            });
          });
        }
        return fetchOriginal(input, init).then(response => {
          if (!Reflect.get(window, "__isolateOwnershipResponse") || response.status !== 401
              || response.headers.get("X-Session-Invalid") !== "1") return response;
          const headers = new Headers(response.headers);
          headers.delete("X-Session-Invalid");
          return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
        });
      };
    });
    await page.route("**/api/connections", async route => {
      if (route.request().method() === "GET") await releaseDiscovery.promise;
      await route.continue();
    });
    await page.goto(`${origin}/graph`, { waitUntil: "domcontentloaded" });
    const documentStart = await page.evaluate(() => performance.timeOrigin);
    await page.waitForFunction(() => typeof Reflect.get(window, "__releaseOwnershipResponse") === "function");
    expect(await page.evaluate(() => Reflect.get(window, "__ownershipUnpinned"))).toBe(true);
    await page.route(url => url.origin === origin && url.pathname === "/login", async route => {
      navigationReached.resolve();
      await releaseNavigation.promise;
      await route.continue();
    });
    await page.route("**/api/auth/signout*", async route => {
      signOuts += 1;
      await route.fulfill({ json: { url: `${origin}/login` } });
    });
    await page.evaluate(() => Reflect.set(window, "__isolateOwnershipResponse", true));
    expect((await manager.signOutSession()).ok()).toBe(true);
    await notifySessionChanged(page, "signout");
    await Promise.race([navigationReached.promise, page.waitForURL(/\/login/)]);
    await page.route(url => url.origin === origin && url.pathname === "/graph", async route => {
      await releaseNavigation.promise;
      await route.continue();
    });
    const newConnectionInfo = page.waitForResponse(response =>
      new URL(response.url()).pathname === "/api/connection-info");
    await login(page, origin, connection);
    await notifySessionChanged(page, "getSession");
    expect((await newConnectionInfo).ok()).toBe(true);
    expect(await page.evaluate(() => performance.timeOrigin)).toBe(documentStart);
    expect(signOuts).toBe(0);
    await page.evaluate(() => Reflect.get(window, "__releaseOwnershipResponse")());
    await page.waitForFunction(() => Reflect.get(window, "__ownershipResponseProcessed") === true);
    releaseDiscovery.resolve();
    releaseNavigation.resolve();
    await page.waitForLoadState("networkidle");
    expect(signOuts).toBe(0);
    expect((await (await manager.getSession()).json()).user).toBeTruthy();
  } finally {
    releaseDiscovery.resolve();
    releaseNavigation.resolve();
    expect((await manager.signOutSession()).ok()).toBe(true);
  }
});