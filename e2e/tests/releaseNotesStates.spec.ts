import { expect, test } from "../infra/coverage";
import configuredUrls from "../config/urls.json";
import ReleaseNotesStates from "../logic/POM/releaseNotesStates";

const baseUrl = process.env.E2E_BASE_URL ?? configuredUrls.localHost;
const releasesUrl = "https://github.com/FalkorDB/falkordb-browser/releases";

test.describe("@admin release notes", () => {
    test.use({ viewport: { width: 1280, height: 900 } });

    test("shows a failure and retries when the drawer is reopened", async ({ page }) => {
        await page.addInitScript(() => {
            localStorage.setItem("tutorial", "false");
            localStorage.setItem("whatsNewSeen", "v9999.0.0");
        });

        let releaseFirst!: () => void;
        const firstResponse = new Promise<void>((resolve) => { releaseFirst = resolve; });
        let requests = 0;
        await page.route("**/api/releases", async (route) => {
            requests += 1;
            if (requests === 1) {
                await firstResponse;
                await route.fulfill({ status: 503, json: { error: "Unavailable" } });
            } else {
                await route.fulfill({ json: { releases: [] } });
            }
        });

        const releases = new ReleaseNotesStates(page);
        try {
            await page.goto(`${baseUrl}/graph`);
            await releases.open();
            await expect(releases.loading).toBeVisible();
            releaseFirst();
            await expect(releases.error).toBeVisible();
            await expect(releases.errorLink).toHaveAttribute("href", releasesUrl);

            await releases.errorLink.focus();
            await expect(releases.errorLink).toBeFocused();
            await releases.close();
            await expect(releases.panel).toHaveCount(0);
            await releases.open();
            await expect(releases.empty).toBeVisible();
            await expect(releases.error).toHaveCount(0);
            expect(requests).toBe(2);
        } finally {
            releaseFirst();
        }
    });
});
