import { expect, test } from "../infra/coverage";
import GraphPage from "../logic/POM/graphPage";

test.describe("@admin canvas animation wait", () => {
    test("returns promptly when no canvas is present", async ({ page }) => {
        test.setTimeout(3000);
        await page.setContent("<main></main>");

        await new GraphPage(page).waitForCanvasAnimationToEnd();

        await expect(page.locator("falkordb-canvas")).toHaveCount(0);
    });

    test("returns promptly when the canvas has already stopped", async ({ page }) => {
        test.setTimeout(3000);
        await page.setContent('<falkordb-canvas><canvas data-engine-status="stopped"></canvas></falkordb-canvas>');

        await new GraphPage(page).waitForCanvasAnimationToEnd();

        await expect(page.locator("canvas")).toHaveAttribute("data-engine-status", "stopped");
    });

    test("fails if the canvas engine remains running", async ({ page }) => {
        test.setTimeout(3000);
        await page.setContent('<falkordb-canvas><canvas data-engine-status="running"></canvas></falkordb-canvas>');

        await expect(new GraphPage(page).waitForCanvasAnimationToEnd(200))
            .rejects.toThrow("Canvas animation did not stop within 200ms");
    });
});
