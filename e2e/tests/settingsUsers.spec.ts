import type { Page } from "@playwright/test";
import { expect, test } from "../infra/coverage";
import urls from '../config/urls.json';
import BrowserWrapper from "../infra/ui/browserWrapper";
import LoginPage from "../logic/POM/loginPage";
import SettingsUsersPage from "../logic/POM/settingsUsersPage";
import HeaderComponent from "../logic/POM/headerComponent";
import { user } from '../config/user.json';
import ApiCalls from "../logic/api/apiCalls";
import { getRandomString } from "../infra/utils";
import { REAUTHENTICATION_HANDOFF_COOKIE } from "../../lib/reauthentication-handoff.ts";
import { PASSWORD_CHANGE_LOGOUT_TARGET_KEY, PASSWORD_CHANGE_NOTICE_KEY } from "../../lib/password-change-notice.ts";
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

    test("@admin Edit user -> same password rejected -> show error and keep the form open", async () => {
        const settingsUsersPage = await browser.createNewPage(SettingsUsersPage);
        const username = getRandomString("user");
        const message = "New password must be different from the current password";
        const mock = await mockUserRequests(await browser.getPage(), [{ username, role: user.ReadWrite, keys: ["*"] }], { status: 400, message });
        await browser.navigateTo(urls.settingsUrl);
        await settingsUsersPage.navigateToUserTab();
        await settingsUsersPage.editUser(username, { password: user.password, confirmPassword: user.password });

        expect(await settingsUsersPage.getErrorToastText()).toBe(message);
        expect(await settingsUsersPage.isUserFormVisible()).toBe(true);
        expect(await settingsUsersPage.getEditPasswordFieldValue()).toBe(user.password);
        expect(mock.saves()).toBe(0);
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

    test("@admin Manual sign out falls back when session storage is blocked", async () => {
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
        expect(consoleErrors.some(message => message.includes("Failed to read the password reauthentication redirect"))).toBe(true);
        expect(consoleErrors.some(message => message.includes("Failed to clear the password reauthentication redirect"))).toBe(true);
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
                            expect(await page.evaluate(key => window.sessionStorage.getItem(key), PASSWORD_CHANGE_LOGOUT_TARGET_KEY))
                                .toBe(`/login?host=${connection.host}&port=${connection.port}&username=${username}&tls=true&signedOut=true`);
                        }
                        await header.confirmLogout();
                    }
                    await expect(page).toHaveURL(url => url.pathname === "/login"
                        && url.searchParams.get("host") === connection.host
                        && url.searchParams.get("port") === String(connection.port)
                        && url.searchParams.get("username") === username
                        && url.searchParams.get("tls") === "true"
                        && url.searchParams.get("signedOut") === "true");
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
                    await page.reload();
                    await expect(login.passwordChangedMessage).toBeHidden();
                    await expect(login.aclSaveWarning).toBeHidden();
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

    for (const scenario of ["untouched", "interacted", "explicit target", "transient authenticated session", "auto-connect pending", "auto-connect failed"] as const) {
        test(`@admin Self-password change after shared sign-out: ${scenario}`, async ({ browser: playwrightBrowser }) => {
            const username = getRandomString("passwordRace");
            const oldPassword = `Old1!${crypto.randomUUID()}`;
            const newPassword = `New1!${crypto.randomUUID()}`;
            const origin = new URL(urls.loginUrl).origin;
            const context = await playwrightBrowser.newContext({
                storageState: { cookies: [], origins: [] },
                extraHTTPHeaders: { Origin: origin },
            });
            let releasePatch: (() => void) | undefined;
            let releaseAutoConnect: (() => void) | undefined;
            let releaseDiscovery: (() => void) | undefined;
            let created = false;
            try {
                const createdUser = await apiCall.createUserWithStatus({ username, role: "Admin", password: oldPassword }, "admin");
                expect(createdUser.status).toBe(201);
                created = true;
                const csrf = await context.request.get(`${origin}/api/auth/csrf`);
                expect(csrf.ok()).toBe(true);
                const signIn = await context.request.post(`${origin}/api/auth/callback/credentials`, {
                    headers: { "X-Auth-Return-Redirect": "1" },
                    form: {
                        host: "localhost", port: 6379, username, password: oldPassword, tls: "false",
                        csrfToken: (await csrf.json()).csrfToken, callbackUrl: origin,
                    },
                });
                expect(signIn.ok()).toBe(true);
                const initialSession = await (await context.request.get(`${origin}/api/auth/session`)).json();
                expect(initialSession.user.username).toBe(username);

                const page = await context.newPage();
                const sibling = await context.newPage();
                if (scenario.startsWith("auto-connect")) {
                    await page.route("**/api/connections/preconfigured", route => route.fulfill({
                        json: { configured: true, autoConnect: true, host: "localhost", port: 6379, tls: false },
                    }));
                    if (scenario === "auto-connect pending") {
                        const held = new Promise<void>(resolve => { releaseAutoConnect = resolve; });
                        await page.route("**/api/auth/callback/credentials*", async route => {
                            await held;
                            await route.continue();
                        });
                    }
                }
                await sibling.goto(urls.settingsUrl);
                await new SettingsUsersPage(sibling).navigateToUserTab();
                await page.goto(urls.settingsUrl);
                const usersPage = new SettingsUsersPage(page);
                await usersPage.navigateToUserTab();
                await usersPage.searchForElement(username);
                await usersPage.clickUserCheckboxBtn(username);
                await usersPage.clickOnEditUserBtn();
                await usersPage.fillEditUserForm({ password: newPassword });

                let reportPatch!: (status: number) => void;
                let reportPatchError!: (error: unknown) => void;
                const patchCompleted = new Promise<number>((resolve, reject) => {
                    reportPatch = resolve;
                    reportPatchError = reject;
                });
                const held = new Promise<void>(resolve => { releasePatch = resolve; });
                await page.route(`**/api/user/${username}`, async route => {
                    if (route.request().method() !== "PATCH") return route.fallback();
                    try {
                        const response = await route.fetch();
                        reportPatch(response.status());
                        await held;
                        await route.fulfill({ response, json: { ...await response.json(), aclSaveStatus: "failed" } });
                    } catch (error) {
                        reportPatchError(error);
                        throw error;
                    }
                });
                await usersPage.clickOnSubmitEditUser();
                expect(await patchCompleted).toBe(200);
                const autoConnectStarted = scenario === "auto-connect pending"
                    ? page.waitForRequest(request => request.url().includes("/api/auth/callback/credentials") && request.method() === "POST")
                    : undefined;
                if (scenario === "transient authenticated session") {
                    const csrf = await context.request.get(`${origin}/api/auth/csrf`);
                    expect(csrf.ok()).toBe(true);
                    const signOut = await context.request.post(`${origin}/api/auth/signout`, {
                        headers: { "X-Auth-Return-Redirect": "1" },
                        form: { csrfToken: (await csrf.json()).csrfToken, callbackUrl: origin },
                    });
                    expect(signOut.ok()).toBe(true);
                    expect((await (await context.request.get(`${origin}/api/auth/session`)).json())?.user).toBeUndefined();
                    await sibling.evaluate(() => {
                        const channel = new BroadcastChannel("next-auth");
                        channel.postMessage({ event: "session", data: { trigger: "signout" } });
                        channel.close();
                    });
                } else {
                    const invalidation = sibling.waitForResponse(response =>
                        response.status() === 401 && response.headers()["x-session-invalid"] === "1");
                    await sibling.reload();
                    await invalidation;
                    await expect(sibling).toHaveURL(url => url.pathname === "/login");
                }
                await expect(page).toHaveURL(url => url.pathname === "/login");
                const login = new LoginPage(page);
                if (scenario === "interacted") {
                    await login.hostField.fill("draft.example");
                } else if (scenario === "explicit target" || scenario === "transient authenticated session") {
                    await page.evaluate(() => {
                        window.history.replaceState(null, "", "/login?host=explicit.example");
                    });
                    await expect(login.hostField).toHaveValue("explicit.example");
                    if (scenario === "transient authenticated session") {
                        let returnStaleSession = true;
                        await page.route("**/api/**", route => route.abort());
                        await page.route("**/api/auth/session", route => returnStaleSession
                            ? route.fulfill({ json: initialSession })
                            : route.continue());
                        const discoveryHeld = new Promise<void>(resolve => { releaseDiscovery = resolve; });
                        const discoveryStarted = page.waitForRequest(request =>
                            new URL(request.url()).pathname === "/api/connections");
                        await page.route("**/api/connections", async route => {
                            await discoveryHeld;
                            await route.abort();
                        });
                        await page.evaluate(() => {
                            const channel = new BroadcastChannel("next-auth");
                            channel.postMessage({ event: "session", data: { trigger: "getSession" } });
                            channel.close();
                        });
                        await discoveryStarted;
                        if (!releasePatch) throw new Error("PATCH response barrier was not initialized");
                        releasePatch();
                        releasePatch = undefined;
                        await expect(usersPage.warningToastDescription).toContainText(`Your password for ${username}@localhost:6379 was changed.`);
                        returnStaleSession = false;
                        await page.evaluate(() => {
                            const channel = new BroadcastChannel("next-auth");
                            channel.postMessage({ event: "session", data: { trigger: "getSession" } });
                            channel.close();
                        });
                    }
                } else if (scenario === "auto-connect pending") {
                    await autoConnectStarted;
                    await expect(login.autoConnecting).toBeVisible();
                } else if (scenario === "auto-connect failed") {
                    await expect(login.autoConnectError).toBeVisible();
                }
                if (scenario !== "transient authenticated session") {
                    if (!releasePatch) throw new Error("PATCH response barrier was not initialized");
                    releasePatch();
                    releasePatch = undefined;
                }

                if (scenario === "interacted") {
                    await expect(usersPage.warningToastDescription).toContainText(`Your password for ${username}@localhost:6379 was changed.`);
                    await expect(usersPage.warningToastDescription).toContainText("ACL SAVE failed");
                }
                if (scenario === "auto-connect pending") {
                    await expect(login.passwordChangedMessage).toBeVisible();
                    await expect(login.aclSaveWarning).toContainText("ACL SAVE failed");
                    if (!releaseAutoConnect) throw new Error("Auto-connect barrier was not initialized");
                    releaseAutoConnect();
                    releaseAutoConnect = undefined;
                    await expect(login.autoConnectError).toBeVisible();
                }
                await expect(login.passwordChangedMessage).toBeVisible();
                await expect(login.aclSaveWarning).toContainText("ACL SAVE failed");
                if (scenario === "untouched" || scenario === "auto-connect failed") {
                    await expect(login.usernameField).toHaveValue(username);
                    expect(await login.getHost()).toBe("localhost");
                    expect(await login.getPort()).toBe("6379");
                    await expect(login.tlsToggle).not.toBeChecked();
                } else if (scenario === "interacted") {
                    await expect(login.hostField).toHaveValue("draft.example");
                } else if (scenario === "explicit target" || scenario === "transient authenticated session") {
                    await expect(login.hostField).toHaveValue("explicit.example");
                }
                if (scenario === "untouched") {
                    await page.evaluate(() => {
                        window.history.replaceState(null, "", "/login?host=explicit.example");
                    });
                    await expect(login.hostField).toHaveValue("explicit.example");
                    await expect(login.usernameField).toHaveValue("");
                }
                if (scenario === "auto-connect failed") {
                    const retryHeld = new Promise<void>(resolve => { releaseAutoConnect = resolve; });
                    await page.route("**/api/auth/callback/credentials*", async route => {
                        await retryHeld;
                        await route.continue();
                    });
                    const retry = page.waitForRequest(request =>
                        request.url().includes("/api/auth/callback/credentials") && request.method() === "POST", { timeout: 5000 });
                    await login.autoConnectRetry.click();
                    await retry;
                    // The form would allow a second sign-in to compete with this one.
                    await expect(login.autoConnecting).toBeVisible();
                    await expect(login.logInButton).toBeHidden();
                    await expect(login.passwordChangedMessage).toBeVisible();
                    if (!releaseAutoConnect) throw new Error("Auto-connect barrier was not initialized");
                    releaseAutoConnect();
                    releaseAutoConnect = undefined;
                    await expect(login.autoConnectError).toBeVisible();
                    await expect(login.usernameField).toHaveValue(username);
                }
            } finally {
                releasePatch?.();
                releaseAutoConnect?.();
                releaseDiscovery?.();
                await context.close();
                if (created) await removeUsers(apiCall, username);
            }
        });
    }

    test("@admin API Test: an unverifiable self-password change returns 502 without changing the user", async ({ playwright }) => {
        const username = getRandomString("passwordVerify");
        const oldPassword = `Old1!${crypto.randomUUID()}`;
        const newPassword = `New1!${crypto.randomUUID()}`;
        const origin = new URL(urls.loginUrl).origin;
        const request = await playwright.request.newContext({
            baseURL: origin,
            storageState: { cookies: [], origins: [] },
            extraHTTPHeaders: { Origin: origin },
        });
        const admin = createClient({ socket: { host: "localhost", port: 6379 } });
        let created = false;
        try {
            expect((await apiCall.createUserWithStatus({ username, role: "Admin", password: oldPassword }, "admin")).status).toBe(201);
            created = true;
            const csrf = await request.get("/api/auth/csrf");
            const signIn = await request.post("/api/auth/callback/credentials", {
                headers: { "X-Auth-Return-Redirect": "1" },
                form: {
                    host: "localhost", port: 6379, username, password: oldPassword, tls: "false",
                    csrfToken: (await csrf.json()).csrfToken, callbackUrl: origin,
                },
            });
            expect(signIn.ok()).toBe(true);
            expect((await (await request.get("/api/auth/session")).json()).user.username).toBe(username);

            await admin.connect();
            await admin.sendCommand(["ACL", "SETUSER", username, "-acl|getuser"]);
            const before = await admin.sendCommand(["ACL", "GETUSER", username]);
            const response = await request.patch(`/api/user/${encodeURIComponent(username)}`, {
                data: { role: user.ReadOnly, keys: ["restricted:*"], password: newPassword },
            });
            expect(response.status()).toBe(502);
            expect(await response.json()).toEqual({ message: "Unable to verify the current password. The user was not changed." });
            expect(await admin.sendCommand(["ACL", "GETUSER", username])).toEqual(before);
            expect((await (await request.get("/api/auth/session")).json()).user.username).toBe(username);
            expect((await request.storageState()).cookies.find(cookie => cookie.name === REAUTHENTICATION_HANDOFF_COOKIE)).toBeUndefined();
        } finally {
            if (admin.isOpen) await admin.quit();
            await request.dispose();
            if (created) await removeUsers(apiCall, username);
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

            const samePasswordEdit = await request.patch(`/api/user/${encodeURIComponent(username)}`, {
                data: { role: user.ReadOnly, keys: ["restricted:*"], password: oldPassword },
            });
            expect(samePasswordEdit.status()).toBe(400);
            expect(await samePasswordEdit.json()).toEqual({ message: "New password must be different from the current password" });
            expect(await getHandoffCookie()).toBeUndefined();
            expect((await (await request.get("/api/auth/session")).json()).user.username).toBe(username);
            const usersAfterRejectedEdit = await request.get("/api/user");
            expect((await usersAfterRejectedEdit.json()).result).toContainEqual(
                expect.objectContaining({ username, role: "Admin", keys: ["*"] }),
            );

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
