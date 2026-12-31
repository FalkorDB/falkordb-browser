import { expect, test } from "../infra/coverage";
import ChatComponent from "../logic/POM/chatComponent";
import UdfPage from "../logic/POM/udfPage";
import { getRandomString, initializeLocalStorage } from "../infra/utils";
import configuredUrls from "../config/urls.json";

const baseUrl = process.env.E2E_BASE_URL ?? configuredUrls.localHost;

test("@admin chat forwards a bounded UDF catalog", async ({ page }) => {
  const graphName = getRandomString("chatUdfCatalog");
  // Exceeds the UDF_CHAT_MAX_* bounds in app/utils.ts: 128-char names, 256 functions, 64 libraries.
  const tooLong = "x".repeat(129);
  const names = Array.from({ length: 258 }, (_, index) => `function_${index}`);
  const libraries = Array.from({ length: 66 }, (_, index) => [
    "library_name", `lib_${index}`, "functions", index === 0 ? ["", tooLong, ...names] : ["lookup"],
  ]);
  const catalog = [
    ["library_name", "", "functions", ["invalid"]],
    ["library_name", tooLong, "functions", ["invalid"]],
    ["library_name", "empty", "functions", ["", tooLong]],
    ...libraries,
  ];
  const requests: { udfs?: { name: string; functions: { name: string }[] }[] }[] = [];

  await page.addInitScript(initializeLocalStorage());
  await page.addInitScript(() => {
    localStorage.setItem("chatModelSource", "local");
    localStorage.setItem("localLlmProvider", "ollama");
    localStorage.setItem("model", "ollama::llama3.2");
  });
  await page.route("https://graphrag.falkordb.com/scripts/widget-chat.js*", route => route.abort());
  await page.route("**/api/udf", route => route.fulfill({ json: { result: catalog } }));
  await page.route("**/api/udf/*", route => route.fulfill({ json: { result: [] } }));
  await page.route("**/api/chat", async route => {
    requests.push(route.request().postDataJSON());
    await route.fulfill({ json: { answer: "Catalog received." } });
  });
  const graphUrl = `${baseUrl}/api/graph/${graphName}`;
  expect((await page.request.post(graphUrl, { headers: { Origin: new URL(baseUrl).origin } })).ok()).toBe(true);
  try {
    // The chat sends the catalog it has at that moment, and only the UDF page shows that it has loaded.
    await page.goto(`${baseUrl}/udf`);
    const udf = new UdfPage(page);
    await expect.poll(() => udf.getLibraryNames()).toContain("lib_65");
    await udf.clickOnGraphsButton(`${baseUrl}/graph`);
    const chat = new ChatComponent(page);
    await chat.selectGraphByName(graphName);
    await chat.openChat();
    await chat.fillChatInput("Which functions can I use?");
    await chat.clickChatSendButton();
    expect(await chat.waitForChatAssistantMessage("Result")).toBe(true);
    expect(await chat.getLastAssistantMessageContent("Result")).toContain("Catalog received.");

    expect(requests).toHaveLength(1);
    expect(requests[0].udfs).toEqual([
      { name: "lib_0", functions: Array.from({ length: 256 }, (_, index) => ({ name: `function_${index}` })) },
      ...Array.from({ length: 63 }, (_, index) => ({
        name: `lib_${index + 1}`, functions: [{ name: "lookup" }],
      })),
    ]);
  } finally {
    await page.close();
    expect((await page.request.delete(graphUrl, { headers: { Origin: new URL(baseUrl).origin } })).ok()).toBe(true);
  }
});
