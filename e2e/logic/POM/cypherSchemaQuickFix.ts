import { Locator } from "@playwright/test";
import GraphPage from "./graphPage";

export default class CypherSchemaQuickFix extends GraphPage {
    public get warning(): Locator {
        return this.page.getByRole("dialog").locator(".squiggly-warning");
    }

    public get replacement(): Locator {
        return this.page.getByText("Replace with Person", { exact: true });
    }

    async openQuickFix(): Promise<void> {
        await this.page.getByRole("dialog").locator(".view-line").first().click();
        await this.page.keyboard.press("End");
        await this.page.keyboard.press("ArrowLeft");
        await this.page.keyboard.press("ArrowLeft");
        await this.page.getByRole("dialog").locator(".lightBulbWidget").click();
    }
}
