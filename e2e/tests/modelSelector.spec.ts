import { expect, test } from "../infra/coverage";
import configuredUrls from "../config/urls.json";
import SettingsBrowserPage from "../logic/POM/settingsBrowserPage";

const baseUrl = process.env.E2E_BASE_URL ?? configuredUrls.localHost;

test("@admin selecting a local model and collapsing its category", async ({ page }) => {
    const settings = new SettingsBrowserPage(page);
    await page.addInitScript(() => {
        if (!localStorage.getItem("modelSelectorTestInitialized")) {
            localStorage.setItem("modelSelectorTestInitialized", "true");
            localStorage.setItem("chatModelSource", "local");
            localStorage.setItem("localLlmProvider", "ollama");
            localStorage.setItem("localLlmEndpoint", "http://localhost:11434");
            localStorage.removeItem("model");
            localStorage.removeItem("perSourceModels");
        }
    });
    await page.route("**/api/chat/models", route => route.fulfill({
        json: { models: ["llama3.2", "qwen2.5"] },
    }));
    await page.goto(`${baseUrl}/settings`);
    await settings.expandChatSection();
    await expect(settings.modelsStatusMessage).toHaveText("2 local Ollama models loaded.");
    const category = settings.modelCategory("Ollama");
    const first = settings.getModelButton("llama3.2");
    const second = settings.getModelButton("qwen2.5");
    await expect(category).toHaveAttribute("aria-expanded", "true");
    await expect(first).toHaveAttribute("data-selected", "true");
    await expect(second).toHaveAttribute("data-selected", "false");

    await category.click();
    await expect(category).toHaveAttribute("aria-expanded", "false");
    await expect(first).toHaveCount(0);
    await category.click();
    await expect(category).toHaveAttribute("aria-expanded", "true");
    await second.click();
    await expect(second).toHaveAttribute("data-selected", "true");
    await expect(first).toHaveAttribute("data-selected", "false");
    await settings.clickSaveSettingsButton();

    await settings.reloadPage();
    await settings.expandChatSection();
    await expect(settings.modelsStatusMessage).toHaveText("2 local Ollama models loaded.");
    await expect(second).toHaveAttribute("data-selected", "true");
    await category.click();
    await expect(category).toHaveAttribute("aria-expanded", "false");
    await expect(category).toContainText("qwen2.5");
});
