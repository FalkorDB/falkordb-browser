import { expect, test } from "../infra/coverage";
import configuredUrls from "../config/urls.json";
import HeaderComponent from "../logic/POM/headerComponent";
import SettingsBrowserPage from "../logic/POM/settingsBrowserPage";
import SettingsTabsPage from "../logic/POM/settingsTabsPage";

const baseUrl = process.env.E2E_BASE_URL ?? configuredUrls.localHost;

for (const save of [false, true]) {
    test(`@admin Escape prompts to ${save ? "save" : "discard"} browser settings`, async ({ page }) => {
        const header = new HeaderComponent(page);
        const settings = new SettingsBrowserPage(page);
        await page.addInitScript(() => {
            localStorage.setItem("tutorial", "false");
            localStorage.setItem("whatsNewSeen", "v9999.0.0");
        });
        await page.goto(`${baseUrl}/graph`);
        await header.clickOnSettingsBtn();
        await settings.expandUserExperienceSection();
        const original = await settings.getShowPropertyKeyPrefixState();
        await settings.clickShowPropertyKeyPrefixSwitch();
        await expect.poll(() => settings.getShowPropertyKeyPrefixState()).toBe(!original);

        await page.keyboard.press("Escape");
        await expect(settings.unsavedSettingsToast).toBeVisible();
        await expect(page).toHaveURL(/\/settings/);
        await settings.leaveUnsavedSettings(save);
        await expect(page).toHaveURL(/\/graph/);
        await header.clickOnSettingsBtn();
        await settings.expandUserExperienceSection();
        await expect.poll(() => settings.getShowPropertyKeyPrefixState()).toBe(save ? !original : original);
    });
}

test("@admin Escape pressed the moment a setting changes still prompts", async ({ page }) => {
    const settings = new SettingsBrowserPage(page);
    await page.addInitScript(() => {
        localStorage.setItem("tutorial", "false");
        localStorage.setItem("whatsNewSeen", "v9999.0.0");
    });
    await page.goto(`${baseUrl}/graph`);
    await new HeaderComponent(page).clickOnSettingsBtn();
    await settings.expandUserExperienceSection();
    await settings.pressEscapeWhenShowPropertyKeyPrefixChanges();
    await settings.clickShowPropertyKeyPrefixSwitch();

    await expect(settings.unsavedSettingsToast).toBeVisible();
    await expect(page).toHaveURL(/\/settings/);
});

test.describe("@admin Leave & Save with an invalid 'Store latest interactions' value", () => {
    test.beforeEach(async ({ page }) => {
        await page.addInitScript(() => {
            localStorage.setItem("tutorial", "false");
            localStorage.setItem("whatsNewSeen", "v9999.0.0");
        });
        await page.goto(`${baseUrl}/graph`);
        await new HeaderComponent(page).clickOnSettingsBtn();
    });

    test("Escape stays on settings and keeps the other unsaved changes", async ({ page }) => {
        const settings = new SettingsBrowserPage(page);
        await settings.expandUserExperienceSection();
        const original = await settings.getShowPropertyKeyPrefixState();
        await settings.clickShowPropertyKeyPrefixSwitch();
        await settings.expandChatSection();
        await settings.fillMaxSavedMessages(3);

        await page.keyboard.press("Escape");
        await settings.leaveUnsavedSettings(true);

        await expect(settings.invalidMaxSavedMessagesToast).toBeVisible();
        await expect(page).toHaveURL(/\/settings/);
        await expect.poll(() => settings.getShowPropertyKeyPrefixState()).toBe(!original);
        expect(await settings.getMaxSavedMessagesValue()).toBe("3");
        expect(await page.evaluate(() => localStorage.getItem("showPropertyKeyPrefix"))).not.toBe(String(!original));
    });

    test("switching tabs stays on Browser and does not store the invalid value", async ({ page }) => {
        const settings = new SettingsBrowserPage(page);
        const tabs = new SettingsTabsPage(page);
        await settings.expandChatSection();
        await settings.fillMaxSavedMessages(3);

        await tabs.clickConfigurationsTab();
        await settings.leaveUnsavedSettings(true);

        await expect(settings.invalidMaxSavedMessagesToast).toBeVisible();
        await expect.poll(() => tabs.getCurrentTabText()).toBe("> Browser");
        expect(await settings.getMaxSavedMessagesValue()).toBe("3");
        expect(await page.evaluate(() => localStorage.getItem("maxSavedMessages"))).not.toBe("3");
    });
});
