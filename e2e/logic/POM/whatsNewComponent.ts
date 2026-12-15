import { Locator } from "playwright";
import BasePage from "@/e2e/infra/ui/basePage";

export default class WhatsNewComponent extends BasePage {
    public get dialog(): Locator {
        return this.page.getByTestId("whatsNewContent");
    }

    public get gotIt(): Locator {
        return this.page.getByTestId("whatsNewGotIt");
    }

    public get releaseLink(): Locator {
        return this.dialog.getByRole("link", { name: "Full release notes" });
    }

    public async seenVersion(): Promise<string | null> {
        return this.page.evaluate(() => localStorage.getItem("whatsNewSeen"));
    }
}
