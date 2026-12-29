import type { Page, Request, Route } from "@playwright/test";
import { test, expect } from "../infra/coverage";
import BrowserWrapper from "../infra/ui/browserWrapper";
import SchemaView from "../logic/POM/schemaView";
import urls from "../config/urls.json";
import APICalls from "../logic/api/apiCalls";
import { getQueryRequestParam, getRandomString } from "../infra/utils";
import { TABS_STORAGE_KEY } from "@/lib/graphTabs";

/**
 * A deliberately messy fixture: FalkorDB enforces no schema, so the same
 * relationship type is placed between several different label pairs, one node
 * carries two labels and one carries none at all, and two nodes sharing a label
 * disagree on both which properties they have and what type they hold.
 */
const MESSY_GRAPH_QUERY = `
CREATE (p1:Person {name: 'p1', age: 30}),
       (p2:Person {name: 'p2', age: 'thirty', nickname: 'deuce'}),
       (c1:Company {name: 'c1'}),
       (ct1:City {name: 'ct1'}),
       (e1:Person:Employee {name: 'e1'}),
       (u1 {name: 'u1'})
CREATE (p1)-[:KNOWS {since: 2020}]->(p2),
       (p1)-[:KNOWS]->(u1),
       (p1)-[:LOCATED_IN]->(ct1),
       (c1)-[:LOCATED_IN]->(ct1),
       (e1)-[:WORKS_AT]->(c1),
       (c1)-[:OWNS]->(c1)
`;

/** Every placement MESSY_GRAPH_QUERY produces, as the schema view renders them. */
const EXPECTED_TRIPLES = [
    "Company-[LOCATED_IN]->City",
    "Company-[OWNS]->Company",
    // e1 is :Person:Employee, so its single edge shows up under both labels.
    "Employee-[WORKS_AT]->Company",
    "Person-[KNOWS]->Empty",
    "Person-[KNOWS]->Person",
    "Person-[LOCATED_IN]->City",
    "Person-[WORKS_AT]->Company",
].sort();

/** Labels of every node the schema view draws for that fixture. */
const EXPECTED_LABELS = ["City", "Company", "Employee", "Empty", "Person"];

/** Labels the graph info panel reports for MESSY_GRAPH_QUERY; "Empty" only comes from discovery. */
const GRAPH_INFO_LABELS = ["City", "Company", "Employee", "Person"];

const isSchemaDiscovery = (request: Request) =>
    getQueryRequestParam(request, "query")?.includes("RETURN DISTINCT source, type(e)") === true;

/** A single server-sent event, as the graph query endpoint streams it. */
const sseEvent = (event: "result" | "error", data: unknown) => ({
    contentType: "text/event-stream",
    body: `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`,
});

/**
 * Hands every schema placement discovery request for `graphName` to `handle`
 * (with its 1-based attempt number) and lets every other graph query through.
 * Returns a reader for the number of discovery requests seen so far.
 */
const interceptSchemaDiscovery = async (
    page: Page,
    graphName: string,
    handle: (route: Route, attempt: number) => Promise<void>,
): Promise<() => number> => {
    let attempts = 0;
    await page.route(`**/api/graph/${graphName}{,?*}`, async (route) => {
        if (!isSchemaDiscovery(route.request())) {
            await route.continue();
            return;
        }
        attempts += 1;
        await handle(route, attempts);
    });
    return () => attempts;
};

/**
 * Slows the canvas's fit (50 ms) and the app's camera restore (150 ms) alike, so
 * a test can act in between the drawing and the fit.
 */
const slowCanvasCamera = (page: Page) => page.evaluate(() => {
    const realSetTimeout = window.setTimeout.bind(window);
    window.setTimeout = ((callback: () => void, delay = 0) =>
        realSetTimeout(callback, delay === 50 || delay === 150 ? delay * 20 : delay)) as typeof window.setTimeout;
});

/** Checks that the view was left fitted, by comparing it with what the fit button gives. */
const expectSchemaFitted = async (page: Page, schemaView: SchemaView) => {
    // Timers fire in order, so by the time this one does the fit and the restore have run.
    await page.evaluate(() => new Promise((resolve) => { setTimeout(resolve, 150); }));

    const opened = (await schemaView.getSchemaViewport())!;
    await schemaView.clickSchemaCenter();
    const fitted = (await schemaView.getSchemaViewport())!;
    expect(opened.zoom).toBeCloseTo(fitted.zoom, 1);
    expect(opened.centerX).toBeCloseTo(fitted.centerX, 0);
    expect(opened.centerY).toBeCloseTo(fitted.centerY, 0);
};

test.describe("Schema View Tests", () => {
    let browser: BrowserWrapper;
    let apiCalls: APICalls;
    let GRAPH_NAME: string;
    let extraGraphName: string | undefined;

    test.beforeEach(async () => {
        browser = new BrowserWrapper();
        apiCalls = new APICalls();
        GRAPH_NAME = getRandomString("schema");
        extraGraphName = undefined;
        await apiCalls.addGraph(GRAPH_NAME);
    });

    test.afterEach(async () => {
        // Close the page first: the graph page polls for graph info while a graph
        // is selected, and that poll re-creates a graph deleted out from under it.
        await browser.closeBrowser();
        await apiCalls.removeGraph(GRAPH_NAME, "admin");
        if (extraGraphName) await apiCalls.removeGraph(extraGraphName, "admin");
    });

    test("@admin schema discovery recovers after a rejected request when reopened", async () => {
        await apiCalls.runQuery(GRAPH_NAME, MESSY_GRAPH_QUERY);
        const schemaView = await browser.createNewPage(SchemaView, urls.graphUrl);
        const page = await browser.getPage();
        await schemaView.selectGraphByName(GRAPH_NAME);
        const discoveryAttempts = await interceptSchemaDiscovery(page, GRAPH_NAME, async (route, attempt) => {
            if (attempt === 1) {
                await route.fulfill(sseEvent("error", { status: 400, message: "Invalid input: schema discovery rejected" }));
            } else {
                await route.continue();
            }
        });
        const rejectedDiscovery = page.waitForResponse(response =>
            new URL(response.url()).pathname === `/api/graph/${GRAPH_NAME}` && isSchemaDiscovery(response.request()));
        await schemaView.clickSchemaTab();
        await rejectedDiscovery;
        expect(discoveryAttempts()).toBe(1);
        // Only the rejected placement query reports; the label and key queries still succeed.
        await expect(schemaView.errorToast).toHaveCount(1);
        await expect(schemaView.errorToast).toContainText("Invalid input: schema discovery rejected");
        // Without placements the view still draws the graph info labels, and no relationships.
        await expect.poll(() => schemaView.getSchemaLabels()).toEqual(GRAPH_INFO_LABELS);
        expect(await schemaView.getSchemaTripleStrings()).toEqual([]);
        await schemaView.clickGraphTab();
        await schemaView.clickSchemaTab();
        await schemaView.waitForSchemaTripleCount(EXPECTED_TRIPLES.length);
        expect(await schemaView.getSchemaTripleStrings()).toEqual(EXPECTED_TRIPLES);
        expect(discoveryAttempts()).toBe(2);
    });

    test("@admin schema discovery ignores malformed and duplicate placement rows", async () => {
        await apiCalls.runQuery(GRAPH_NAME, MESSY_GRAPH_QUERY);
        const schemaView = await browser.createNewPage(SchemaView, urls.graphUrl);
        const page = await browser.getPage();
        await schemaView.selectGraphByName(GRAPH_NAME);
        const placement = { source: "Person", relationship: "KNOWS", target: "Person" };
        const discoveryAttempts = await interceptSchemaDiscovery(page, GRAPH_NAME, route => route.fulfill(sseEvent("result", {
            data: [
                placement, placement, null, [], "invalid", { source: 42, relationship: "BAD", target: "Person" },
                { source: "Person", target: "Company" },
            ],
        })));
        await schemaView.clickSchemaTab();
        await schemaView.waitForSchemaTripleCount(1);
        expect(await schemaView.getSchemaTripleStrings()).toEqual(["Person-[KNOWS]->Person"]);
        // Labels come from graph info independently of the mocked discovery rows.
        await expect.poll(() => schemaView.getSchemaLabels()).toEqual(GRAPH_INFO_LABELS);
        expect(discoveryAttempts()).toBe(1);
    });

    test("@admin check schema view tab is disabled when no graph is selected", async () => {
        // Two things can hand the page a graph without anyone asking: a tab strip
        // persisted into the stored auth state by the setup project, and the
        // picker auto-selecting when the instance holds exactly one graph. Clear
        // the strip and add a second graph so "nothing selected" is deterministic.
        extraGraphName = getRandomString("schema");
        await apiCalls.addGraph(extraGraphName);
        const schemaView = await browser.createNewPage(SchemaView);
        const page = await browser.getPage();
        // The strip is stored under a connection-scoped key, so match on the suffix.
        await page.addInitScript((key: string) => {
            Object.keys(window.localStorage)
                .filter((k) => k.endsWith(key))
                .forEach((k) => window.localStorage.removeItem(k));
        }, TABS_STORAGE_KEY);
        await page.goto(urls.graphUrl);
        expect(await schemaView.isSchemaTabEnabled()).toBe(false);
    });

    test("@admin check schema view tab is enabled once a graph is selected without running a query", async () => {
        const schemaView = await browser.createNewPage(SchemaView, urls.graphUrl);
        await schemaView.selectGraphByName(GRAPH_NAME);
        expect(await schemaView.isSchemaTabEnabled()).toBe(true);
        await schemaView.clickSchemaTab();
        expect(await schemaView.isSchemaTabSelected()).toBe(true);
        expect(await schemaView.isSchemaViewVisible()).toBe(true);
    });

    test("@admin check schema view shows an empty state for a graph with no labels", async () => {
        const schemaView = await browser.createNewPage(SchemaView, urls.graphUrl);
        await schemaView.selectGraphByName(GRAPH_NAME);
        await schemaView.clickSchemaTab();
        expect(await schemaView.getSchemaEmptyStateText()).toBe("This graph has no labels yet");
    });

    test("@admin check schema view shows one node per label", async () => {
        await apiCalls.runQuery(GRAPH_NAME, MESSY_GRAPH_QUERY);
        const schemaView = await browser.createNewPage(SchemaView, urls.graphUrl);
        await schemaView.selectGraphByName(GRAPH_NAME);
        await schemaView.clickSchemaTab();
        await schemaView.waitForSchemaTripleCount(EXPECTED_TRIPLES.length);
        expect(await schemaView.getSchemaLabels()).toEqual(EXPECTED_LABELS);
    });

    test("@admin check schema view counts its own elements and reports no run time", async () => {
        await apiCalls.runQuery(GRAPH_NAME, MESSY_GRAPH_QUERY);
        const schemaView = await browser.createNewPage(SchemaView, urls.graphUrl);
        await schemaView.selectGraphByName(GRAPH_NAME);
        await schemaView.insertQuery("MATCH (n)-[e]-(m) RETURN n, e, m");
        await schemaView.clickRunQuery();
        expect(await schemaView.isRunTimeVisible()).toBe(true);

        await schemaView.clickSchemaTab();
        await schemaView.waitForSchemaTripleCount(EXPECTED_TRIPLES.length);
        expect(await schemaView.getSchemaCounts()).toEqual({
            labels: EXPECTED_LABELS.length,
            connections: EXPECTED_TRIPLES.length,
        });
        expect(await schemaView.isRunTimeVisible()).toBe(false);
    });

    test("@admin check schema view shows every relationship placement exactly once", async () => {
        await apiCalls.runQuery(GRAPH_NAME, MESSY_GRAPH_QUERY);
        const schemaView = await browser.createNewPage(SchemaView, urls.graphUrl);
        await schemaView.selectGraphByName(GRAPH_NAME);
        await schemaView.clickSchemaTab();
        await schemaView.waitForSchemaTripleCount(EXPECTED_TRIPLES.length);
        expect(await schemaView.getSchemaTripleStrings()).toEqual(EXPECTED_TRIPLES);
    });

    test("@admin check schema view legend hides a label together with its placements", async () => {
        await apiCalls.runQuery(GRAPH_NAME, MESSY_GRAPH_QUERY);
        const schemaView = await browser.createNewPage(SchemaView, urls.graphUrl);
        await schemaView.selectGraphByName(GRAPH_NAME);
        await schemaView.clickSchemaTab();
        await schemaView.waitForSchemaTripleCount(EXPECTED_TRIPLES.length);

        await schemaView.toggleSchemaLabel("City");
        expect(await schemaView.getVisibleSchemaLabels()).toEqual(
            EXPECTED_LABELS.filter((label) => label !== "City")
        );
        expect(await schemaView.getVisibleSchemaTripleStrings()).toEqual(
            EXPECTED_TRIPLES.filter((triple) => !triple.includes("City"))
        );

        await schemaView.toggleSchemaLabel("City");
        expect(await schemaView.getVisibleSchemaLabels()).toEqual(EXPECTED_LABELS);
        expect(await schemaView.getVisibleSchemaTripleStrings()).toEqual(EXPECTED_TRIPLES);
    });

    test("@admin check schema view legend hides a relationship type", async () => {
        await apiCalls.runQuery(GRAPH_NAME, MESSY_GRAPH_QUERY);
        const schemaView = await browser.createNewPage(SchemaView, urls.graphUrl);
        await schemaView.selectGraphByName(GRAPH_NAME);
        await schemaView.clickSchemaTab();
        await schemaView.waitForSchemaTripleCount(EXPECTED_TRIPLES.length);

        await schemaView.toggleSchemaRelationship("KNOWS");
        // Only the placements go — the labels they connect stay on screen.
        expect(await schemaView.getVisibleSchemaTripleStrings()).toEqual(
            EXPECTED_TRIPLES.filter((triple) => !triple.includes("KNOWS"))
        );
        expect(await schemaView.getVisibleSchemaLabels()).toEqual(EXPECTED_LABELS);

        await schemaView.toggleSchemaRelationship("KNOWS");
        expect(await schemaView.getVisibleSchemaTripleStrings()).toEqual(EXPECTED_TRIPLES);
    });

    test("@admin check schema view show all brings back what the legend hid", async () => {
        await apiCalls.runQuery(GRAPH_NAME, MESSY_GRAPH_QUERY);
        const schemaView = await browser.createNewPage(SchemaView, urls.graphUrl);
        await schemaView.selectGraphByName(GRAPH_NAME);
        await schemaView.clickSchemaTab();
        await schemaView.waitForSchemaTripleCount(EXPECTED_TRIPLES.length);

        await schemaView.toggleSchemaLabel("City");
        await schemaView.toggleSchemaRelationship("KNOWS");
        expect(await schemaView.getVisibleSchemaLabels()).not.toEqual(EXPECTED_LABELS);

        await schemaView.clickSchemaShowAll();
        expect(await schemaView.getVisibleSchemaLabels()).toEqual(EXPECTED_LABELS);
        expect(await schemaView.getVisibleSchemaTripleStrings()).toEqual(EXPECTED_TRIPLES);
    });

    test("@admin check schema view places one relationship type between several label pairs", async () => {
        await apiCalls.runQuery(GRAPH_NAME, MESSY_GRAPH_QUERY);
        const schemaView = await browser.createNewPage(SchemaView, urls.graphUrl);
        await schemaView.selectGraphByName(GRAPH_NAME);
        await schemaView.clickSchemaTab();
        await schemaView.waitForSchemaTripleCount(EXPECTED_TRIPLES.length);
        const triples = await schemaView.getSchemaTriples();
        const locatedIn = triples.filter((t) => t.relationship === "LOCATED_IN");
        expect(locatedIn).toEqual([
            { source: "Company", relationship: "LOCATED_IN", target: "City" },
            { source: "Person", relationship: "LOCATED_IN", target: "City" },
        ]);
    });

    test("@admin check schema view draws a self referencing relationship", async () => {
        await apiCalls.runQuery(GRAPH_NAME, MESSY_GRAPH_QUERY);
        const schemaView = await browser.createNewPage(SchemaView, urls.graphUrl);
        await schemaView.selectGraphByName(GRAPH_NAME);
        await schemaView.clickSchemaTab();
        await schemaView.waitForSchemaTripleCount(EXPECTED_TRIPLES.length);
        const triples = await schemaView.getSchemaTriples();
        expect(triples).toContainEqual({ source: "Company", relationship: "OWNS", target: "Company" });
    });

    test("@admin check schema view picks up a newly added placement when the tab is reopened", async () => {
        await apiCalls.runQuery(GRAPH_NAME, MESSY_GRAPH_QUERY);
        const schemaView = await browser.createNewPage(SchemaView, urls.graphUrl);
        await schemaView.selectGraphByName(GRAPH_NAME);
        await schemaView.clickSchemaTab();
        await schemaView.waitForSchemaTripleCount(EXPECTED_TRIPLES.length);

        await apiCalls.runQuery(
            GRAPH_NAME,
            "MATCH (c:Company {name: 'c1'}), (p:Person {name: 'p1'}) CREATE (c)-[:KNOWS]->(p)"
        );

        await schemaView.clickGraphTab();
        await schemaView.clickSchemaTab();
        await schemaView.waitForSchemaTripleCount(EXPECTED_TRIPLES.length + 1);
        expect(await schemaView.getSchemaTripleStrings()).toContain("Company-[KNOWS]->Person");
    });

    test("@admin check schema view keeps node positions when a placement is added", async () => {
        await apiCalls.runQuery(GRAPH_NAME, MESSY_GRAPH_QUERY);
        const schemaView = await browser.createNewPage(SchemaView, urls.graphUrl);
        await schemaView.selectGraphByName(GRAPH_NAME);
        await schemaView.clickSchemaTab();
        await schemaView.waitForSchemaTripleCount(EXPECTED_TRIPLES.length);
        await schemaView.waitForSchemaToSettle();

        const positionsBefore = await schemaView.getSchemaNodePositions();
        const viewportBefore = await schemaView.getSchemaViewport();

        // A new placement between labels that are already on screen: the refetch
        // has real work to do, so the assertion can't pass by simply reading the
        // previous canvas.
        await apiCalls.runQuery(
            GRAPH_NAME,
            "MATCH (c:Company {name: 'c1'}), (p:Person {name: 'p1'}) CREATE (c)-[:KNOWS]->(p)"
        );

        await schemaView.clickGraphTab();
        await schemaView.clickSchemaTab();
        await schemaView.waitForSchemaTripleCount(EXPECTED_TRIPLES.length + 1);
        await schemaView.waitForSchemaToSettle();

        const positionsAfter = await schemaView.getSchemaNodePositions();
        expect(Object.keys(positionsAfter).sort()).toEqual(EXPECTED_LABELS);
        EXPECTED_LABELS.forEach((label) => {
            expect(positionsAfter[label].x).toBeCloseTo(positionsBefore[label].x, 1);
            expect(positionsAfter[label].y).toBeCloseTo(positionsBefore[label].y, 1);
        });

        const viewportAfter = await schemaView.getSchemaViewport();
        // The camera round-trips through a device-pixel transform, so it comes
        // back within a fraction of a world unit rather than bit-identical. A
        // re-fit would move it by orders of magnitude more.
        expect(viewportAfter?.zoom).toBeCloseTo(viewportBefore!.zoom, 1);
        expect(viewportAfter?.centerX).toBeCloseTo(viewportBefore!.centerX, 0);
        expect(viewportAfter?.centerY).toBeCloseTo(viewportBefore!.centerY, 0);
    });

    test("@admin check schema view keeps node positions and the viewport across a tab switch", async () => {
        await apiCalls.runQuery(GRAPH_NAME, MESSY_GRAPH_QUERY);
        const schemaView = await browser.createNewPage(SchemaView, urls.graphUrl);
        await schemaView.selectGraphByName(GRAPH_NAME);
        await schemaView.clickSchemaTab();
        await schemaView.waitForSchemaTripleCount(EXPECTED_TRIPLES.length);
        await schemaView.waitForSchemaToSettle();

        // Move the camera off the initial fit, so a re-fit on the way back would
        // be obvious rather than landing back where we started by chance.
        await schemaView.clickSchemaZoomIn();
        await schemaView.waitForSchemaToSettle();

        const positionsBefore = await schemaView.getSchemaNodePositions();
        const viewportBefore = await schemaView.getSchemaViewport();

        // The tabs unmount their content, so this drops the canvas entirely.
        await schemaView.clickGraphTab();
        await schemaView.clickSchemaTab();
        await schemaView.waitForSchemaTripleCount(EXPECTED_TRIPLES.length);
        await schemaView.waitForSchemaToSettle();

        const positionsAfter = await schemaView.getSchemaNodePositions();
        expect(Object.keys(positionsAfter).sort()).toEqual(EXPECTED_LABELS);
        EXPECTED_LABELS.forEach((label) => {
            expect(positionsAfter[label].x).toBeCloseTo(positionsBefore[label].x, 1);
            expect(positionsAfter[label].y).toBeCloseTo(positionsBefore[label].y, 1);
        });

        const viewportAfter = await schemaView.getSchemaViewport();
        expect(viewportAfter?.zoom).toBeCloseTo(viewportBefore!.zoom, 1);
        expect(viewportAfter?.centerX).toBeCloseTo(viewportBefore!.centerX, 0);
        expect(viewportAfter?.centerY).toBeCloseTo(viewportBefore!.centerY, 0);
    });

    test("@admin check schema view stays fitted when the relationships arrive before the first fit", async () => {
        await apiCalls.runQuery(GRAPH_NAME, MESSY_GRAPH_QUERY);
        const schemaView = await browser.createNewPage(SchemaView, urls.graphUrl);
        const page = await browser.getPage();
        await schemaView.selectGraphByName(GRAPH_NAME);
        // The relationships arrive in between the drawing and the fit.
        await slowCanvasCamera(page);

        await schemaView.clickSchemaTab();
        await schemaView.waitForSchemaTripleCount(EXPECTED_TRIPLES.length);
        await expectSchemaFitted(page, schemaView);
    });

    test("@admin check schema view is fitted after leaving it before the first fit", async () => {
        await apiCalls.runQuery(GRAPH_NAME, MESSY_GRAPH_QUERY);
        const schemaView = await browser.createNewPage(SchemaView, urls.graphUrl);
        const page = await browser.getPage();
        await schemaView.selectGraphByName(GRAPH_NAME);
        await slowCanvasCamera(page);

        await schemaView.clickSchemaTab();
        await schemaView.waitForSchemaTripleCount(EXPECTED_TRIPLES.length);
        await schemaView.clickGraphTab();
        await schemaView.clickSchemaTab();
        await schemaView.waitForSchemaTripleCount(EXPECTED_TRIPLES.length);
        await expectSchemaFitted(page, schemaView);
    });

    test("@admin check schema view canvas controls zoom and fit the schema", async () => {
        await apiCalls.runQuery(GRAPH_NAME, MESSY_GRAPH_QUERY);
        const schemaView = await browser.createNewPage(SchemaView, urls.graphUrl);
        await schemaView.selectGraphByName(GRAPH_NAME);
        await schemaView.clickSchemaTab();
        await schemaView.waitForSchemaTripleCount(EXPECTED_TRIPLES.length);
        await schemaView.waitForSchemaToSettle();

        // The zoom the canvas picks on load is fitted to a graph that is still
        // spreading out, so the baseline is taken from an explicit fit instead.
        await schemaView.clickSchemaCenter();

        let fitted = 0;
        await expect.poll(async () => {
            const zoom = (await schemaView.getSchemaViewport())!.zoom;
            const settled = Math.abs(zoom - fitted) < 0.001;

            fitted = zoom;

            return settled;
        }).toBe(true);

        await schemaView.clickSchemaZoomIn();
        await expect.poll(async () => (await schemaView.getSchemaViewport())!.zoom).toBeGreaterThan(fitted);

        const zoomedIn = (await schemaView.getSchemaViewport())!.zoom;

        await schemaView.clickSchemaZoomOut();
        await expect.poll(async () => (await schemaView.getSchemaViewport())!.zoom).toBeLessThan(zoomedIn);

        await schemaView.clickSchemaZoomIn();
        await schemaView.clickSchemaZoomIn();
        await schemaView.clickSchemaCenter();
        await expect
            .poll(async () => (await schemaView.getSchemaViewport())!.zoom)
            .toBeCloseTo(fitted, 1);
    });

    test("@admin check schema view lists the property keys and types of every label and type", async () => {
        await apiCalls.runQuery(GRAPH_NAME, MESSY_GRAPH_QUERY);
        const schemaView = await browser.createNewPage(SchemaView, urls.graphUrl);
        await schemaView.selectGraphByName(GRAPH_NAME);
        await schemaView.clickSchemaTab();
        await schemaView.waitForSchemaTripleCount(EXPECTED_TRIPLES.length);

        // The keys of a label are the union of the keys of every node carrying
        // it, and a key held with two types reports both: FalkorDB enforces no
        // schema, so sampling a single node would be wrong.
        await expect.poll(async () => (await schemaView.getSchemaLabelKeys()).Person).toEqual({
            name: "String",
            age: "Integer | String",
            nickname: "String",
        });

        const labelKeys = await schemaView.getSchemaLabelKeys();
        expect(labelKeys.Company).toEqual({ name: "String" });
        expect(labelKeys.City).toEqual({ name: "String" });
        expect(labelKeys.Employee).toEqual({ name: "String" });
        // Unlabeled nodes are reported under the synthetic "Empty" label.
        expect(labelKeys.Empty).toEqual({ name: "String" });

        const relationshipKeys = await schemaView.getSchemaRelationshipKeys();
        expect(relationshipKeys.KNOWS).toEqual({ since: "Integer" });
        // A type whose edges carry no properties still has to show up.
        expect(relationshipKeys.OWNS).toEqual({});
    });

    test("@admin check schema view details panel shows the property keys of the selected label", async () => {
        await apiCalls.runQuery(GRAPH_NAME, MESSY_GRAPH_QUERY);
        const schemaView = await browser.createNewPage(SchemaView, urls.graphUrl);
        await schemaView.selectGraphByName(GRAPH_NAME);
        await schemaView.clickSchemaTab();
        await schemaView.waitForSchemaTripleCount(EXPECTED_TRIPLES.length);

        await schemaView.selectSchemaElementBySearch("Person");

        expect(await schemaView.getSchemaDataPanelName()).toBe("Person");
        // The panel is the graph view's, only the values are types.
        expect(await schemaView.getSchemaDataPanelKeys()).toEqual({
            name: "String",
            age: "Integer | String",
            nickname: "String",
        });
    });

    test("@admin check schema view details panel marks an indexed property key", async () => {
        await apiCalls.runQuery(GRAPH_NAME, MESSY_GRAPH_QUERY);
        await apiCalls.runQuery(GRAPH_NAME, "CREATE INDEX FOR (p:Person) ON (p.name)");
        const schemaView = await browser.createNewPage(SchemaView, urls.graphUrl);
        await schemaView.selectGraphByName(GRAPH_NAME);
        await schemaView.clickSchemaTab();
        await schemaView.waitForSchemaTripleCount(EXPECTED_TRIPLES.length);

        await schemaView.selectSchemaElementBySearch("Person");

        expect(await schemaView.getSchemaDataPanelIndexTypes("name")).toBe("range");
        // Nothing is declared on the other keys, so they stay unmarked.
        expect(await schemaView.getSchemaDataPanelIndexTypes("age")).toBe("");
        expect(await schemaView.getSchemaDataPanelRules("age")).toEqual([]);
    });

    test("@admin check schema view details panel is restored when returning to the tab", async () => {
        await apiCalls.runQuery(GRAPH_NAME, MESSY_GRAPH_QUERY);
        const schemaView = await browser.createNewPage(SchemaView, urls.graphUrl);
        await schemaView.selectGraphByName(GRAPH_NAME);
        await schemaView.clickSchemaTab();
        await schemaView.waitForSchemaTripleCount(EXPECTED_TRIPLES.length);

        await schemaView.selectSchemaElementBySearch("Person");
        expect(await schemaView.getSchemaDataPanelName()).toBe("Person");

        // The graph has no selection of its own, so its panel stays closed.
        await schemaView.clickGraphTab();
        expect(await schemaView.isSchemaDataPanelVisible()).toBe(false);

        await schemaView.clickSchemaTab();
        expect(await schemaView.getSchemaDataPanelName()).toBe("Person");
    });

    test("@admin check schema view keeps its state per graph tab", async () => {
        await apiCalls.runQuery(GRAPH_NAME, MESSY_GRAPH_QUERY);
        const schemaView = await browser.createNewPage(SchemaView, urls.graphUrl);
        await schemaView.selectGraphByName(GRAPH_NAME);
        await schemaView.clickSchemaTab();
        await schemaView.waitForSchemaTripleCount(EXPECTED_TRIPLES.length);
        await schemaView.waitForSchemaToSettle();

        await schemaView.selectSchemaElementBySearch("Person");
        const positions = await schemaView.getSchemaNodePositions();

        // A fresh tab has a schema of its own — here, none at all. The panel of
        // the tab we left may still be mounted for a frame, so poll rather than
        // read once.
        await schemaView.addStripTab();
        await expect.poll(() => schemaView.isSchemaDataPanelVisible()).toBe(false);

        await schemaView.selectStripTab(GRAPH_NAME);
        await schemaView.waitForSchemaTripleCount(EXPECTED_TRIPLES.length);
        expect(await schemaView.getSchemaDataPanelName()).toBe("Person");
        expect(await schemaView.getSchemaNodePositions()).toEqual(positions);
    });
});
