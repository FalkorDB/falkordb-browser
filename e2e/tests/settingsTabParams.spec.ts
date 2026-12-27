import { expect, test } from "@playwright/test";
import urls from "../config/urls.json";
import BrowserWrapper from "../infra/ui/browserWrapper";
import SettingsTabsPage from "../logic/POM/settingsTabsPage";

test.describe("@admin Settings tab URL params", () => {
    let browser: BrowserWrapper;

    test.beforeEach(async () => {
        browser = new BrowserWrapper();
    });

    test.afterEach(async () => {
        await browser.closeBrowser();
    });

    test("Clicking a tab updates the URL with ?tab= param", async () => {
        const settingsTabs = await browser.createNewPage(SettingsTabsPage, urls.settingsUrl);

        // Default tab is Browser — URL should have no tab param
        await expect.poll(() => settingsTabs.getCurrentURL()).not.toContain("tab=");
        await expect.poll(() => settingsTabs.getCurrentTabText()).toBe("> Browser");

        // Click Tokens tab
        await settingsTabs.clickTokensTab();
        await expect.poll(() => settingsTabs.getCurrentURL()).toContain("tab=Tokens");
        await expect.poll(() => settingsTabs.getCurrentTabText()).toBe("> Tokens");

        // Click Configurations tab (admin only)
        await settingsTabs.clickConfigurationsTab();
        await expect.poll(() => settingsTabs.getCurrentURL()).toContain("tab=Configurations");
        await expect.poll(() => settingsTabs.getCurrentTabText()).toBe("> Configurations");

        // Click Users tab (admin only)
        await settingsTabs.clickUsersTab();
        await expect.poll(() => settingsTabs.getCurrentURL()).toContain("tab=Users");
        await expect.poll(() => settingsTabs.getCurrentTabText()).toBe("> Users");

        // Click back to Browser — tab param should be removed
        await settingsTabs.clickBrowserTab();
        await expect.poll(() => settingsTabs.getCurrentURL()).not.toContain("tab=");
        await expect.poll(() => settingsTabs.getCurrentTabText()).toBe("> Browser");
    });

    test("Navigating directly to ?tab=Tokens opens the Tokens tab", async () => {
        const settingsTabs = await browser.createNewPage(SettingsTabsPage, `${urls.settingsUrl}?tab=Tokens`);

        await expect.poll(() => settingsTabs.getCurrentTabText()).toBe("> Tokens");
        await expect.poll(() => settingsTabs.getCurrentURL()).toContain("tab=Tokens");
    });

    test("Navigating directly to ?tab=Configurations opens the Configurations tab", async () => {
        const settingsTabs = await browser.createNewPage(SettingsTabsPage, `${urls.settingsUrl}?tab=Configurations`);

        await expect.poll(() => settingsTabs.getCurrentTabText()).toBe("> Configurations");
        await expect.poll(() => settingsTabs.getCurrentURL()).toContain("tab=Configurations");
    });

    test("Navigating directly to ?tab=Users opens the Users tab", async () => {
        const settingsTabs = await browser.createNewPage(SettingsTabsPage, `${urls.settingsUrl}?tab=Users`);

        await expect.poll(() => settingsTabs.getCurrentTabText()).toBe("> Users");
        await expect.poll(() => settingsTabs.getCurrentURL()).toContain("tab=Users");
    });

    test("Navigating with an invalid tab param defaults to Browser", async () => {
        const settingsTabs = await browser.createNewPage(SettingsTabsPage, `${urls.settingsUrl}?tab=InvalidTab`);

        await expect.poll(() => settingsTabs.getCurrentTabText()).toBe("> Browser");
    });

    test("Deep-link ?tab=Browser&focus=timeout opens Query Execution and focuses the timeout field", async () => {
        const settingsTabs = await browser.createNewPage(SettingsTabsPage, `${urls.settingsUrl}?tab=Browser&focus=timeout`);

        await expect.poll(() => settingsTabs.getCurrentTabText()).toBe("> Browser");
        // The (collapsed-by-default) section is expanded and the timeout input receives focus.
        await expect(settingsTabs.timeoutInput).toBeFocused();
    });

    test("Tab persists after page refresh", async () => {
        const settingsTabs = await browser.createNewPage(SettingsTabsPage, urls.settingsUrl);

        // Switch to Tokens tab
        await settingsTabs.clickTokensTab();
        await expect.poll(() => settingsTabs.getCurrentURL()).toContain("tab=Tokens");

        // Refresh page
        await settingsTabs.reload();
        await expect.poll(() => settingsTabs.getCurrentTabText()).toBe("> Tokens");
        await expect.poll(() => settingsTabs.getCurrentURL()).toContain("tab=Tokens");
    });

    test("Tab is restored after navigating away and back", async () => {
        const settingsTabs = await browser.createNewPage(SettingsTabsPage, `${urls.settingsUrl}?tab=Tokens`);

        await expect.poll(() => settingsTabs.getCurrentTabText()).toBe("> Tokens");

        // Navigate away to graph page then back with tab param
        await settingsTabs.navigateTo(urls.graphUrl);
        await settingsTabs.navigateTo(`${urls.settingsUrl}?tab=Tokens`);
        await expect.poll(() => settingsTabs.getCurrentTabText()).toBe("> Tokens");
    });
});
