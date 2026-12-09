import { Locator, expect } from "@playwright/test";
import {
  interactWhenVisible,
  waitForElementToBeVisible,
  waitForElementToNotBeVisible,
} from "@/e2e/infra/utils";
import GraphPage from "./graphPage";

export default class ChatComponent extends GraphPage {
  // Chat Toggle Button in Header
  public get chatToggleButton(): Locator {
    return this.page.getByTestId("chatToggleButton");
  }

  // Chat Panel
  private get chatPanel(): Locator {
    return this.page.getByTestId("chatPanel");
  }

  public get chatCloseButton(): Locator {
    return this.page.getByTestId("chatCloseButton");
  }

  // Messages
  public get chatMessagesList(): Locator {
    return this.page.getByTestId("chatMessagesList");
  }

  get restoredStatusGroup(): Locator {
    return this.chatMessagesList.locator(".status-group");
  }

  get restoredStatusToggle(): Locator {
    return this.restoredStatusGroup.getByRole("button");
  }

  private get chatUserMessages(): Locator {
    return this.page.getByTestId("chatUserMessage");
  }

  private chatAssistantMessage(type: string): Locator {
    return this.page.getByTestId(`chatAssistantMessage-${type}`);
  }

  private get chatErrorSettingsLink(): Locator {
    return this.chatAssistantMessage("Error").getByRole("link", { name: "Go to Settings", exact: true });
  }

  private get chatConfidenceBadge(): Locator {
    return this.page.getByTestId("chatConfidenceBadge");
  }

  // Input and Send
  private get chatForm(): Locator {
    return this.page.getByTestId("chatForm");
  }

  public get chatInput(): Locator {
    return this.page.getByTestId("chatInput");
  }

  public get chatSendButton(): Locator {
    return this.page.getByTestId("chatSendButton");
  }

  // Query Actions
  private get chatInsertQueryButton(): Locator {
    return this.page.getByTestId("chatInsertQueryButton");
  }

  private get chatCopyQueryButton(): Locator {
    return this.page.getByTestId("chatCopyQueryButton");
  }

  // Cypher Only Toggle
  private get cypherOnlySwitch(): Locator {
    return this.page.getByTestId("cypherOnlySwitch");
  }

  // Wait for Interactive Methods
  async waitForChatToggleButton(): Promise<boolean> {
    return waitForElementToBeVisible(this.chatToggleButton);
  }

  async waitForChatPanel(): Promise<boolean> {
    return waitForElementToBeVisible(this.chatPanel);
  }

  async waitForChatPanelNotVisible(): Promise<boolean> {
    return waitForElementToNotBeVisible(this.chatPanel);
  }

  async waitForChatInput(): Promise<boolean> {
    return waitForElementToBeVisible(this.chatInput);
  }

  async waitForChatSendButton(): Promise<boolean> {
    return waitForElementToBeVisible(this.chatSendButton);
  }

  async waitForChatUserMessage(): Promise<boolean> {
    try {
      await this.chatUserMessages.first().waitFor({ state: 'visible', timeout: 15000 });
      return true;
    } catch {
      return false;
    }
  }

  async waitForChatAssistantMessage(type: string): Promise<boolean> {
    try {
      await this.chatAssistantMessage(type).first().waitFor({ state: 'visible', timeout: 30000 });
      return true;
    } catch {
      return false;
    }
  }

  async waitForUserMessageCount(expectedCount: number): Promise<void> {
    await expect(this.chatUserMessages).toHaveCount(expectedCount, { timeout: 30000 });
  }

  async waitForChatSendButtonEnabled(): Promise<void> {
    await this.chatSendButton.waitFor({ state: "attached", timeout: 30000 });
    // Wait for the button to be enabled (not disabled)
    // This indicates loading is complete and chat is ready for next message
    await this.page.waitForFunction(
      () => {
        const button = document.querySelector('[data-testid="chatSendButton"]') as HTMLButtonElement;
        return button && !button.disabled;
      },
      { timeout: 30000 }
    );
  }

  // Visibility Methods
  async isChatToggleButtonVisible(): Promise<boolean> {
    return this.chatToggleButton.isVisible();
  }

  async isChatToggleButtonDisabled(): Promise<boolean> {
    return this.chatToggleButton.isDisabled();
  }

  async isChatPanelVisible(): Promise<boolean> {
    return this.chatPanel.isVisible();
  }

  async isChatInputVisible(): Promise<boolean> {
    return this.chatInput.isVisible();
  }

  async isChatSendButtonEnabled(): Promise<boolean> {
    return this.chatSendButton.isEnabled();
  }

  async isChatSendButtonDisabled(): Promise<boolean> {
    return this.chatSendButton.isDisabled();
  }

  // Click Methods
  async clickChatToggleButton(): Promise<void> {
    await interactWhenVisible(
      this.chatToggleButton,
      (el) => el.click(),
      "Chat Toggle Button"
    );
  }

  async clickChatCloseButton(): Promise<void> {
    await interactWhenVisible(
      this.chatCloseButton,
      (el) => el.click(),
      "Chat Close Button"
    );
  }

  async clickChatSendButton(): Promise<void> {
    await interactWhenVisible(
      this.chatSendButton,
      (el) => el.click(),
      "Chat Send Button"
    );
  }

  async clickChatInsertQueryButton(): Promise<void> {
    await interactWhenVisible(
      this.chatInsertQueryButton,
      (el) => el.click(),
      "Chat Insert Query Button"
    );
  }

  async clickChatCopyQueryButton(): Promise<void> {
    await interactWhenVisible(
      this.chatCopyQueryButton,
      (el) => el.click(),
      "Chat Copy Query Button"
    );
  }

  // Fill Methods
  async fillChatInput(message: string): Promise<void> {
    await interactWhenVisible(
      this.chatInput,
      (el) => el.fill(message),
      "Chat Input"
    );
  }

  async clearChatInput(): Promise<void> {
    await interactWhenVisible(
      this.chatInput,
      (el) => el.clear(),
      "Chat Input Clear"
    );
  }

  async pressEnterInChatInput(): Promise<void> {
    await interactWhenVisible(
      this.chatInput,
      (el) => el.press("Enter"),
      "Chat Input Enter"
    );
  }

  // Get Content Methods
  async getChatInputValue(): Promise<string> {
    return interactWhenVisible(
      this.chatInput,
      (el) => el.inputValue(),
      "Chat Input Value"
    );
  }

  async getChatUserMessagesCount(): Promise<number> {
    return this.chatUserMessages.count();
  }

  async getChatAssistantMessagesCount(type: string): Promise<number> {
    return this.chatAssistantMessage(type).count();
  }

  async getLastUserMessageContent(): Promise<string | null> {
    return interactWhenVisible(
      this.chatUserMessages.last(),
      (el) => el.textContent(),
      "Last User Message"
    );
  }

  async getFirstUserMessageContent(): Promise<string | null> {
    return interactWhenVisible(
      this.chatUserMessages.first(),
      (el) => el.textContent(),
      "First User Message"
    );
  }

  async getChatErrorSettingsLinkHref(): Promise<string | null> {
    return interactWhenVisible(
      this.chatErrorSettingsLink,
      (el) => el.getAttribute("href"),
      "Chat Error Settings Link"
    );
  }

  async getLastAssistantMessageContent(type: string): Promise<string | null> {
    return interactWhenVisible(
      type === "CypherQuery"
        ? this.chatAssistantMessage(type).last().getByTestId("chatSuggestedQuery")
        : this.chatAssistantMessage(type).last(),
      (el) => el.textContent(),
      "Last Assistant Message"
    );
  }

  // Combined Actions
  /**
   * Idempotent: the chat panel is part of the tab's persisted state, so after a
   * reload it can already be open. Toggling it blindly would close it.
   */
  async openChat(): Promise<void> {
    if (!(await this.isChatPanelVisible())) {
      await this.clickChatToggleButton();
    }
    await this.waitForChatPanel();
  }

  async closeChat(): Promise<void> {
    await this.clickChatCloseButton();
    await this.waitForChatPanelNotVisible();
  }

  async toggleChat(): Promise<void> {
    const isVisible = await this.isChatPanelVisible();
    if (isVisible) {
      await this.closeChat();
    } else {
      await this.openChat();
    }
  }

  async sendMessage(message: string): Promise<void> {
    await this.fillChatInput(message);
    await this.clickChatSendButton();
  }

  /** Covers the bottom-right corner the way the floating support widget does. */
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

  async waitForAssistantResponse(type: string = "Result"): Promise<boolean> {
    return this.waitForChatAssistantMessage(type);
  }

  async sendMessageAndWaitForResponse(
    message: string,
    responseType: string = "Result"
  ): Promise<void> {
    await this.sendMessage(message);
    await this.waitForAssistantResponse(responseType);
  }

  async getClipboardContent(): Promise<string> {
    return this.page.evaluate(() => navigator.clipboard.readText());
  }

  // Cypher Only Switch Methods
  async clickCypherOnlySwitchOn(): Promise<void> {
    await interactWhenVisible(
      this.cypherOnlySwitch,
      async (el) => {
        if ((await el.getAttribute("data-state")) === "checked") return;
        await el.click();
      },
      "check cypher only ON switch"
    );
    await this.cypherOnlySwitch.waitFor({ state: "attached" });
    await this.page.waitForFunction(
      () => {
        const sw = document.querySelector('[data-testid="cypherOnlySwitch"]');
        return sw && sw.getAttribute("data-state") === "checked";
      },
      { timeout: 5000 }
    );
  }

  async clickCypherOnlySwitchOff(): Promise<void> {
    await interactWhenVisible(
      this.cypherOnlySwitch,
      async (el) => {
        if ((await el.getAttribute("data-state")) === "unchecked") return;
        await el.click();
      },
      "check cypher only OFF switch"
    );
    await this.cypherOnlySwitch.waitFor({ state: "attached" });
    await this.page.waitForFunction(
      () => {
        const sw = document.querySelector('[data-testid="cypherOnlySwitch"]');
        return sw && sw.getAttribute("data-state") === "unchecked";
      },
      { timeout: 5000 }
    );
  }

  async getCypherOnlySwitch(): Promise<boolean> {
    return interactWhenVisible(
      this.cypherOnlySwitch,
      async (el) => (await el.getAttribute("data-state")) === "checked",
      "get cypher only switch"
    );
  }


  // Footer Locators
  private get chatFooter(): Locator {
    return this.page.getByTestId("chatFooter");
  }

  private get chatFooterLastTokens(): Locator {
    return this.page.getByTestId("chatFooterLastTokens");
  }

  private get chatFooterTotalTokens(): Locator {
    return this.page.getByTestId("chatFooterTotalTokens");
  }

  private get chatFooterModel(): Locator {
    return this.page.getByTestId("chatFooterModel");
  }

  async waitForChatFooter(): Promise<boolean> {
    return waitForElementToBeVisible(this.chatFooter);
  }

  async isChatFooterVisible(): Promise<boolean> {
    return this.chatFooter.isVisible();
  }

  async waitForChatFooterTokens(): Promise<boolean> {
    try {
      await this.chatFooterTotalTokens.waitFor({ state: "visible", timeout: 10000 });
      return true;
    } catch {
      return false;
    }
  }

  async getChatFooterLastTokens(): Promise<string | null> {
    return interactWhenVisible(
      this.chatFooterLastTokens,
      (el) => el.textContent(),
      "Chat Footer Last Tokens"
    );
  }

  async getChatFooterTotalTokens(): Promise<string | null> {
    return interactWhenVisible(
      this.chatFooterTotalTokens,
      (el) => el.textContent(),
      "Chat Footer Total Tokens"
    );
  }

  async getChatFooterModel(): Promise<string | null> {
    return interactWhenVisible(
      this.chatFooterModel,
      (el) => el.textContent(),
      "Chat Footer Model"
    );
  }

  async waitForChatFooterModel(model: string): Promise<void> {
    await expect(this.chatFooterModel).toHaveText(model);
  }

  async waitForChatConfidenceBadge(): Promise<boolean> {
    try {
      await this.chatConfidenceBadge.last().waitFor({ state: "visible", timeout: 10000 });
      return true;
    } catch {
      return false;
    }
  }

  async getChatConfidenceBadgeText(): Promise<string | null> {
    return interactWhenVisible(
      this.chatConfidenceBadge.last(),
      (el) => el.textContent(),
      "Chat Confidence Badge"
    );
  }

  async getChatConfidenceBadgeCount(): Promise<number> {
    return this.chatConfidenceBadge.count();
  }
}
