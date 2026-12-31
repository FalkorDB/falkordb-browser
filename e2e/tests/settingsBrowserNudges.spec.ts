import { expect, test } from "../infra/coverage";
import configuredUrls from "../config/urls.json";
import SettingsBrowserPage from "../logic/POM/settingsBrowserPage";

const baseUrl = process.env.E2E_BASE_URL ?? configuredUrls.localHost;

test("@admin search limit buttons step within bounds and preserve settings", async ({ page }) => {
    await page.addInitScript(() => {
        localStorage.setItem("tutorial", "false");
        localStorage.setItem("whatsNewSeen", "v9999.0.0");
        if (!sessionStorage.getItem("search-limit-initialized")) {
            sessionStorage.setItem("search-limit-initialized", "true");
            localStorage.setItem("maxItemsForSearch", "20");
        }
    });

    await page.goto(`${baseUrl}/settings`);
    const settings = new SettingsBrowserPage(page);
    await settings.expandGraphInfoSection();
    await expect.poll(() => settings.getMaxItemsForSearchValue()).toBe(20);

    await settings.setMaxItemsForSearchBoundary("min");
    await expect.poll(() => settings.getMaxItemsForSearchValue()).toBe(10);
    await settings.nudgeMaxItemsForSearch("decrease");
    await expect.poll(() => settings.getMaxItemsForSearchValue()).toBe(10);
    await settings.nudgeMaxItemsForSearch("increase");
    await expect.poll(() => settings.getMaxItemsForSearchValue()).toBe(11);

    await settings.setMaxItemsForSearchBoundary("max");
    await expect.poll(() => settings.getMaxItemsForSearchValue()).toBe(50);
    await settings.nudgeMaxItemsForSearch("increase");
    await expect.poll(() => settings.getMaxItemsForSearchValue()).toBe(50);
    await settings.nudgeMaxItemsForSearch("decrease");
    await expect.poll(() => settings.getMaxItemsForSearchValue()).toBe(49);

    await settings.clickCancelSettingsButton();
    await expect.poll(() => settings.getMaxItemsForSearchValue()).toBe(20);
    await settings.nudgeMaxItemsForSearch("decrease");
    await expect.poll(() => settings.getMaxItemsForSearchValue()).toBe(19);
    await settings.clickSaveSettingsButton();
    const reopenedPage = await page.context().newPage();
    await reopenedPage.goto(`${baseUrl}/settings`);
    const reopenedSettings = new SettingsBrowserPage(reopenedPage);
    await reopenedSettings.expandGraphInfoSection();
    await expect.poll(() => reopenedSettings.getMaxItemsForSearchValue()).toBe(19);
});
