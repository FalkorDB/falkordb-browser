import { test, expect } from "../infra/coverage";
import BrowserWrapper from "../infra/ui/browserWrapper";
import SchemaView from "../logic/POM/schemaView";
import APICalls from "../logic/api/apiCalls";
import { getQueryRequestParam, getRandomString } from "../infra/utils";
import urls from "../config/urls.json";

test("@admin schema details show enforced property constraints and accessible explanations", async () => {
    const graphName = getRandomString("schemaRules");
    const api = new APICalls();
    const browser = new BrowserWrapper();

    await api.addGraph(graphName);
    try {
        await api.runQuery(graphName, "CREATE (:Person {name: 'Alice', age: 30, alias: 'A', email: 'a@example.test'})");
        const schema = await browser.createNewPage(SchemaView, urls.graphUrl);
        const page = await browser.getPage();
        await schema.selectGraphByName(graphName);

        await page.route(`**/api/graph/${graphName}{,?*}`, async (route) => {
            if (!getQueryRequestParam(route.request(), "query")?.startsWith("CALL db.constraints()")) {
                await route.continue();
                return;
            }

            await route.fulfill({
                contentType: "text/event-stream",
                body: `event: result\ndata: ${JSON.stringify({ data: [
                    { type: "UNIQUE", label: "Person", properties: ["name"], entitytype: "NODE", status: "OPERATIONAL" },
                    { type: "MANDATORY", label: "Person", properties: ["name", "age"], entitytype: "NODE", status: "OPERATIONAL" },
                    { type: "UNIQUE", label: "Person", properties: ["alias", "email"], entitytype: "NODE", status: "OPERATIONAL" },
                    { type: "MANDATORY", label: "Person", properties: ["email"], entitytype: "NODE", status: "UNDER CONSTRUCTION" },
                ] })}\n\n`,
            });
        });

        await schema.clickSchemaTab();
        await expect.poll(async () => (await schema.getSchemaLabelKeys()).Person).toEqual({
            name: "String", age: "Integer", alias: "String", email: "String",
        });
        await schema.selectSchemaElementBySearch("Person");
        expect(await schema.getSchemaDataPanelRules("name")).toEqual(["Unique", "Mandatory"]);
        expect(await schema.getSchemaDataPanelRules("age")).toEqual(["Mandatory"]);
        expect(await schema.getSchemaDataPanelRules("alias")).toEqual([]);
        expect(await schema.getSchemaDataPanelRules("email")).toEqual([]);

        await schema.focusSchemaDataPanelRule("name", "Unique");
        await expect(schema.schemaRuleTooltip("Unique: no two elements can hold the same value")).toBeVisible();
        await schema.focusSchemaDataPanelRule("name", "Mandatory");
        await expect(schema.schemaRuleTooltip("Mandatory: every element has to carry this property")).toBeVisible();
    } finally {
        await browser.closeBrowser();
        const { message } = await api.removeGraph(graphName, "admin");
        expect.soft(message, `Failed to remove graph ${graphName}`).toMatch(/deleted|empty key/i);
    }
});
