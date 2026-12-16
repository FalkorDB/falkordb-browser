import { Locator } from "@playwright/test";
import BasePage from "@/e2e/infra/ui/basePage";

export default class NavbarTheme extends BasePage {
    public get toggle(): Locator {
        return this.page.getByTestId("themeToggle");
    }

    public get root(): Locator {
        return this.page.locator("html");
    }

    async openMobileMenu(): Promise<void> {
        await this.page.getByTestId("mobileNavToggle").click();
    }

    async storedTheme(): Promise<string | null> {
        return this.page.evaluate(() => localStorage.getItem("theme"));
    }
}
