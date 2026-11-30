import { expect, test } from "../infra/coverage";
import configuredUrls from "../config/urls.json";
import HeaderComponent from "../logic/POM/headerComponent";
import SettingsBrowserPage from "../logic/POM/settingsBrowserPage";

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
