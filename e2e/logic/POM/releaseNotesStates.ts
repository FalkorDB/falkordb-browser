import { Locator } from "@playwright/test";
import BasePage from "@/e2e/infra/ui/basePage";
import HeaderComponent from "./headerComponent";

export default class ReleaseNotesStates extends BasePage {
    public get panel(): Locator {
        return this.page.getByTestId("releasesPanel");
    }

    public get loading(): Locator {
        return this.panel.getByText("Loading release notes…");
    }

    public get error(): Locator {
        return this.panel.getByText("Release notes couldn't be loaded.", { exact: false });
    }

    public get errorLink(): Locator {
        return this.error.getByRole("link", { name: "GitHub" });
    }

    public get empty(): Locator {
        return this.panel.getByText("No releases yet.");
    }

    async open(): Promise<void> {
        const header = new HeaderComponent(this.page);
        await header.clickOnHelpBtn();
        await header.releasesButton.click();
    }

    async close(): Promise<void> {
        await this.page.keyboard.press("Escape");
    }
}
