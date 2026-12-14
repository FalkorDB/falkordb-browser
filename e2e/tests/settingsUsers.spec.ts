import type { Page } from "@playwright/test";
import { expect, test } from "../infra/coverage";
import urls from '../config/urls.json';
import BrowserWrapper from "../infra/ui/browserWrapper";
import LoginPage from "../logic/POM/loginPage";
import SettingsUsersPage from "../logic/POM/settingsUsersPage";
import HeaderComponent from "../logic/POM/headerComponent";
import GraphPage from "../logic/POM/graphPage";
import { user } from '../config/user.json';
import ApiCalls from "../logic/api/apiCalls";
import { getRandomString } from "../infra/utils";
import { REAUTHENTICATION_HANDOFF_COOKIE } from "../../lib/reauthentication-handoff.ts";
import { PASSWORD_CHANGE_NOTICE_KEY } from "../../lib/password-change-notice.ts";
import { createClient } from "@redis/client";

// Serves `users` to GET /api/user, rejects the first create/edit with `rejection` and accepts the retry.
async function mockUserRequests(page: Page, users: object[], rejection: { status: number, message: string }) {
    const requests: { method: string, body: unknown }[] = [];
    let saves = 0;
    await page.route(/\/api\/user(?:\/.*)?$/, async route => {
        const request = route.request();
        if (request.method() === "GET") {
            await route.fulfill({ json: { result: users } });
        } else if (request.url().endsWith("/save")) {
            saves += 1;
            await route.fulfill({ json: {} });
        } else {
            requests.push({ method: request.method(), body: request.postDataJSON() });
            await route.fulfill(requests.length === 1
                ? { status: rejection.status, json: { message: rejection.message } }
                : { json: {} });
        }
    });

    return { requests, saves: () => saves };
}

const ADMIN_ONLY_MESSAGE = "Forbidden: only Admin users can manage users";

async function listUsernames(apiCall: ApiCalls, role?: string): Promise<string[]> {
    const { result } = await apiCall.getUsers(role);
    return result.map(({ username }) => username);
}

// Cleanup runs as admin and only logs a failure, so it cannot replace the error that failed the test.
async function removeUsers(apiCall: ApiCalls, ...usernames: string[]) {
    try {
        const { status, body } = await apiCall.deleteUsersWithStatus({ users: usernames.map(username => ({ username })) }, "admin");
        if (status !== 200) console.error(`Failed to remove users ${usernames.join(", ")}: ${status} ${body.message}`);
    } catch (error) {
        console.error(`Failed to remove users ${usernames.join(", ")}`, error);
    }
}

test.describe('@Config Settings users tests', () => {
    let browser: BrowserWrapper;
    let apiCall: ApiCalls;

    test.beforeEach(async () => {
        browser = new BrowserWrapper();
        apiCall = new ApiCalls();
    });

    test.afterEach(async () => {
        await browser.closeBrowser();
    });

    test("@admin Add user -> first request rejected -> Validate form kept, no phantom row and retry adds the user once", async () => {
        const settingsUsersPage = await browser.createNewPage(SettingsUsersPage);
        const username = getRandomString('user');
        const rejection = { status: 409, message: "User already exists" };
        const mock = await mockUserRequests(await browser.getPage(), [], rejection);
        await browser.navigateTo(urls.settingsUrl);
        await settingsUsersPage.navigateToUserTab();
        await settingsUsersPage.addUser({ userName: username, role: user.ReadWrite, password: user.password, confirmPassword: user.confirmPassword });
        expect(await settingsUsersPage.getErrorToastText()).toBe(rejection.message);
        expect(await settingsUsersPage.getUserNameFieldValue()).toBe(username);
        expect(await settingsUsersPage.getPasswordFieldValue()).toBe(user.password);
        expect(await settingsUsersPage.getUserRowCount(username)).toBe(0);
        expect(mock.saves()).toBe(0);

        await settingsUsersPage.clickOnSubmitUserAddition();
        expect(await settingsUsersPage.isUserFormNotVisible()).toBe(true);
        expect(await settingsUsersPage.getUserRowCount(username)).toBe(1);
        await expect.poll(mock.saves).toBe(1);
        const body = { username, role: user.ReadWrite, password: user.password, keys: ["*"] };
        expect(mock.requests).toEqual([{ method: "POST", body }, { method: "POST", body }]);
    });

    test("@admin Edit user -> first request rejected -> Validate original permissions and draft kept and retry saves without a password", async () => {
        const settingsUsersPage = await browser.createNewPage(SettingsUsersPage);
        const username = getRandomString('user');
        const rejection = { status: 403, message: "You do not have permission to update users" };
        const mock = await mockUserRequests(await browser.getPage(), [{ username, role: user.ReadWrite, keys: ["reports:*"] }], rejection);
        await browser.navigateTo(urls.settingsUrl);
        await settingsUsersPage.navigateToUserTab();
        await settingsUsersPage.editUser(username, { role: user.ReadOnly, keys: "analytics:*" });
        expect(await settingsUsersPage.isUserNameFieldDisabled()).toBe(true);
        expect(await settingsUsersPage.getErrorToastText()).toBe(rejection.message);
        expect(await settingsUsersPage.getUserRole(username)).toBe(user.ReadWrite);
        expect(await settingsUsersPage.getUserKeysInRow(username)).toBe("reports:*");
        expect(await settingsUsersPage.isUserFormVisible()).toBe(true);
        expect(await settingsUsersPage.getEditSelectedRole()).toContain(user.ReadOnly);
        expect(await settingsUsersPage.isEditKeyTagVisible("analytics:*")).toBe(true);
        expect(await settingsUsersPage.isEditKeyTagNotVisible("reports:*")).toBe(true);
        expect(mock.saves()).toBe(0);

        await settingsUsersPage.clickOnSubmitEditUser();
        expect(await settingsUsersPage.isUserFormNotVisible()).toBe(true);
        expect(await settingsUsersPage.getUserRole(username)).toBe(user.ReadOnly);
        expect(await settingsUsersPage.getUserKeysInRow(username)).toBe("analytics:*");
        await expect.poll(mock.saves).toBe(1);
        const body = { role: user.ReadOnly, keys: ["analytics:*"] };
        expect(mock.requests).toEqual([{ method: "PATCH", body }, { method: "PATCH", body }]);
    });

    test("@admin Escape outside a dialog on the Users tab navigates back", async () => {
        const header = await browser.createNewPage(HeaderComponent);
        const page = await browser.getPage();
        await browser.navigateTo(urls.graphUrl);
        await header.clickOnSettingsBtn();
        await new SettingsUsersPage(page).navigateToUserTab();

        await page.locator("body").press("Escape");

        const graphUrl = new URL(urls.graphUrl);
        await expect(page).toHaveURL(url => url.origin === graphUrl.origin && url.pathname === graphUrl.pathname);
    });

    test("@admin Manual sign out works when session storage is blocked", async () => {
        const header = await browser.createNewPage(HeaderComponent);
        const page = await browser.getPage();
        const callbackUrls: string[] = [];
        const consoleErrors: string[] = [];
        page.on("console", message => {
            if (message.type() === "error") consoleErrors.push(message.text());
        });
        await browser.navigateTo(urls.graphUrl);
        await page.route("**/api/auth/signout*", async route => {
            const callbackUrl = new URLSearchParams(route.request().postData() ?? "").get("callbackUrl");
            if (!callbackUrl) throw new Error("Sign-out request did not include a callback URL");
            callbackUrls.push(callbackUrl);
            await page.context().clearCookies();
            await route.fulfill({ json: { url: new URL(callbackUrl, route.request().url()).toString() } });
        });
        await page.evaluate(() => {
            Object.defineProperty(window, "sessionStorage", {
                configurable: true,
                get() {
                    throw new DOMException("Storage access is blocked", "SecurityError");
                },
            });
        });

        await header.Logout();

        const currentUrl = new URL(page.url());
        expect(currentUrl.pathname).toBe("/login");
        expect(currentUrl.searchParams.get("signedOut")).toBe("true");
        expect(callbackUrls).toEqual(["/login?signedOut=true"]);
        expect(consoleErrors.some(message => message.includes("Failed to read the password reauthentication redirect"))).toBe(false);
        expect(consoleErrors.some(message => message.includes("Failed to clear the password reauthentication redirect"))).toBe(false);
    });

    for (const { aclSaveStatus, signOutFails, signOutFailure, sessionStorageUnavailable, manualLogoutAfterFailure, manualLogoutFailsOnce, signOutResponseOriginMismatch } of [
        { aclSaveStatus: "saved", signOutFails: false, sessionStorageUnavailable: false, signOutResponseOriginMismatch: true },
        { aclSaveStatus: "saved", signOutFails: true, signOutFailure: "error-response", sessionStorageUnavailable: false },
        { aclSaveStatus: "saved", signOutFails: true, signOutFailure: "error-response", manualLogoutAfterFailure: true, sessionStorageUnavailable: false },
        { aclSaveStatus: "saved", signOutFails: true, signOutFailure: "error-response", manualLogoutAfterFailure: true, manualLogoutFailsOnce: true, sessionStorageUnavailable: false },
        { aclSaveStatus: "saved", signOutFails: true, signOutFailure: "error-response", manualLogoutAfterFailure: true, manualLogoutFailsOnce: true, sessionStorageUnavailable: true },
        { aclSaveStatus: "failed", signOutFails: false, sessionStorageUnavailable: false },
        { aclSaveStatus: "unknown", signOutFails: false, sessionStorageUnavailable: false },
        { aclSaveStatus: "failed", signOutFails: true, signOutFailure: "error-response", sessionStorageUnavailable: false },
        { aclSaveStatus: "unknown", signOutFails: true, signOutFailure: "network", sessionStorageUnavailable: false },
        { aclSaveStatus: "failed", signOutFails: false, sessionStorageUnavailable: true },
    ] as const) {
        test(`@admin Settings reports ${aclSaveStatus} ACL persistence when ${signOutFails ? "automatic sign-out fails" : "reauthenticating"}${signOutResponseOriginMismatch ? " with a different auth origin" : ""}${manualLogoutAfterFailure ? " then manually signing out" : ""}${manualLogoutFailsOnce ? " after a manual sign-out error" : ""}${sessionStorageUnavailable ? " with blocked session storage" : ""}`, async () => {
            const username = getRandomString("selfPassword");
            const password = "NewPassword1!";
            const connection = { host: "remote.example.test", port: 6380, username, tls: true };
            const handoffReference = `opaque-${username}`;
            const persistenceWarning = aclSaveStatus === "saved"
                ? ""
                : aclSaveStatus === "failed"
                    ? "FalkorDB reported that ACL SAVE failed. Check the server logs and save the ACL configuration again."
                    : "FalkorDB could not confirm whether the ACL changes were saved to disk; they may already be saved.";
            const settingsUsersPage = await browser.createNewPage(SettingsUsersPage);
            const page = await browser.getPage();
            const updates: unknown[] = [];
            let saveRequests = 0;
            let signOutRequests = 0;
            let requestedCallbackUrl: string | null = null;
            const consoleErrors: string[] = [];
            page.on("console", message => {
                if (message.type() === "error") consoleErrors.push(message.text());
            });
            await page.route(/\/api\/user(?:\/.*)?$/, async route => {
                const request = route.request();
                const path = new URL(request.url()).pathname.replace(/\/$/, "");
                if (request.method() === "GET" && path === "/api/user") {
                    await route.fulfill({ json: { result: [{ username, role: "Admin", keys: ["*"] }] } });
                } else if (path.endsWith("/save")) {
                    saveRequests += 1;
                    await route.fulfill({ json: { message: "Users saved" } });
                } else if (request.method() === "PATCH") {
                    updates.push(request.postDataJSON());
                    if (sessionStorageUnavailable) {
                        await page.evaluate(() => {
                            Object.defineProperty(window, "sessionStorage", {
                                configurable: true,
                                get() {
                                    throw new DOMException("Storage access is blocked", "SecurityError");
                                },
                            });
                        });
                    }
                    await route.fulfill({ json: {
                        message: "User role updated", requiresReauthentication: true, aclSaveStatus, reauthenticationConnection: connection,
                    }, headers: {
                        "Set-Cookie": `${REAUTHENTICATION_HANDOFF_COOKIE}=${handoffReference}; Path=/api/auth; HttpOnly; SameSite=Lax; Max-Age=300`,
                    } });
                } else {
                    await route.fallback();
                }
            });
            await page.route("**/api/auth/signout*", async route => {
                signOutRequests += 1;
                if (signOutFails && signOutRequests === 1) {
                    if (signOutFailure === "network") {
                        await route.abort("failed");
                    } else {
                        const origin = new URL(route.request().url()).origin;
                        await route.fulfill({ json: { url: `${origin}/api/auth/error?error=Configuration` } });
                    }
                    return;
                }
                requestedCallbackUrl = new URLSearchParams(route.request().postData() ?? "").get("callbackUrl");
                if (manualLogoutFailsOnce && signOutRequests === 2) {
                    const origin = new URL(route.request().url()).origin;
                    await route.fulfill({ json: { url: `${origin}/api/auth/error?error=Configuration` } });
                    return;
                }
                if (!requestedCallbackUrl) {
                    await route.fulfill({ status: 400, json: { message: "Missing callback URL" } });
                    return;
                }
                const url = new URL(requestedCallbackUrl, route.request().url());
                if (signOutResponseOriginMismatch) {
                    url.hostname = url.hostname === "localhost" ? "127.0.0.1" : "localhost";
                }
                const handoffCookie = (await page.context().cookies()).find(cookie => cookie.name === REAUTHENTICATION_HANDOFF_COOKIE);
                await page.context().clearCookies();
                if (handoffCookie) await page.context().addCookies([handoffCookie]);
                await route.fulfill({ json: { url: url.toString() } });
            });

            await browser.navigateTo(urls.settingsUrl);
            await settingsUsersPage.navigateToUserTab();
            await settingsUsersPage.editUser(username, { password, role: user.ReadOnly, keys: "reports:*" });
            if (signOutFails) {
                const description = settingsUsersPage.warningToastDescription.filter({ hasText: /automatic sign-out failed\. Sign out manually/ });
                await expect(description).toBeVisible();
                if (persistenceWarning) {
                    await expect(description).toContainText(persistenceWarning);
                } else {
                    await expect(description).not.toContainText(/FalkorDB could not (?:save|confirm) the ACL changes/);
                }
                await expect(page).toHaveURL(url => url.pathname === new URL(urls.settingsUrl).pathname);
                await expect.poll(() => settingsUsersPage.getUserRole(username)).toBe(user.ReadOnly);
                await expect.poll(() => settingsUsersPage.getUserKeysInRow(username)).toBe("reports:*");
                await settingsUsersPage.clickOnEditUserBtn();
                await expect.poll(() => settingsUsersPage.getEditSelectedRole()).toContain(user.ReadOnly);
                expect(await settingsUsersPage.isEditKeyTagVisible("reports:*")).toBe(true);
                if (manualLogoutAfterFailure) {
                    await settingsUsersPage.closeUserForm();
                    expect(await settingsUsersPage.isEditUserFormNotVisible()).toBe(true);
                    await expect(page).toHaveURL(url => url.pathname === new URL(urls.settingsUrl).pathname);
                    const header = new HeaderComponent(page);
                    await header.openLogoutDialog();
                    await header.confirmLogout();
                    if (manualLogoutFailsOnce) {
                        await expect(page).toHaveURL(url => url.pathname === new URL(urls.settingsUrl).pathname);
                        if (!sessionStorageUnavailable) {
                            expect(await page.evaluate(() => window.sessionStorage.getItem("passwordChangeLogoutTarget")))
                                .toBeNull();
                        }
                        await header.confirmLogout();
                    }
                    await expect(page).toHaveURL(url => url.pathname === "/login" && url.searchParams.get("signedOut") === "true");
                    const login = new LoginPage(page);
                    await expect(login.hostField).toHaveValue(connection.host);
                    await expect(login.usernameField).toHaveValue(username);
                }
            } else {
                await expect(page).toHaveURL(url => url.pathname === "/login"
                    && url.searchParams.get("signedOut") === "true"
                    && !url.searchParams.has("passwordChanged")
                    && !url.searchParams.has("aclSaveStatus")
                    && !url.searchParams.has("password")
                    && !url.searchParams.has("ca")
                    && !url.searchParams.has("cert")
                    && !url.searchParams.has("key")
                    && !url.searchParams.has("handoff"));
                const login = new LoginPage(page);
                const handoffCookie = (await page.context().cookies()).find(cookie => cookie.name === REAUTHENTICATION_HANDOFF_COOKIE);
                expect(handoffCookie).toMatchObject({ value: handoffReference, path: "/api/auth", httpOnly: true, sameSite: "Lax" });
                expect(await page.evaluate(() => document.cookie)).not.toContain(handoffReference);
                expect(await page.content()).not.toContain(handoffReference);
                await expect(login.hostField).toHaveValue(connection.host);
                await expect(login.portField).toHaveValue("6380");
                await expect(login.usernameField).toHaveValue(username);
                await expect(login.tlsToggle).toBeChecked();
                await expect(login.passwordField).toHaveValue("");
                if (sessionStorageUnavailable) {
                    await expect(login.passwordChangedMessage).toBeHidden();
                    await expect(login.aclSaveWarning).toBeHidden();
                    expect(consoleErrors.some(message => message.includes("Failed to store password-change notice"))).toBe(true);
                } else {
                    await expect(login.passwordChangedMessage).toHaveText("Your password was changed. Sign in again with your new password.");
                    if (persistenceWarning) {
                        await expect(login.aclSaveWarning).toHaveText(`Your password was changed, but ${persistenceWarning}`);
                    } else {
                        await expect(login.aclSaveWarning).toBeHidden();
                    }
                    expect(await page.evaluate(key => window.sessionStorage.getItem(key), PASSWORD_CHANGE_NOTICE_KEY)).toBeNull();
                    await expect.poll(() => new URL(page.url()).searchParams.has("host")).toBe(false);
                    await page.reload();
                    await expect(login.passwordChangedMessage).toBeHidden();
                    await expect(login.aclSaveWarning).toBeHidden();
                    await expect(login.hostField).not.toHaveValue(connection.host);
                    await expect(login.usernameField).not.toHaveValue(username);
                }
            }
            if (!signOutFails) {
                const callbackUrl = new URL(requestedCallbackUrl ?? "", urls.settingsUrl);
                expect(callbackUrl.searchParams.has("passwordChanged")).toBe(false);
                expect(callbackUrl.searchParams.has("aclSaveStatus")).toBe(false);
            }
            expect(updates).toEqual([{ role: user.ReadOnly, keys: ["reports:*"], password }]);
            expect(saveRequests).toBe(0);
            expect(signOutRequests).toBe(1 + Number(Boolean(manualLogoutAfterFailure)) + Number(Boolean(manualLogoutFailsOnce)));
        });
    }

    test("@admin Another tab's invalid session waits for this tab's password change -> Validate reauthentication login", async () => {
        const username = getRandomString("crossTabPassword");
        const connection = { host: "remote.example.test", port: 6380, username, tls: true };
        const reauthenticationTarget = `/login?host=${connection.host}&port=${connection.port}&username=${username}&tls=true&signedOut=true`;
        const settingsUsersPage = await browser.createNewPage(SettingsUsersPage);
        const page = await browser.getPage();
        const context = page.context();
        let receivePatch!: () => void;
        const patchReceived = new Promise<void>(resolve => { receivePatch = resolve; });
        let releasePatch!: () => void;
        const patchReleased = new Promise<void>(resolve => { releasePatch = resolve; });
        await page.route(/\/api\/user(?:\/.*)?$/, async route => {
            const request = route.request();
            if (request.method() === "GET") {
                await route.fulfill({ json: { result: [{ username, role: "Admin", keys: ["*"] }] } });
            } else if (request.method() === "PATCH") {
                receivePatch();
                await patchReleased;
                await route.fulfill({ json: {
                    message: "User role updated", requiresReauthentication: true, aclSaveStatus: "saved", reauthenticationConnection: connection,
                }, headers: {
                    "Set-Cookie": `${REAUTHENTICATION_HANDOFF_COOKIE}=opaque-${username}; Path=/api/auth; HttpOnly; SameSite=Lax; Max-Age=300`,
                } });
            } else {
                await route.fallback();
            }
        });
        const signOutCallbacks: string[] = [];
        await context.route("**/api/auth/signout*", async route => {
            const callbackUrl = new URLSearchParams(route.request().postData() ?? "").get("callbackUrl") ?? "";
            signOutCallbacks.push(callbackUrl);
            const handoffCookie = (await context.cookies()).find(cookie => cookie.name === REAUTHENTICATION_HANDOFF_COOKIE);
            await context.clearCookies();
            if (handoffCookie) await context.addCookies([handoffCookie]);
            await route.fulfill({ json: { url: new URL(callbackUrl, route.request().url()).toString() } });
        });

        try {
            await browser.navigateTo(urls.settingsUrl);
            await settingsUsersPage.navigateToUserTab();
            await settingsUsersPage.startEditUser(username, { password: "NewPassword1!" });
            await patchReceived;

            // The server has already deleted the shared session's credential, so the other tab's next request is rejected.
            const otherTab = await context.newPage();
            await otherTab.route(/\/api\/connection-info$/, route => route.fulfill({
                status: 401,
                headers: { "X-Session-Invalid": "1" },
                json: { message: "Session expired", code: "SESSION_INVALID" },
            }));
            const invalidSessionResponse = otherTab.waitForResponse(response => response.url().endsWith("/api/connection-info") && response.status() === 401);
            await new SettingsUsersPage(otherTab).openSettings();
            await invalidSessionResponse;
            // Without the cross-tab hold, its bare sign-out request would be sent before the network goes idle.
            await otherTab.waitForLoadState("networkidle");
            expect(signOutCallbacks).toEqual([]);
            await expect(page).toHaveURL(url => url.pathname === new URL(urls.settingsUrl).pathname);

            releasePatch();
            await expect(new LoginPage(page).usernameField).toHaveValue(username);
            await expect.poll(() => new URL(page.url()).pathname).toBe("/login");
            await expect.poll(() => new URL(otherTab.url()).pathname).toBe("/login");
            expect(signOutCallbacks[0]).toBe(reauthenticationTarget);
        } finally {
            releasePatch();
        }
    });

    test("@admin empty connection discovery in another tab waits for the password change", async () => {
        const username = getRandomString("crossTabEmpty");
        const connection = { host: "remote.example.test", port: 6380, username, tls: true };
        const target = `/login?host=${connection.host}&port=${connection.port}&username=${username}&tls=true&signedOut=true`;
        const usersPage = await browser.createNewPage(SettingsUsersPage);
        const page = await browser.getPage();
        const context = page.context();
        let received!: () => void;
        const patchReceived = new Promise<void>(resolve => { received = resolve; });
        let release!: () => void;
        const patchReleased = new Promise<void>(resolve => { release = resolve; });
        await page.route(/\/api\/user(?:\/.*)?$/, async route => {
            if (route.request().method() === "GET") {
                await route.fulfill({ json: { result: [{ username, role: "Admin", keys: ["*"] }] } });
            } else if (route.request().method() === "PATCH") {
                received();
                await patchReleased;
                await route.fulfill({ json: {
                    message: "User role updated", requiresReauthentication: true, aclSaveStatus: "saved", reauthenticationConnection: connection,
                } });
            } else {
                await route.fallback();
            }
        });
        const callbacks: string[] = [];
        await context.route("**/api/auth/signout*", async route => {
            const callback = new URLSearchParams(route.request().postData() ?? "").get("callbackUrl") ?? "";
            callbacks.push(callback);
            await context.clearCookies();
            await route.fulfill({ json: { url: new URL(callback, route.request().url()).toString() } });
        });
        try {
            await browser.navigateTo(urls.settingsUrl);
            await usersPage.navigateToUserTab();
            await usersPage.startEditUser(username, { password: "NewPassword1!" });
            await patchReceived;
            const otherTab = await context.newPage();
            await otherTab.route(/\/api\/connections$/, route => route.fulfill({ json: { connections: [] } }));
            const discovery = otherTab.waitForResponse(response => response.url().endsWith("/api/connections") && response.status() === 200);
            await new SettingsUsersPage(otherTab).openSettings();
            await discovery;
            await otherTab.waitForLoadState("networkidle");
            expect(callbacks).toEqual([]);
            release();
            await expect(new LoginPage(page).usernameField).toHaveValue(username);
            await expect.poll(() => new URL(page.url()).pathname).toBe("/login");
            expect(callbacks[0]).toBe(target);
        } finally {
            release();
        }
    });

    test("@admin opener tab does not inherit password reauthentication target after automatic logout fails", async () => {
        const username = getRandomString("crossTabFailure");
        const connection = { host: "remote.example.test", port: 6380, username, tls: true };
        const usersPage = await browser.createNewPage(SettingsUsersPage);
        const page = await browser.getPage();
        const context = page.context();
        await page.route(/\/api\/user(?:\/.*)?$/, async route => {
            if (route.request().method() === "GET") {
                await route.fulfill({ json: { result: [{ username, role: "Admin", keys: ["*"] }] } });
            } else if (route.request().method() === "PATCH") {
                await route.fulfill({ json: {
                    message: "User role updated", requiresReauthentication: true, aclSaveStatus: "saved", reauthenticationConnection: connection,
                } });
            } else {
                await route.fallback();
            }
        });
        let signOutRequests = 0;
        let sessionSignedOut = false;
        const callbacks: string[] = [];
        await context.route("**/api/auth/session*", async route => {
            const response = await route.fetch();
            if (sessionSignedOut) {
                await route.fulfill({ json: null });
            } else {
                await route.fulfill({ response });
            }
        });
        await context.route("**/api/auth/signout*", async route => {
            signOutRequests += 1;
            if (signOutRequests === 1) {
                await route.abort("failed");
                return;
            }
            const callback = new URLSearchParams(route.request().postData() ?? "").get("callbackUrl") ?? "";
            callbacks.push(callback);
            sessionSignedOut = true;
            await context.clearCookies();
            await route.fulfill({ json: { url: new URL(callback, route.request().url()).toString() } });
        });

        await browser.navigateTo(urls.settingsUrl);
        const otherTab = await context.newPage();
        const otherTabUsersPage = new SettingsUsersPage(otherTab);
        await otherTabUsersPage.openSettings();
        await usersPage.navigateToUserTab();
        await usersPage.editUser(username, { password: "NewPassword1!" });
        await expect(usersPage.warningToastDescription.filter({ hasText: /automatic sign-out failed/ })).toBeVisible();
        const popupPromise = page.waitForEvent("popup");
        await page.evaluate(url => { window.open(url, "_blank"); }, urls.settingsUrl);
        const popup = await popupPromise;
        await popup.waitForLoadState("networkidle");
        await otherTab.route(/\/api\/connection-info$/, route => sessionSignedOut
            ? route.fallback()
            : route.fulfill({
                status: 401,
                headers: { "X-Session-Invalid": "1" },
                json: { message: "Session expired", code: "SESSION_INVALID" },
            }));
        await otherTabUsersPage.reload();
        await expect(new LoginPage(page).usernameField).toHaveValue(username);
        await expect.poll(() => new URL(page.url()).pathname).toBe("/login");
        await expect.poll(() => new URL(otherTab.url()).pathname).toBe("/login");
        expect(new URL(otherTab.url()).searchParams.has("username")).toBe(false);
        await expect.poll(() => {
            const url = new URL(popup.url());
            return `${url.pathname}${url.search}`;
        }).toBe("/login");
        await expect(new LoginPage(popup).passwordChangedMessage).toBeHidden();
        expect(callbacks).toEqual(["/login"]);
    });

    test("@admin Login ignores password-change URL flags", async () => {
        const login = await browser.createNewPage(LoginPage);
        const page = await browser.getPage();
        await page.context().clearCookies();
        await page.route("**/api/connections/preconfigured", route => route.fulfill({
            json: { configured: false, autoConnect: false },
        }));

        await browser.navigateTo(`${urls.loginUrl}?passwordChanged=true&aclSaveStatus=failed`);

        await expect(login.logInButton).toBeVisible();
        await expect(login.passwordChangedMessage).toBeHidden();
        await expect(login.aclSaveWarning).toBeHidden();
    });

    test("@admin Search before the users load -> select the match -> Validate only that user is selected", async () => {
        const settingsUsersPage = await browser.createNewPage(SettingsUsersPage);
        const username = getRandomString('user');
        const users = [{ username, role: user.ReadWrite, keys: ["*"] }, { username: getRandomString('other'), role: user.ReadOnly, keys: ["*"] }];
        let releaseUsers!: () => void;
        const usersReleased = new Promise<void>(resolve => { releaseUsers = resolve; });
        await (await browser.getPage()).route(/\/api\/user$/, async route => {
            await usersReleased;
            await route.fulfill({ json: { result: users } });
        });
        await browser.navigateTo(urls.settingsUrl);
        await settingsUsersPage.navigateToUserTab();
        await settingsUsersPage.searchForElement(username);
        releaseUsers();
        await settingsUsersPage.clickUserCheckboxBtn(username);
        await expect.poll(() => settingsUsersPage.isEditUserButtonEnabled()).toBe(true);
    });

    test("@admin Select two users -> search hides one -> Validate only the visible user stays selected", async () => {
        const settingsUsersPage = await browser.createNewPage(SettingsUsersPage);
        const username = getRandomString('user');
        const hiddenUsername = getRandomString('other');
        await (await browser.getPage()).route(/\/api\/user$/, route => route.fulfill({
            json: { result: [{ username, role: user.ReadWrite, keys: ["*"] }, { username: hiddenUsername, role: user.ReadOnly, keys: ["*"] }] },
        }));
        await browser.navigateTo(urls.settingsUrl);
        await settingsUsersPage.navigateToUserTab();
        await settingsUsersPage.clickUserCheckboxBtn(username);
        await settingsUsersPage.clickUserCheckboxBtn(hiddenUsername);
        await expect.poll(() => settingsUsersPage.isEditUserButtonEnabled()).toBe(false);
        await settingsUsersPage.searchForElement(username);
        // Edit enables only for a single selection, so this proves the hidden user was unselected.
        await expect.poll(() => settingsUsersPage.isEditUserButtonEnabled()).toBe(true);
    });

    test("@admin Add one new user -> validating user exists in the users list", async () => {
        const settingsUsersPage = await browser.createNewPage(SettingsUsersPage, urls.settingsUrl);
        await settingsUsersPage.navigateToUserTab();
        const username = getRandomString('user');
        await settingsUsersPage.addUser({ userName: username, role: user.ReadWrite, password: user.password, confirmPassword: user.confirmPassword });
        const isVisible = await settingsUsersPage.verifyUserExists(username);
        await settingsUsersPage.removeUser(username);
        expect(isVisible).toBe(true);
        apiCall.deleteUsers({ users: [{ username }] });
    });

    test("@admin Add one user -> remove one user -> Validate that the user has been removed", async () => {
        const settingsUsersPage = await browser.createNewPage(SettingsUsersPage, urls.settingsUrl);
        await settingsUsersPage.navigateToUserTab();
        const username = getRandomString('user');
        await settingsUsersPage.addUser({ userName: username, role: user.ReadWrite, password: user.password, confirmPassword: user.confirmPassword });
        await settingsUsersPage.removeUser(username);
        await settingsUsersPage.refreshPage();
        await settingsUsersPage.navigateToUserTab();
        const isVisible = await settingsUsersPage.verifyUserExists(username);
        expect(isVisible).toBe(false);
    });

    test("@admin Add one user -> change the role -> Validate that the user role have been changed", async () => {
        const username = getRandomString('user');
        await apiCall.createUsers({ username, password: user.password, role: user.ReadWrite });
        const settingsUsersPage = await browser.createNewPage(SettingsUsersPage, urls.settingsUrl);
        await settingsUsersPage.navigateToUserTab();
        await settingsUsersPage.modifyUserRole(username, user.ReadOnly);
        await settingsUsersPage.refreshPage();
        await settingsUsersPage.navigateToUserTab();
        const newUserRole = await settingsUsersPage.getUserRole(username);
        expect(newUserRole).toBe("Read-Only");
        apiCall.deleteUsers({ users: [{ username }] });
    });

    const searchData = [
        { invalidPassword: 'Test123', description: "short password" },
        { invalidPassword: 'Test1234', description: "without special character" },
        { invalidPassword: 'Testtes@', description: "without digits" },
        { invalidPassword: 'TESTES1@', description: "without lowercase letters" },
        { invalidPassword: 'testte1@', description: "without uppercase letters" },
        { invalidPassword: '', description: "without password" }
    ];

    searchData.forEach(({ invalidPassword, description }) => {
        test(`@admin Enter password for new user: ${invalidPassword} reason: ${description} `, async () => {
            const settingsUsersPage = await browser.createNewPage(SettingsUsersPage, urls.settingsUrl);
            await settingsUsersPage.navigateToUserTab();
            const username = getRandomString('user');
            await settingsUsersPage.addUser({ userName: username, role: user.ReadWrite, password: invalidPassword, confirmPassword: invalidPassword });
            await settingsUsersPage.refreshPage();
            await settingsUsersPage.navigateToUserTab();
            const isVisible = await settingsUsersPage.verifyUserExists(username);
            expect(isVisible).toEqual(false);
        });
    });

    test("@admin Attempt to add a user without assigning a role -> Verify that the user has not been added", async () => {
        const settingsUsersPage = await browser.createNewPage(SettingsUsersPage, urls.settingsUrl);
        await settingsUsersPage.navigateToUserTab();
        const username = getRandomString('user');
        await settingsUsersPage.addUser({ userName: username, password: user.password, confirmPassword: user.confirmPassword });
        await settingsUsersPage.refreshPage();
        await settingsUsersPage.navigateToUserTab();
        const isVisible = await settingsUsersPage.verifyUserExists(username);
        expect(isVisible).toBe(false);
    });

    test("@admin Attempt to delete the default admin user -> Verify delete button is disabled.", async () => {
        const settingsUsersPage = await browser.createNewPage(SettingsUsersPage, urls.settingsUrl);
        await settingsUsersPage.navigateToUserTab();
        await settingsUsersPage.clickUserCheckboxBtn('default');
        const isDeleteDisabled = await settingsUsersPage.isDeleteUserButtonDisabled();
        expect(isDeleteDisabled).toBe(true);
    });

    test("@admin API Test: Add user via API -> Validated user existing via UI -> Delete user via API.", async () => {
        const username = getRandomString('user');
        await apiCall.createUsers({ username, password: user.password, role: user.ReadOnly });
        const settingsUsersPage = await browser.createNewPage(SettingsUsersPage, urls.settingsUrl);
        await settingsUsersPage.navigateToUserTab();
        await new Promise(resolve => { setTimeout(resolve, 1000); });
        expect(await settingsUsersPage.verifyUserExists(username)).toEqual(true);
        await apiCall.deleteUsers({ users: [{ username }] });
    });

    test(`@admin API Test: without passing a username, Attempt to add a user via api and validate the user was not added via ui`, async () => {
        const username = '';
        await apiCall.createUsers({ username, password: user.password, role: user.ReadOnly });
        const settingsUsersPage = await browser.createNewPage(SettingsUsersPage, urls.settingsUrl);
        await settingsUsersPage.navigateToUserTab();
        const isVisible = await settingsUsersPage.verifyUserExists(username);
        expect(isVisible).toEqual(false);
    });

    test(`@admin API Test: without passing a role, Attempt to add a user via api and validate the user was not added via ui`, async () => {
        const username = getRandomString('user');
        await apiCall.createUsers({ username, password: user.password, role: '' });
        const settingsUsersPage = await browser.createNewPage(SettingsUsersPage, urls.settingsUrl);
        await settingsUsersPage.navigateToUserTab();
        const isVisible = await settingsUsersPage.verifyUserExists(username);
        expect(isVisible).toEqual(false);
    });
    
    test(`@admin API Test: without passing a password, Attempt to add a user via api and validate the user was not added via ui`, async () => {
        const username = getRandomString('user');
        await apiCall.createUsers({ username, password: '', role: user.ReadOnly });
        const settingsUsersPage = await browser.createNewPage(SettingsUsersPage, urls.settingsUrl);
        await settingsUsersPage.navigateToUserTab();
        const isVisible = await settingsUsersPage.verifyUserExists(username);
        expect(isVisible).toEqual(false);
    });

    test(`@admin Validate user search filters table results`, async () => {
        const username = getRandomString('user');
        await apiCall.createUsers({ username, password: user.password, role: user.ReadOnly });
        const settingsUsersPage = await browser.createNewPage(SettingsUsersPage, urls.settingsUrl);
        await settingsUsersPage.navigateToUserTab();
        await settingsUsersPage.searchForElement(username);
        await expect.poll(() => settingsUsersPage.getTableRolesCount()).toBe(1);
        await apiCall.deleteUsers({ users: [{ username }] });
    });

    test("@admin Edit user -> change role via edit form -> Validate role changed", async () => {
        const username = getRandomString('user');
        await apiCall.createUsers({ username, password: user.password, role: user.ReadWrite });
        const settingsUsersPage = await browser.createNewPage(SettingsUsersPage, urls.settingsUrl);
        await settingsUsersPage.navigateToUserTab();
        await settingsUsersPage.editUser(username, { role: user.ReadOnly });
        await settingsUsersPage.refreshPage();
        await settingsUsersPage.navigateToUserTab();
        const newUserRole = await settingsUsersPage.getUserRole(username);
        expect(newUserRole).toBe("Read-Only");
        await apiCall.deleteUsers({ users: [{ username }] });
    });

    test("@admin Edit user -> change key permissions via edit form -> Validate keys changed", async () => {
        const username = getRandomString('user');
        await apiCall.createUsers({ username, password: user.password, role: user.ReadWrite });
        const settingsUsersPage = await browser.createNewPage(SettingsUsersPage, urls.settingsUrl);
        await settingsUsersPage.navigateToUserTab();
        await settingsUsersPage.editUser(username, { keys: "myprefix:*" });
        await settingsUsersPage.refreshPage();
        await settingsUsersPage.navigateToUserTab();
        const newKeys = await settingsUsersPage.getUserKeys(username);
        expect(newKeys).toBe("myprefix:*");
        await apiCall.deleteUsers({ users: [{ username }] });
    });

    test("@admin Edit user -> change password via edit form -> Validate login with new password", async () => {
        const username = getRandomString('user');
        const newPassword = "NewPass1@";
        const tokenName = getRandomString('new-password-login');
        await apiCall.createUsers({ username, password: user.password, role: user.ReadWrite });
        try {
            const settingsUsersPage = await browser.createNewPage(SettingsUsersPage, urls.settingsUrl);
            await settingsUsersPage.navigateToUserTab();
            await settingsUsersPage.editUser(username, { password: newPassword, confirmPassword: newPassword });

            // Signing in with credentials authenticates against FalkorDB as that user.
            const login = (password: string) => apiCall.generateTokenWithCredentialsRaw({ username, password, name: tokenName });
            await expect.poll(async () => (await login(user.password)).status).toBe(401);
            expect((await login(newPassword)).status).toBe(200);
        } finally {
            const { tokens } = await apiCall.listTokens();
            await Promise.all(tokens.filter(({ name }) => name === tokenName).map(({ token_id: id }) => apiCall.revokeToken(id)));
            await apiCall.deleteUsers({ users: [{ username }] });
        }
    });

    test("@admin Searching before the user list loads selects only the clicked user", async () => {
        const username = getRandomString('user');
        await apiCall.createUsers({ username, password: user.password, role: user.ReadWrite });
        try {
            const settingsUsersPage = await browser.createNewPage(SettingsUsersPage, urls.settingsUrl);
            const page = await browser.getPage();
            let releaseUserList!: () => void;
            const userListHeld = new Promise<void>((resolve) => { releaseUserList = resolve; });
            await page.route("**/api/user", async (route) => {
                if (route.request().method() === "GET") await userListHeld;
                await route.fallback();
            });
            await settingsUsersPage.navigateToUserTab();
            await settingsUsersPage.searchForElement(username);
            releaseUserList();
            await settingsUsersPage.clickUserCheckboxBtn(username);
            expect(await settingsUsersPage.isEditUserButtonDisabled()).toBe(false);
        } finally {
            await apiCall.deleteUsers({ users: [{ username }] });
        }
    });

    test("@admin Searching a selected user out of view clears the selection", async () => {
        const selected = getRandomString('user');
        const other = getRandomString('user');
        await apiCall.createUsers({ username: selected, password: user.password, role: user.ReadWrite });
        await apiCall.createUsers({ username: other, password: user.password, role: user.ReadWrite });
        try {
            const settingsUsersPage = await browser.createNewPage(SettingsUsersPage, urls.settingsUrl);
            await settingsUsersPage.navigateToUserTab();
            await settingsUsersPage.searchForElement(selected);
            await settingsUsersPage.clickUserCheckboxBtn(selected);
            expect(await settingsUsersPage.isEditUserButtonDisabled()).toBe(false);
            await settingsUsersPage.searchForElement(other);
            await expect.poll(() => settingsUsersPage.isEditUserButtonDisabled()).toBe(true);
        } finally {
            await apiCall.deleteUsers({ users: [{ username: selected }, { username: other }] });
        }
    });

    test("@admin Edit button disabled when default user is selected", async () => {
        const settingsUsersPage = await browser.createNewPage(SettingsUsersPage, urls.settingsUrl);
        await settingsUsersPage.navigateToUserTab();
        await settingsUsersPage.clickUserCheckboxBtn('default');
        const isEditDisabled = await settingsUsersPage.isEditUserButtonDisabled();
        expect(isEditDisabled).toBe(true);
    });

    test("@admin Edit button disabled when no user is selected", async () => {
        const settingsUsersPage = await browser.createNewPage(SettingsUsersPage, urls.settingsUrl);
        await settingsUsersPage.navigateToUserTab();
        const isEditDisabled = await settingsUsersPage.isEditUserButtonDisabled();
        expect(isEditDisabled).toBe(true);
    });

    test("@admin API Test: Update user role via PATCH -> Validate role changed via UI", async () => {
        const username = getRandomString('user');
        await apiCall.createUsers({ username, password: user.password, role: user.ReadWrite });
        await apiCall.updateUser(username, { role: user.ReadOnly });
        const settingsUsersPage = await browser.createNewPage(SettingsUsersPage, urls.settingsUrl);
        await settingsUsersPage.navigateToUserTab();
        const newUserRole = await settingsUsersPage.getUserRole(username);
        expect(newUserRole).toBe("Read-Only");
        await apiCall.deleteUsers({ users: [{ username }] });
    });

    test("@admin API Test: Update user with password and keys via PATCH", async () => {
        const username = getRandomString('user');
        await apiCall.createUsers({ username, password: user.password, role: user.ReadWrite });
        await apiCall.updateUser(username, { role: user.ReadWrite, keys: ["test:*"], password: "NewPass1@" });
        const settingsUsersPage = await browser.createNewPage(SettingsUsersPage, urls.settingsUrl);
        await settingsUsersPage.navigateToUserTab();
        const newKeys = await settingsUsersPage.getUserKeys(username);
        expect(newKeys).toBe("test:*");
        await apiCall.deleteUsers({ users: [{ username }] });
    });

    const invalidCreateBodies: { description: string, body: (username: string) => Record<string, unknown>, message: string }[] = [
        { description: "missing username", body: () => ({ password: user.password, role: user.ReadWrite }), message: "username: Username is required" },
        { description: "empty username", body: () => ({ username: "", password: user.password, role: user.ReadWrite }), message: "username: Username cannot be empty" },
        { description: "missing password", body: (username) => ({ username, role: user.ReadWrite }), message: "password: Password is required" },
        { description: "empty password", body: (username) => ({ username, password: "", role: user.ReadWrite }), message: "password: Password cannot be empty" },
        { description: "missing role", body: (username) => ({ username, password: user.password }), message: "role: Role is required" },
        { description: "unknown role", body: (username) => ({ username, password: user.password, role: "Superuser" }), message: "Invalid role" },
        { description: "empty key", body: (username) => ({ username, password: user.password, role: user.ReadWrite, keys: [""] }), message: "keys.0: Key cannot be empty" },
    ];

    invalidCreateBodies.forEach(({ description, body, message }) => {
        test(`@admin API Test: POST /api/user with ${description} -> Validate 400 and the user was not created`, async () => {
            const username = getRandomString('user');
            const payload = body(username);
            try {
                const response = await apiCall.createUserWithStatus(payload);
                expect(response.status).toBe(400);
                expect(response.body.message).toBe(message);
                expect(response.location).toBeUndefined();
                if (payload.username) {
                    expect(await listUsernames(apiCall)).not.toContain(username);
                }
            } finally {
                await removeUsers(apiCall, username);
            }
        });
    });

    test("@admin API Test: POST /api/user with valid body -> Validate 201, Location header and the user in the list with its role", async () => {
        const username = getRandomString('user');
        try {
            const response = await apiCall.createUserWithStatus({ username, password: user.password, role: user.ReadOnly });
            expect(response.status).toBe(201);
            expect(response.body.message).toBe("Success");
            expect(response.location).toBe(`/api/db/user/${username}`);
            const { result } = await apiCall.getUsers();
            expect(result.find(listed => listed.username === username)?.role).toBe(user.ReadOnly);
        } finally {
            await removeUsers(apiCall, username);
        }
    });

    test("@admin API Test: POST /api/user with an existing username -> Validate 409 and the original user is unchanged", async () => {
        const username = getRandomString('user');
        try {
            const created = await apiCall.createUserWithStatus({ username, password: user.password, role: user.ReadWrite });
            expect(created.status).toBe(201);
            const duplicate = await apiCall.createUserWithStatus({ username, password: user.password, role: user.ReadOnly });
            expect(duplicate.status).toBe(409);
            expect(duplicate.body.message).toBe(`User ${username} already exists`);
            expect(duplicate.location).toBeUndefined();
            const { result } = await apiCall.getUsers();
            expect(result.find(listed => listed.username === username)?.role).toBe(user.ReadWrite);
        } finally {
            await removeUsers(apiCall, username);
        }
    });

    const invalidDeleteBodies = [
        { description: "an empty users list", body: { users: [] }, message: "users: At least one user is required" },
        { description: "an empty username", body: { users: [{ username: "" }] }, message: "users.0.username: Username cannot be empty" },
    ];

    invalidDeleteBodies.forEach(({ description, body, message }) => {
        test(`@admin API Test: DELETE /api/user with ${description} -> Validate 400 and existing users are kept`, async () => {
            const username = getRandomString('user');
            try {
                const created = await apiCall.createUserWithStatus({ username, password: user.password, role: user.ReadWrite });
                expect(created.status).toBe(201);
                const response = await apiCall.deleteUsersWithStatus(body);
                expect(response.status).toBe(400);
                expect(response.body.message).toBe(message);
                expect(await listUsernames(apiCall)).toContain(username);
            } finally {
                await removeUsers(apiCall, username);
            }
        });
    });

    test("@admin API Test: DELETE /api/user with valid body -> Validate 200 and the user is gone while the other user stays", async () => {
        const removed = getRandomString('user');
        const kept = getRandomString('user');
        try {
            const createdRemoved = await apiCall.createUserWithStatus({ username: removed, password: user.password, role: user.ReadWrite });
            const createdKept = await apiCall.createUserWithStatus({ username: kept, password: user.password, role: user.ReadWrite });
            expect(createdRemoved.status).toBe(201);
            expect(createdKept.status).toBe(201);
            const response = await apiCall.deleteUsersWithStatus({ users: [{ username: removed }] });
            expect(response.status).toBe(200);
            expect(response.body.message).toBe("Users deleted");
            const usernames = await listUsernames(apiCall);
            expect(usernames).not.toContain(removed);
            expect(usernames).toContain(kept);
        } finally {
            await removeUsers(apiCall, removed, kept);
        }
    });

    test(`@admin API Test: POST /api/user/save as an admin passes the admin guard and reaches ACL SAVE`, async () => {
        const response = await apiCall.saveUsersWithStatus("admin");
        // Without an aclfile (as in CI) Redis rejects ACL SAVE itself, so either outcome proves the guard let it through.
        if (response.status === 200) {
            expect(response.body.message).toBe("ACL saved to disk");
        } else {
            expect(response.status).toBe(400);
            expect(response.body.message).toMatch(/not configured to use an ACL file/);
        }
    });

    test("@admin API Test: PATCH saves and reloads the default user's new password", async ({ playwright }) => {
        const newPassword = `New!${crypto.randomUUID()}`;
        const endpoint = { host: "localhost", port: 6381, username: "default", tls: false };
        const origin = new URL(urls.loginUrl).origin;
        const request = await playwright.request.newContext({
            baseURL: origin,
            storageState: { cookies: [], origins: [] },
            extraHTTPHeaders: { Origin: origin },
        });
        const getCsrfToken = async () => (await (await request.get("/api/auth/csrf")).json()).csrfToken;
        const signIn = async (password: string) => {
            const result = await request.post("/api/auth/callback/credentials", {
                headers: { "X-Auth-Return-Redirect": "1" },
                form: { ...endpoint, csrfToken: await getCsrfToken(), callbackUrl: origin, password },
            });
            expect(result.ok()).toBe(true);
            return (await request.get("/api/auth/session")).json();
        };
        const signOut = async () => request.post("/api/auth/signout", {
            form: { csrfToken: await getCsrfToken() },
        });

        let testError: unknown;
        try {
            expect(await signIn("")).toMatchObject({ user: { username: "default" } });

            const response = await request.patch("/api/user/default", {
                data: { role: "Admin", keys: ["*"], password: newPassword },
            });
            expect(response.status()).toBe(200);
            expect(await response.json()).toMatchObject({
                requiresReauthentication: true,
                aclSaveStatus: "saved",
                reauthenticationConnection: endpoint,
            });
            expect((await signOut()).ok()).toBe(true);

            const aclClient = createClient({
                username: "default",
                password: newPassword,
                socket: { host: "localhost", port: endpoint.port },
            });
            try {
                await aclClient.connect();
                expect(await aclClient.sendCommand(["ACL", "LOAD"])).toBe("OK");
                await expect(aclClient.sendCommand(["AUTH", "default", ""])).rejects.toThrow();
            } finally {
                if (aclClient.isOpen) await aclClient.quit();
            }

            expect(await signIn(newPassword)).toMatchObject({ user: { username: "default" } });
        } catch (error) {
            testError = error;
            throw error;
        } finally {
            try {
                const resetDefaultUser = async (password: string) => {
                    const client = createClient({
                        username: "default",
                        ...(password ? { password } : {}),
                        socket: { host: "localhost", port: endpoint.port },
                    });
                    try {
                        await client.connect();
                        await client.sendCommand(["ACL", "SETUSER", "default", "resetpass", "nopass"]);
                        await client.sendCommand(["ACL", "SAVE"]);
                    } finally {
                        if (client.isOpen) await client.quit();
                    }
                };
                try {
                    await resetDefaultUser(newPassword);
                } catch {
                    await resetDefaultUser("");
                }
            } catch (cleanupError) {
                console.error("Failed to restore the ACL fixture's passwordless default user:", cleanupError);
                if (!testError) throw cleanupError;
            } finally {
                try {
                    const result = await signOut();
                    if (!result.ok()) console.warn(`ACL persistence test sign-out returned HTTP ${result.status()}`);
                } catch (error) {
                    console.warn("ACL persistence test sign-out failed:", error);
                } finally {
                    await request.dispose();
                }
            }
        }
    });

    test("@admin API Test: PATCH requires reauthentication only for the temporary admin's own password", async ({ playwright }) => {
        const username = getRandomString("passwordAdmin");
        const otherUser = getRandomString("passwordOther");
        const oldPassword = `Old!${crypto.randomUUID()}`;
        const newPassword = `New!${crypto.randomUUID()}`;
        const origin = new URL(urls.loginUrl).origin;
        const endpoint = { host: "localhost", port: 6379, username, tls: false };
        const getHandoffCookie = async () => (await request.storageState()).cookies.find(cookie => cookie.name === REAUTHENTICATION_HANDOFF_COOKIE);
        const request = await playwright.request.newContext({
            baseURL: origin,
            storageState: { cookies: [], origins: [] },
            extraHTTPHeaders: { Origin: origin },
        });
        const getCsrfToken = async () => (await (await request.get("/api/auth/csrf")).json()).csrfToken;
        const signIn = async (password: string, signInEndpoint = endpoint) => {
            const result = await request.post("/api/auth/callback/credentials", {
                headers: { "X-Auth-Return-Redirect": "1" },
                form: { ...signInEndpoint, csrfToken: await getCsrfToken(), callbackUrl: origin, password },
            });
            expect(result.ok()).toBe(true);
            return (await request.get("/api/auth/session")).json();
        };
        const signOut = async () => request.post("/api/auth/signout", {
            form: { csrfToken: await getCsrfToken() },
        });

        try {
            expect((await apiCall.createUserWithStatus({ username, role: "Admin", password: oldPassword }, "admin")).status).toBe(201);
            expect((await apiCall.createUserWithStatus({ username: otherUser, role: user.ReadWrite, password: oldPassword }, "admin")).status).toBe(201);
            expect(await signIn(oldPassword)).toMatchObject({ user: { username } });

            const otherEdit = await request.patch(`/api/user/${encodeURIComponent(otherUser)}`, {
                data: { role: user.ReadWrite, password: newPassword },
            });
            expect(otherEdit.status()).toBe(200);
            expect(await otherEdit.json()).toEqual({ message: "User role updated", requiresReauthentication: false });

            const selfEdit = await request.patch(`/api/user/${encodeURIComponent(username)}`, {
                data: { role: "Admin", password: newPassword },
            });
            expect(selfEdit.status()).toBe(200);
            const responseBody = await selfEdit.json();
            expect(responseBody).toMatchObject({
                message: "User role updated",
                requiresReauthentication: true,
                reauthenticationConnection: endpoint,
            });
            expect(["saved", "failed", "unknown"]).toContain(responseBody.aclSaveStatus);
            expect(selfEdit.headers()["set-cookie"]).toContain(`${REAUTHENTICATION_HANDOFF_COOKIE}=`);
            const issuedHandoffCookie = await getHandoffCookie();
            expect(issuedHandoffCookie).toMatchObject({ path: "/api/auth", httpOnly: true, sameSite: "Lax", secure: false });
            if (!issuedHandoffCookie) throw new Error("Password reauthentication handoff cookie was not set");
            expect(JSON.stringify(responseBody)).not.toContain(issuedHandoffCookie.value);
            expect(selfEdit.url()).not.toContain(issuedHandoffCookie.value);
            expect((await signOut()).ok()).toBe(true);
            expect(await getHandoffCookie()).toMatchObject({ value: issuedHandoffCookie.value });
            expect((await signIn(oldPassword))?.user).toBeUndefined();
            expect(await getHandoffCookie()).toMatchObject({ value: issuedHandoffCookie.value });
            expect((await signIn(newPassword, { ...endpoint, tls: true }))?.user).toBeUndefined();
            expect(await getHandoffCookie()).toMatchObject({ value: issuedHandoffCookie.value });
            expect(await signIn(newPassword)).toMatchObject({ user: { username } });
            expect(await getHandoffCookie()).toBeUndefined();

            const secondPassword = `Newer!${crypto.randomUUID()}`;
            const secondSelfEdit = await request.patch(`/api/user/${encodeURIComponent(username)}`, {
                data: { role: "Admin", password: secondPassword },
            });
            expect(secondSelfEdit.status()).toBe(200);
            const secondHandoffCookie = await getHandoffCookie();
            if (!secondHandoffCookie) throw new Error("Second password reauthentication handoff cookie was not set");
            expect((await signOut()).ok()).toBe(true);
            expect(await signIn(newPassword, { ...endpoint, username: otherUser })).toMatchObject({
                user: { username: otherUser },
            });
            expect(await getHandoffCookie()).toMatchObject({ value: secondHandoffCookie.value });
            expect((await signOut()).ok()).toBe(true);
            expect(await signIn(secondPassword)).toMatchObject({ user: { username } });
            expect(await getHandoffCookie()).toBeUndefined();
        } finally {
            try {
                const result = await signOut();
                if (!result.ok()) console.warn(`Temporary password test sign-out returned HTTP ${result.status()}`);
            } catch (error) {
                console.warn("Temporary password test sign-out failed:", error);
            } finally {
                await request.dispose();
                await removeUsers(apiCall, username, otherUser);
            }
        }
    });

    // Every request below is made as the project's own (non-admin) user; the admin calls only seed and verify.
    const nonAdminRoles = [
        { tag: "@readonly", label: "read-only" },
        { tag: "@readwrite", label: "read-write" },
    ];

    nonAdminRoles.forEach(({ tag, label }) => {
        test(`${tag} API Test: POST /api/user as a ${label} user -> Validate 403 and no user is created`, async () => {
            const username = getRandomString('user');
            try {
                const response = await apiCall.createUserWithStatus({ username, password: user.password, role: user.ReadWrite });
                expect(response.status).toBe(403);
                expect(response.body.message).toBe(ADMIN_ONLY_MESSAGE);
                expect(response.location).toBeUndefined();
                expect(await listUsernames(apiCall, "admin")).not.toContain(username);
            } finally {
                await removeUsers(apiCall, username);
            }
        });

        test(`${tag} API Test: DELETE /api/user as a ${label} user -> Validate 403 and the user is kept`, async () => {
            const username = getRandomString('user');
            try {
                const created = await apiCall.createUserWithStatus({ username, password: user.password, role: user.ReadWrite }, "admin");
                expect(created.status).toBe(201);
                const response = await apiCall.deleteUsersWithStatus({ users: [{ username }] });
                expect(response.status).toBe(403);
                expect(response.body.message).toBe(ADMIN_ONLY_MESSAGE);
                expect(await listUsernames(apiCall, "admin")).toContain(username);
            } finally {
                await removeUsers(apiCall, username);
            }
        });

        test(`${tag} API Test: PATCH /api/user/[user] as a ${label} user -> Validate 403 and the user is unchanged`, async () => {
            const username = getRandomString('user');
            try {
                const created = await apiCall.createUserWithStatus({ username, password: user.password, role: user.ReadWrite }, "admin");
                expect(created.status).toBe(201);
                const response = await apiCall.updateUserWithStatus(username, { role: user.ReadOnly });
                expect(response.status).toBe(403);
                expect(response.body.message).toBe(ADMIN_ONLY_MESSAGE);
                const { result } = await apiCall.getUsers("admin");
                expect(result.find(listed => listed.username === username)?.role).toBe(user.ReadWrite);
            } finally {
                await removeUsers(apiCall, username);
            }
        });

        test(`${tag} API Test: POST /api/user/save as a ${label} user -> Validate 403`, async () => {
            const response = await apiCall.saveUsersWithStatus();
            expect(response.status).toBe(403);
            expect(response.body.message).toBe(ADMIN_ONLY_MESSAGE);
        });
    });
});

test.describe("Password reauthentication graph ownership", () => {
    test.use({ storageState: { cookies: [], origins: [] } });

    test("@admin Manual password logout clears results before another user signs in", async ({ page, playwright }) => {
        const origin = new URL(urls.graphUrl).origin;
        const username = getRandomString("reauth");
        const editedUser = getRandomString("editing");
        const graphName = getRandomString("reauth");
        const marker = getRandomString("private");
        const admin = await playwright.request.newContext({ baseURL: origin, extraHTTPHeaders: { Origin: origin } });
        let userCreated = false;
        let graphCreated = false;
        try {
            for (const request of [admin, page.request]) {
                const csrf = await (await request.get(`${origin}/api/auth/csrf`)).json();
                const login = await request.post(`${origin}/api/auth/callback/credentials`, {
                    headers: { Origin: origin, "X-Auth-Return-Redirect": "1" },
                    form: { csrfToken: csrf.csrfToken, callbackUrl: origin, host: "localhost", port: "6379", username: "default", password: "", tls: "false" },
                });
                expect(login.ok()).toBe(true);
                expect((await (await request.get(`${origin}/api/auth/session`)).json())?.user?.host).toBe("localhost");
            }
            const createdUser = await admin.post("/api/user", { data: { username, password: user.password, role: user.ReadWrite, keys: ["*"] } });
            expect(createdUser.status(), await createdUser.text()).toBe(201);
            userCreated = true;
            const createdGraph = await admin.post(`/api/graph/${encodeURIComponent(graphName)}`);
            expect(createdGraph.ok(), await createdGraph.text()).toBe(true);
            graphCreated = true;
            await page.route("**/api/graph", async route => {
                if (route.request().method() === "GET") await route.fulfill({ json: { opts: [graphName] } });
                else await route.continue();
            });
            await page.addInitScript(() => localStorage.setItem("tutorial", "false"));
            const graph = new GraphPage(page);
            await graph.openGraph();
            await graph.selectGraphByName(graphName);
            await graph.insertQuery(`RETURN '${marker}' AS secret`);
            await graph.clickRunQuery(false);
            await graph.clickTableTab();
            await expect(graph.resultRow(marker)).toBeVisible();

            await page.route(/\/api\/user(?:\/.*)?$/, async route => {
                const request = route.request();
                if (request.method() === "GET") {
                    await route.fulfill({ json: { result: [{ username: editedUser, role: "Admin", keys: ["*"] }] } });
                } else if (request.method() === "PATCH") {
                    await route.fulfill({
                        json: { message: "User role updated", requiresReauthentication: true, aclSaveStatus: "saved",
                            reauthenticationConnection: { host: "localhost", port: 6379, username: "default", tls: false } },
                        headers: { "Set-Cookie": `${REAUTHENTICATION_HANDOFF_COOKIE}=opaque; Path=/api/auth; HttpOnly; SameSite=Lax; Max-Age=300` },
                    });
                } else await route.continue();
            });
            let signOuts = 0;
            await page.route("**/api/auth/signout*", async route => {
                signOuts += 1;
                if (signOuts === 1) await route.fulfill({ json: { url: `${origin}/api/auth/error?error=Configuration` } });
                else await route.continue();
            });
            const header = new HeaderComponent(page);
            await header.clickOnSettingsBtn();
            const users = new SettingsUsersPage(page);
            await users.navigateToUserTab();
            await users.editUser(editedUser, { password: "ChangedPassword1!" });
            await expect(users.warningToastDescription.filter({ hasText: /automatic sign-out failed\. Sign out manually/ })).toBeVisible();
            await header.openLogoutDialog();
            await header.confirmLogout();
            await expect(page).toHaveURL(url => url.pathname === "/login");
            const loginPage = new LoginPage(page);
            await expect(loginPage.hostField).toHaveValue("localhost");
            await expect(loginPage.portField).toHaveValue("6379");
            await expect(loginPage.usernameField).toHaveValue("default");
            await loginPage.fillUsername(username);
            await loginPage.fillPassword(user.password);
            await loginPage.clickConnect();
            await expect(page).toHaveURL(url => url.pathname === "/graph");
            await expect(graph.select()).toContainText(graphName);
            await expect(graph.tableTab).toBeDisabled();
            await expect(graph.resultRow(marker)).toHaveCount(0);
        } finally {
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
});
