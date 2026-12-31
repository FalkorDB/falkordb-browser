import { randomUUID } from "crypto";
import { expect, test } from "../infra/coverage";
import { initializeLocalStorage } from "../infra/utils";
import configuredUrls from "../config/urls.json";
import CypherSchemaQuickFix from "../logic/POM/cypherSchemaQuickFix";

const baseUrl = process.env.E2E_BASE_URL ?? configuredUrls.localHost;
const headers = { Origin: new URL(baseUrl).origin };
let createdGraphUrl: string | undefined;

test.afterEach(async ({ page }) => {
    await page.close();
    if (createdGraphUrl) {
        const deleted = await page.request.delete(createdGraphUrl, { headers });
        expect(deleted.ok()).toBe(true);
        createdGraphUrl = undefined;
    }
});

test("@admin corrects a misspelled schema label with Quick Fix", async ({ page }) => {
    const graphName = `schemaQuickFix_${randomUUID().replaceAll("-", "")}`;
    const graphUrl = `${baseUrl}/api/graph/${graphName}`;
    const create = await page.request.post(graphUrl, { headers });
    expect(create.ok()).toBe(true);
    createdGraphUrl = graphUrl;
    const seed = await page.request.post(graphUrl, {
        headers,
        data: { query: "CREATE (:Person)", timeout: 0 },
    });
    expect(seed.ok()).toBe(true);
    expect(await seed.text()).toContain("event: result");

    const isProcedureList = (url: URL) => url.pathname.endsWith(`/api/graph/${graphName}/info`)
        && url.searchParams.get("type") === "(function)";
    let releaseProcedures!: () => void;
    const proceduresGate = new Promise<void>(resolve => { releaseProcedures = resolve; });
    await page.route(isProcedureList, async route => {
        await proceduresGate;
        await route.continue();
    });
    await page.addInitScript(initializeLocalStorage());
    await page.goto(`${baseUrl}/graph?graph=${encodeURIComponent(graphName)}`);
    const graph = new CypherSchemaQuickFix(page);
    await graph.selectGraphByName(graphName);
    await expect(graph.graphInfoLabel("Person")).toBeVisible();
    // A procedure list that lands after the labels must not drop them from the editor's schema.
    const procedures = page.waitForResponse(response => isProcedureList(new URL(response.url())));
    releaseProcedures();
    await (await procedures).finished();
    await graph.insertQuery("        MATCH (n:Persn)");
    await graph.editorMaximize.click();
    await expect(graph.warning).toBeVisible();
    await graph.openQuickFix();
    await expect(graph.replacement).toBeVisible();
    await graph.replacement.click();
    await expect.poll(() => graph.queryText()).toBe("        MATCH (n:Person)");
    await expect(graph.warning).toHaveCount(0);
});
