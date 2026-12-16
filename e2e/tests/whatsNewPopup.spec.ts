import { expect, test } from "../infra/coverage";
import type { Page } from "playwright";
import pkg from "../../package.json";
import urls from "../config/urls.json";
import WhatsNewComponent from "../logic/POM/whatsNewComponent";

const tag = `v${pkg.version}`;
const releaseUrl = `https://github.com/FalkorDB/falkordb-browser/releases/tag/${tag}`;
const release = {
    tag,
    name: tag,
    publishedAt: "2026-01-01T00:00:00Z",
    body: "## What's New\n\n- Explore the graph faster.\n\n## Fixes\n\n- Unrelated fix.",
    url: releaseUrl,
};

async function prepare(page: Page): Promise<void> {
    await page.addInitScript(() => {
        if (sessionStorage.getItem("whats-new-test-seeded")) return;
        sessionStorage.setItem("whats-new-test-seeded", "true");
        localStorage.setItem("tutorial", "false");
        localStorage.setItem("whatsNewSeen", "v0.0.0");
    });
    await page.route("**/api/releases", route => route.fulfill({ json: { releases: [release] } }));
}

test("@admin What's New shows this release once after dismissal", async ({ page }) => {
    await page.clock.install();
    await prepare(page);
    const whatsNew = new WhatsNewComponent(page);
    await page.goto(urls.graphUrl);
    await expect(whatsNew.dialog).toBeVisible();
    await expect(whatsNew.dialog).toContainText(`What's new in ${tag}`);
    await expect(whatsNew.dialog).toContainText("Explore the graph faster.");
    await expect(whatsNew.dialog).not.toContainText("Unrelated fix.");
    await expect(whatsNew.releaseLink).toHaveAttribute("href", releaseUrl);
    await whatsNew.gotIt.click();
    await expect(whatsNew.dialog).not.toBeVisible();
    await expect.poll(() => whatsNew.seenVersion()).toBe(tag);

    const releases = page.waitForResponse(response => new URL(response.url()).pathname === "/api/releases" && response.ok());
    await page.reload();
    await releases;
    await page.waitForLoadState("networkidle");
    await page.clock.runFor(2000);
    await expect(whatsNew.dialog).not.toBeVisible();
    await expect.poll(() => whatsNew.seenVersion()).toBe(tag);
});

test("@admin dismissing What's New does not overwrite a newer release seen in another tab", async ({ page, context }) => {
    await prepare(page);
    const whatsNew = new WhatsNewComponent(page);
    await page.goto(urls.graphUrl);
    await expect(whatsNew.dialog).toBeVisible();

    const otherTab = await context.newPage();
    await otherTab.goto(`${urls.localHost}/api/status`);
    await otherTab.evaluate(() => localStorage.setItem("whatsNewSeen", "v9999.0.0"));
    await otherTab.close();
    await whatsNew.gotIt.click();
    await expect(whatsNew.dialog).not.toBeVisible();
    await expect.poll(() => whatsNew.seenVersion()).toBe("v9999.0.0");
});
