import { expect, test } from "../infra/coverage";
import configuredUrls from "../config/urls.json";
import NavbarTheme from "../logic/POM/navbarTheme";

const baseUrl = process.env.E2E_BASE_URL ?? configuredUrls.localHost;

for (const layout of ["desktop", "mobile"] as const) {
    test.describe(`@admin ${layout} navigation theme`, () => {
        test.use({ viewport: layout === "mobile" ? { width: 390, height: 844 } : { width: 1280, height: 900 } });

        test("cycles theme and follows the system preference", async ({ page }) => {
            await page.emulateMedia({ colorScheme: "light" });
            await page.addInitScript(() => {
                localStorage.setItem("theme", "dark");
                localStorage.setItem("tutorial", "false");
                localStorage.setItem("whatsNewSeen", "v9999.0.0");
            });
            await page.goto(`${baseUrl}/graph`);
            const navbar = new NavbarTheme(page);
            if (layout === "mobile") await navbar.openMobileMenu();
            await expect(navbar.root).toHaveClass(/dark/);
            await expect.poll(() => navbar.storedTheme()).toBe("dark");

            await navbar.toggle.click();
            await expect(navbar.root).toHaveClass(/light/);
            await expect.poll(() => navbar.storedTheme()).toBe("light");

            await navbar.toggle.click();
            await expect.poll(() => navbar.storedTheme()).toBe("system");
            await expect(navbar.root).toHaveClass(/light/);
            await page.emulateMedia({ colorScheme: "dark" });
            await expect(navbar.root).toHaveClass(/dark/);

            await navbar.toggle.click();
            await expect.poll(() => navbar.storedTheme()).toBe("dark");
            await page.emulateMedia({ colorScheme: "light" });
            await expect(navbar.root).toHaveClass(/dark/);

            const reopenedPage = await page.context().newPage();
            await reopenedPage.goto(`${baseUrl}/graph`);
            const reopened = new NavbarTheme(reopenedPage);
            await expect(reopened.root).toHaveClass(/dark/);
            await expect.poll(() => reopened.storedTheme()).toBe("dark");
        });
    });
}
