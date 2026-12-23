import { expect, test } from "../infra/coverage";
import type { Session } from "next-auth";
import urls from "../config/urls.json";
import ApiCalls from "../logic/api/apiCalls";
import ChatComponent from "../logic/POM/chatComponent";
import { getRandomString } from "../infra/utils";
import { buildConnectionPrefix } from "../../lib/connection-storage";
import { tabScopedKey, TABS_STORAGE_KEY } from "../../lib/graphTabs";

test("@admin restored chat status groups can be expanded and collapsed", async ({ page }) => {
    const graphName = getRandomString("chatStatus");
    const api = new ApiCalls();
    await api.addGraph(graphName);
    try {
        const response = await page.request.get(`${urls.localHost}/api/auth/session`);
        expect(response.ok()).toBe(true);
        const session: Session = await response.json();
        expect(session.user).toBeTruthy();
        const { host, port, username } = session.user!;
        if (typeof host !== "string" || typeof port !== "number" || typeof username !== "string") {
            throw new Error("Session is missing the active connection scope");
        }
        const prefix = buildConnectionPrefix(host, port, username);
        const tabId = "status-history";
        const historyKey = prefix + tabScopedKey(tabId, `chat-${graphName}`);
        await page.addInitScript(({ key, tabsKey, scopedTabsKey, activeTabId }) => {
            if (sessionStorage.getItem("status-history-seeded")) return;
            sessionStorage.setItem("status-history-seeded", "true");
            localStorage.setItem("tutorial", "false");
            localStorage.setItem("whatsNewSeen", "v9999.0.0");
            localStorage.setItem("timeout", "0");
            for (const storageKey of Object.keys(localStorage)) {
                if (storageKey.endsWith(tabsKey)) localStorage.removeItem(storageKey);
            }
            const tab = { id: activeTabId, graphName: "", query: "", view: "Graph", graph: {}, schema: {} };
            localStorage.setItem(scopedTabsKey, JSON.stringify({ tabs: [tab], activeTabId }));
            localStorage.setItem(key, JSON.stringify({
                version: 2,
                messages: [
                    { role: "user", type: "Text", content: "Show my graph" },
                    { role: "assistant", type: "Status", content: "Inspecting the schema" },
                    { role: "assistant", type: "Status", content: "Building a query" },
                    { role: "assistant", type: "Result", content: "Here is the result." },
                    { role: "assistant", type: "Status", content: "Done processing" },
                ],
            }));
        }, { key: historyKey, tabsKey: TABS_STORAGE_KEY, scopedTabsKey: prefix + TABS_STORAGE_KEY, activeTabId: tabId });
        const chat = new ChatComponent(page);
        await page.goto(urls.graphUrl);
        await chat.selectGraphByName(graphName);
        await chat.openChat();
        await expect(chat.chatMessagesList).toContainText("Show my graph");
        await expect(chat.chatMessagesList).toContainText("Here is the result.");
        await expect(chat.chatMessagesList).toContainText("Done processing");
        await expect(chat.restoredStatusGroup).toHaveCount(1);
        await expect(chat.restoredStatusGroup).not.toContainText("Inspecting the schema");
        await chat.restoredStatusToggle.click();
        await expect(chat.restoredStatusGroup).toContainText("Inspecting the schema");
        await expect(chat.restoredStatusGroup).toContainText("Building a query");
        await chat.restoredStatusToggle.click();
        await expect(chat.restoredStatusGroup).not.toContainText("Building a query");

        await chat.clickChatCloseButton();
        await expect(chat.chatMessagesList).toHaveCount(0);
        const graphList = page.waitForResponse(response =>
            new URL(response.url()).pathname === "/api/graph" && response.request().method() === "GET" && response.ok());
        await page.reload();
        await graphList;
        await expect(chat.graphPage).toHaveAttribute("aria-busy", "false");
        await expect.poll(() => chat.getSelectedGraphName()).toBe(graphName);
        await chat.openChat();
        await expect(chat.chatMessagesList).toContainText("Here is the result.");
        await chat.restoredStatusToggle.click();
        await expect(chat.restoredStatusGroup).toContainText("Inspecting the schema");
        await expect(chat.restoredStatusGroup).toContainText("Building a query");
    } finally {
        await page.close();
        const deleted = await api.removeGraph(graphName, "admin");
        expect.soft(deleted.status, `Failed to remove graph ${graphName}`).toBe(200);
    }
});
