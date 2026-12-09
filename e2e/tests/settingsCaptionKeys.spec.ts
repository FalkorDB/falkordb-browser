import { expect, test } from "../infra/coverage";
import configuredUrls from "../config/urls.json";
import HeaderComponent from "../logic/POM/headerComponent";
import SettingsBrowserPage from "../logic/POM/settingsBrowserPage";

const baseUrl = process.env.E2E_BASE_URL ?? configuredUrls.localHost;

test("@admin caption key exact matching persists independently for each key", async ({ page }) => {
    await page.addInitScript(() => {
        if (sessionStorage.getItem("caption-test-initialized")) return;
        sessionStorage.setItem("caption-test-initialized", "true");
        localStorage.setItem("tutorial", "false");
        localStorage.setItem("whatsNewSeen", "v9999.0.0");
        localStorage.setItem("captionsKeys", "[]");
    });
    const header = new HeaderComponent(page);
    const settings = new SettingsBrowserPage(page);
    await page.goto(`${baseUrl}/graph`);
    await header.clickOnSettingsBtn();
    await settings.expandUserExperienceSection();
    await expect(settings.emptyCaptionKeysMessage).toBeVisible();

    await settings.addCaptionKey("displayName");
    await settings.addCaptionKey("title");
    await expect(settings.captionExactMatchSwitch("displayName")).not.toBeChecked();
    await settings.captionExactMatchSwitch("displayName").check();
    await expect(settings.captionExactMatchSwitch("displayName")).toBeChecked();
    await expect(settings.captionExactMatchSwitch("title")).not.toBeChecked();
    await settings.clickSaveSettingsButton();

    await page.reload();
    await settings.expandUserExperienceSection();
    await expect(settings.captionExactMatchSwitch("displayName")).toBeChecked();
    await expect(settings.captionExactMatchSwitch("title")).not.toBeChecked();

    await settings.captionExactMatchSwitch("displayName").uncheck();
    await settings.captionExactMatchSwitch("title").check();
    await settings.removeCaptionKey("displayName");
    await settings.clickSaveSettingsButton();
    await page.reload();
    await settings.expandUserExperienceSection();
    await expect(settings.captionExactMatchSwitch("displayName")).toHaveCount(0);
    await expect(settings.captionExactMatchSwitch("title")).toBeChecked();
    await settings.removeCaptionKey("title");
    await expect(settings.emptyCaptionKeysMessage).toBeVisible();
    await settings.clickSaveSettingsButton();
    await page.reload();
    await settings.expandUserExperienceSection();
    await expect(settings.emptyCaptionKeysMessage).toBeVisible();
});
