import { Page } from "playwright";

export default class BasePage {
  protected page: Page;

  constructor(page: Page) {
    this.page = page;
  }

  async initPage() {
    await this.page.waitForLoadState();
  }

  getCurrentURL(): string {
    return this.page.url();
  }

  async simulateSupportWidgetOverlay(): Promise<void> {
    await this.page.evaluate(() => {
      const widget = document.createElement("div");
      Object.assign(widget.style, {
        position: "fixed", right: "24px", bottom: "24px",
        width: "68px", height: "68px", zIndex: "9999",
      });
      document.body.appendChild(widget);
    });
  }

  async refreshPage() {
    await this.page.reload({ waitUntil: "networkidle" });
  }

  async waitForPageIdle() {
    await this.page.waitForLoadState("networkidle");
  }

  async waitForResponse(url: string) {
    const response = await this.page.waitForResponse(url);
    return response;
  }

  async waitForUrl(url: string) {
    return this.page.waitForURL(url);
  }

  async evaluate(expression: () => unknown) {
    return this.page.evaluate(expression);
  }

  async waitForTimeout(timeout: number) {
    await this.page.waitForTimeout(timeout);
  }
}
