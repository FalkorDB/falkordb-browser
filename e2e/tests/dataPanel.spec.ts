import { expect, test } from "@playwright/test";
import BrowserWrapper from "../infra/ui/browserWrapper";
import ApiCalls from "../logic/api/apiCalls";
import DataPanel from "../logic/POM/dataPanelComponent";
import urls from "../config/urls.json";
import {
  CREATE_NODE_QUERY,
  CREATE_QUERY,
  CREATE_TWO_NODES_QUERY,
  getRandomString,
} from "../infra/utils";
import { FETCH_FIRST_TEN_NODES } from "../config/constants";
import { getPropertyUrl } from "../../lib/graphUrls";

// Matches the editor's property writes, which carry the key as a query value
// (see getPropertyUrl): /api/graph/<graph>/<id>/property?propertyKey=<key>.
const isPropertyWrite = (graphName: string, key: string) => (url: URL) => {
  const prefix = `/api/graph/${encodeURIComponent(graphName)}/`;
  return url.pathname.startsWith(prefix)
    && /^[^/]+\/property$/.test(url.pathname.slice(prefix.length))
    && url.searchParams.get("propertyKey") === key;
};

test.describe("Data panel Tests", () => {
  let browser: BrowserWrapper;
  let apicalls: ApiCalls;

  // Tests using afterEach for graph cleanup set this; others remove their graphs inline.
  let graphToRemove: string | undefined;

  test.beforeEach(async () => {
    browser = new BrowserWrapper();
    apicalls = new ApiCalls();
    graphToRemove = undefined;
  });

  test.afterEach(async () => {
    // Close first: a live graph page polls graph info, and that poll
    // re-creates a graph deleted out from under it.
    await browser.closeBrowser();

    if (graphToRemove) {
      const { message } = await apicalls.removeGraph(graphToRemove, "admin");
      if (!message.includes("deleted")) {
        throw new Error(`Failed to remove ${graphToRemove}: ${message}`);
      }
    }
  });

  test(`@readwrite Validate modifying node attributes header via UI and validate via API`, async () => {
    const graphName = getRandomString("datapanel");
    await apicalls.addGraph(graphName);
    await apicalls.runQuery(
      graphName,
      'CREATE (:Person {name: "Alice"}), (:Person {name: "Bob"})'
    );
    const graph = await browser.createNewPage(DataPanel, urls.graphUrl);
    await browser.setPageToFullScreen();
    await graph.selectGraphByName(graphName);
    await graph.insertQuery(FETCH_FIRST_TEN_NODES);
    await graph.clickRunQuery();
    await graph.searchElementInCanvas("Bob");
    await graph.addLabel("attributetest", true);
    await graph.closeDataPanel();
    const response = await apicalls.runQuery(
      graphName,
      FETCH_FIRST_TEN_NODES ?? ""
    );
    const labels = response.data.map((item) => item.n.labels);
    expect(labels.flat()).toContain("attributetest");
    await apicalls.removeGraph(graphName);
  });

  test(`@readwrite Validate modifying node attributes header via API and validate via UI`, async () => {
    const graphName = getRandomString("datapanel");
    await apicalls.addGraph(graphName);
    await apicalls.runQuery(
      graphName,
      'CREATE (:Person {name: "Alice"}), (:Person {name: "Bob"})'
    );
    await apicalls.runQuery(
      graphName,
      'MATCH (n {name: "Alice"}) SET n:TestHeader REMOVE n:Person'
    );
    const graph = await browser.createNewPage(DataPanel, urls.graphUrl);
    await browser.setPageToFullScreen();
    await graph.selectGraphByName(graphName);
    await graph.insertQuery("MATCH (n) RETURN n Limit 10");
    await graph.clickRunQuery();
    await graph.searchElementInCanvas("Alice");
    expect(await graph.getLabel("TestHeader")).toBe("TestHeader");
    await apicalls.removeGraph(graphName);
  });

  test(`@readwrite Validate adding new attribute for node via ui and validation via API`, async () => {
    const graphName = getRandomString("datapanel");
    await apicalls.addGraph(graphName);
    await apicalls.runQuery(
      graphName,
      'CREATE (:Person {name: "Alice"}), (:Person {name: "Bob"})'
    );
    const graph = await browser.createNewPage(DataPanel, urls.graphUrl);
    await browser.setPageToFullScreen();
    await graph.selectGraphByName(graphName);
    await graph.insertQuery(FETCH_FIRST_TEN_NODES);
    await graph.clickRunQuery();
    await graph.searchElementInCanvas("Alice");
    await graph.addAttribute("age", "30", "integer");
    const response = await apicalls.runQuery(
      graphName,
      FETCH_FIRST_TEN_NODES ?? ""
    );
    const person = response.data.find(
      (item) => "age" in item.n.properties
    );
    expect(person?.n.properties.age).toBe(30);
    await apicalls.removeGraph(graphName);
  });

  test(`@readwrite Rejects duplicate attribute after trimming the key without overwriting existing value`, async () => {
    const graphName = getRandomString("duplicateattribute");
    await apicalls.addGraph(graphName);
    graphToRemove = graphName;
    await apicalls.runQuery(
      graphName,
      'CREATE (:Person {name: "Alice"})'
    );
    const graph = await browser.createNewPage(DataPanel, urls.graphUrl);
    await browser.setPageToFullScreen();
    await graph.selectGraphByName(graphName);
    await graph.insertQuery(FETCH_FIRST_TEN_NODES);
    await graph.clickRunQuery();
    await graph.searchElementInCanvas("Alice");

    await graph.clickDataPanelAddAttribute();
    await graph.fillDataPanelAddAttributeKey(" name ");
    await graph.fillDataPanelAddAttributeValue("Bob");
    const page = await browser.getPage();
    const propertyWrites: string[] = [];
    const matchesProperty = (url: URL) =>
      isPropertyWrite(graphName, "name")(url) || isPropertyWrite(graphName, " name ")(url);
    page.on("request", (request) => {
      if (request.method() === "POST" && matchesProperty(new URL(request.url()))) {
        propertyWrites.push(request.url());
      }
    });

    await graph.clickDataPanelAddAttributeConfirm();

    await expect(graph.errorDescription).toHaveText("An attribute with this key already exists");

    const response = await apicalls.runQuery(
      graphName,
      FETCH_FIRST_TEN_NODES ?? ""
    );
    expect(response.data[0]?.n.properties.name).toBe("Alice");
    expect(propertyWrites).toEqual([]);
  });

  test(`@readwrite Validate adding new boolean attribute for node via ui and validation via API`, async () => {
    const graphName = getRandomString("datapanel");
    await apicalls.addGraph(graphName);
    await apicalls.runQuery(
      graphName,
      'CREATE (:Person {name: "Alice"}), (:Person {name: "Bob"})'
    );
    const graph = await browser.createNewPage(DataPanel, urls.graphUrl);
    await browser.setPageToFullScreen();
    await graph.selectGraphByName(graphName);
    await graph.insertQuery(FETCH_FIRST_TEN_NODES);
    await graph.clickRunQuery();
    await graph.searchElementInCanvas("Alice");
    await graph.addAttribute("isLocal", true, "boolean");
    const response = await apicalls.runQuery(
      graphName,
      FETCH_FIRST_TEN_NODES ?? ""
    );
    const person = response.data.find(
      (item) => "isLocal" in item.n.properties
    );
    expect(person?.n.properties.isLocal).toBe(true);
    await apicalls.removeGraph(graphName);
  });

  test(`@readwrite Validate adding new attribute for node via API and validation via UI`, async () => {
    const graphName = getRandomString("datapanel");
    await apicalls.addGraph(graphName);
    await apicalls.runQuery(
      graphName,
      'CREATE (a:Person {name: "Alice", age: 30}), (b:Person {name: "Bob"})'
    );
    const graph = await browser.createNewPage(DataPanel, urls.graphUrl);
    await browser.setPageToFullScreen();
    await graph.selectGraphByName(graphName);
    await graph.insertQuery(FETCH_FIRST_TEN_NODES);
    await graph.clickRunQuery();
    await graph.searchElementInCanvas("Alice");
    expect(await graph.getAttributeValueByName("30")).toContain("30");
    await apicalls.removeGraph(graphName);
  });

  test(`@readwrite Validate remove attribute for node via ui and validation via API`, async () => {
    const graphName = getRandomString("datapanel");
    await apicalls.addGraph(graphName);
    await apicalls.runQuery(
      graphName,
      'CREATE (a:Person {name: "Alice", age: 30}), (b:Person {name: "Bob"})'
    );
    const graph = await browser.createNewPage(DataPanel, urls.graphUrl);
    await browser.setPageToFullScreen();
    await graph.selectGraphByName(graphName);
    await graph.insertQuery(FETCH_FIRST_TEN_NODES);
    await graph.clickRunQuery();
    await graph.searchElementInCanvas("Alice");
    await graph.removeAttribute("age");
    const response = await apicalls.runQuery(
      graphName,
      FETCH_FIRST_TEN_NODES ?? ""
    );
    const person = response.data.find(
      (item) => "age" in item.n.properties
    );
    expect(person?.n.properties.age).toBeUndefined();
    await apicalls.removeGraph(graphName);
  });

  test(`@readwrite Validate remove attribute for node via API and validation via UI`, async () => {
    const graphName = getRandomString("datapanel");
    await apicalls.addGraph(graphName);
    await apicalls.runQuery(
      graphName,
      'CREATE (a:Person {name: "Alice", age: 30}), (b:Person {name: "Bob"})'
    );
    await apicalls.runQuery(
      graphName,
      'MATCH (a:Person {name: "Alice"}) REMOVE a.age'
    );
    const graph = await browser.createNewPage(DataPanel, urls.graphUrl);
    await browser.setPageToFullScreen();
    await graph.selectGraphByName(graphName);
    await graph.insertQuery(FETCH_FIRST_TEN_NODES);
    await graph.clickRunQuery();
    await graph.searchElementInCanvas("Alice");
    expect(await graph.isAttributeValueByNameVisible("age")).toBe(false);
    await apicalls.removeGraph(graphName);
  });

  test(`@readwrite Validate modify attribute for node via ui and validation via API`, async () => {
    const graphName = getRandomString("datapanel");
    await apicalls.addGraph(graphName);
    await apicalls.runQuery(
      graphName,
      'CREATE (a:Person {name: "Alice", age: 30}), (b:Person {name: "Bob"})'
    );
    const graph = await browser.createNewPage(DataPanel, urls.graphUrl);
    await browser.setPageToFullScreen();
    await graph.selectGraphByName(graphName);
    await graph.insertQuery(FETCH_FIRST_TEN_NODES);
    await graph.clickRunQuery();
    await graph.searchElementInCanvas("Alice");
    await graph.setAttribute("age", "70", "integer");
    const response = await apicalls.runQuery(
      graphName,
      FETCH_FIRST_TEN_NODES ?? ""
    );
    const person = response.data.find(
      (item) => "age" in item.n.properties
    );
    expect(person?.n.properties.age).toBe(70);
    await apicalls.removeGraph(graphName);
  });

  test("@admin property mutations preserve legacy URLs, read-only protection and reject empty keys", async ({ request }) => {
    const graphName = getRandomString("propertyApi");
    const protectedKeys = ["_NEXTSEP_name/part", "a?b"];
    const initial = { [protectedKeys[0]]: 2, [protectedKeys[1]]: 3 };
    await apicalls.addGraph(graphName);
    try {
      const result = await apicalls.runQuery(graphName, `CREATE (n {legacy: 1, \`${protectedKeys[0]}\`: 2, \`${protectedKeys[1]}\`: 3}) RETURN ID(n) AS id`);
      const id = Number(result.data[0].id);
      const legacyUrl = `${urls.api.graphUrl}${encodeURIComponent(graphName)}/${id}/legacy`;
      const headers = { Origin: new URL(urls.localHost).origin };
      const readProperties = async () => (await apicalls.runQuery(graphName, "MATCH (n) RETURN n")).data[0].n.properties;
      const updated = await request.post(legacyUrl, { headers, data: { type: true, value: 7, valueType: "integer" } });
      expect(updated.ok(), await updated.text()).toBe(true);
      expect(await readProperties()).toEqual({ legacy: 7, ...initial });
      const removed = await request.delete(legacyUrl, { headers, data: { type: true } });
      expect(removed.ok(), await removed.text()).toBe(true);
      expect(await readProperties()).toEqual(initial);
      // A "?" in the key used to cut off the readOnly flag before keys were encoded (#2205).
      for (const key of protectedKeys) {
        const protectedUrl = new URL(getPropertyUrl(graphName, id, key, true), urls.localHost).toString();
        const blockedUpdate = await request.post(protectedUrl, { headers, data: { type: true, value: 9, valueType: "integer" } });
        const blockedDelete = await request.delete(protectedUrl, { headers, data: { type: true } });
        expect(blockedUpdate.status()).toBe(403);
        expect(blockedDelete.status()).toBe(403);
      }
      const emptyKeyUrl = new URL(getPropertyUrl(graphName, id, ""), urls.localHost).toString();
      const emptyUpdate = await request.post(emptyKeyUrl, { headers, data: { type: true, value: 9, valueType: "integer" } });
      const emptyDelete = await request.delete(emptyKeyUrl, { headers, data: { type: true } });
      expect(emptyUpdate.status()).toBe(400);
      expect(await emptyUpdate.json()).toEqual({ message: "Property key must not be empty" });
      expect(emptyDelete.status()).toBe(400);
      expect(await readProperties()).toEqual(initial);
    } finally {
      await apicalls.removeGraph(graphName);
    }
  });

  for (const [key, isNode] of [["a?b", false], ["_NEXTSEP_name/part", false], ["_NEXTSEP_name/part", true]] as const) {
    test(`@admin editing and deleting ${isNode ? "node" : "relationship"} property "${key}" targets the exact key`, async () => {
      // Two UI mutations, each followed by a poll of up to 10s, can exceed the 40s project timeout.
      test.setTimeout(60_000);
      const graphName = getRandomString(isNode ? "nodeProperty" : "relationshipProperty");
      await apicalls.addGraph(graphName);
      try {
        const properties = `{\`${key}\`: 1, a: 2, \`name/part\`: 3}`;
        await apicalls.runQuery(graphName, isNode
          ? `CREATE (n:Person ${properties}) SET n.name = 'Alice'`
          : `CREATE (:Person {name: 'Alice'})-[:KNOWS ${properties}]->(:Person {name: 'Bob'})`);
        const graph = await browser.createNewPage(DataPanel, urls.graphUrl);
        await browser.setPageToFullScreen();
        await graph.selectGraphByName(graphName);
        await graph.insertQuery(isNode ? "MATCH (n) RETURN n" : "MATCH (a)-[r:KNOWS]->(b) RETURN a, r, b");
        await graph.clickRunQuery();
        await graph.waitForCanvasAnimationToEnd();
        if (isNode) {
          await graph.searchElementInCanvas("Alice");
        } else {
          await graph.clickCenterControl();
          await graph.waitForScaleToStabilize();
          const links = await graph.getLinksScreenPositions();
          expect(links).toHaveLength(1);
          await graph.clickCanvasElement(links[0].midX, links[0].midY);
        }
        const readProperties = async () => {
          const response = await apicalls.runQuery(graphName, isNode ? "MATCH (n) RETURN n AS element" : "MATCH ()-[r:KNOWS]->() RETURN r AS element");
          return response.data[0].element.properties;
        };
        const neighbours = { a: 2, "name/part": 3, ...(isNode ? { name: "Alice" } : {}) };
        await graph.setAttribute(key, "70", "integer");
        await expect.poll(readProperties, { timeout: 10000 }).toEqual({ [key]: 70, ...neighbours });
        await graph.removeAttribute(key);
        await expect.poll(readProperties, { timeout: 10000 }).toEqual(neighbours);
      } finally {
        await browser.closeBrowser();
        await apicalls.removeGraph(graphName);
      }
    });
  }

  for (const key of ["a?b", "c#d", "e/f", "g%h"]) {
    const readNodeProperties = async (graphName: string) => (await apicalls.runQuery(graphName, FETCH_FIRST_TEN_NODES)).data[0].n.properties;

    test(`@readwrite Validate modifying attribute with reserved URL character key "${key}" updates that key only`, async () => {
      const graphName = getRandomString("datapanel");
      await apicalls.addGraph(graphName);
      try {
        await apicalls.runQuery(
          graphName,
          `CREATE (:Person {name: "Alice", \`${key}\`: 1, a: 2, c: 3, e: 4, g: 5})`
        );
        const graph = await browser.createNewPage(DataPanel, urls.graphUrl);
        await browser.setPageToFullScreen();
        await graph.selectGraphByName(graphName);
        await graph.insertQuery(FETCH_FIRST_TEN_NODES);
        await graph.clickRunQuery();
        await graph.searchElementInCanvas("Alice");
        await graph.setAttribute(key, "70", "integer");
        // The UI save is async, so poll until it lands before checking the other keys.
        await expect.poll(() => readNodeProperties(graphName), { timeout: 10000 })
          .toEqual({ name: "Alice", [key]: 70, a: 2, c: 3, e: 4, g: 5 });
      } finally {
        await apicalls.removeGraph(graphName);
      }
    });

    test(`@readwrite Validate removing attribute with reserved URL character key "${key}" removes that key only`, async () => {
      const graphName = getRandomString("datapanel");
      await apicalls.addGraph(graphName);
      try {
        await apicalls.runQuery(
          graphName,
          `CREATE (:Person {name: "Alice", \`${key}\`: 1, a: 2, c: 3, e: 4, g: 5})`
        );
        const graph = await browser.createNewPage(DataPanel, urls.graphUrl);
        await browser.setPageToFullScreen();
        await graph.selectGraphByName(graphName);
        await graph.insertQuery(FETCH_FIRST_TEN_NODES);
        await graph.clickRunQuery();
        await graph.searchElementInCanvas("Alice");
        await graph.removeAttribute(key);
        // The UI save is async, so poll until it lands before checking the other keys.
        await expect.poll(() => readNodeProperties(graphName), { timeout: 10000 })
          .toEqual({ name: "Alice", a: 2, c: 3, e: 4, g: 5 });
      } finally {
        await apicalls.removeGraph(graphName);
      }
    });
  }

  test(`@readwrite Validate modify attribute for node via API and validation via UI`, async () => {
    const graphName = getRandomString("datapanel");
    await apicalls.addGraph(graphName);
    await apicalls.runQuery(
      graphName,
      'CREATE (a:Person {name: "Alice", age: 30}), (b:Person {name: "Bob"})'
    );
    await apicalls.runQuery(
      graphName,
      'MATCH (a:Person {name: "Alice"}) SET a.age = 35'
    );
    const graph = await browser.createNewPage(DataPanel, urls.graphUrl);
    await browser.setPageToFullScreen();
    await graph.selectGraphByName(graphName);
    await graph.insertQuery(FETCH_FIRST_TEN_NODES);
    await graph.clickRunQuery();
    await graph.searchElementInCanvas("Alice");
    expect(await graph.getAttributeValueByName("35")).toContain("35");
    await apicalls.removeGraph(graphName);
  });

  test("@readwrite cancelling a property edit leaves the displayed and stored value unchanged", async () => {
    const graphName = getRandomString("propertyCancel");
    await apicalls.addGraph(graphName);
    graphToRemove = graphName;
    await apicalls.runQuery(graphName, "CREATE (:Person {name: 'edit-target', age: 30})");
    const graph = await browser.createNewPage(DataPanel, urls.graphUrl);
    await browser.setPageToFullScreen();
    const page = await browser.getPage();
    await graph.selectGraphByName(graphName);
    await graph.insertQuery(FETCH_FIRST_TEN_NODES);
    await graph.clickRunQuery();
    await graph.searchElementInCanvas("edit-target");
    let writes = 0;
    await page.route(isPropertyWrite(graphName, "age"), async (route) => {
      writes += 1;
      await route.continue();
    });
    await graph.hoverDataPanelAttribute("age");
    await graph.clickDataPanelSetAttribute();
    await graph.fillDataPanelSetAttributeValue("99");
    await graph.clickDataPanelSetAttributeCancel();
    expect(await graph.isNotEditingAttribute()).toBe(true);
    expect(await graph.getAttributeValueByName("30")).toBe("30");
    expect(await graph.isAttributeValueByNameVisible("99")).toBe(false);
    const result = await apicalls.runQuery(graphName, "MATCH (n:Person) RETURN n.age AS age");
    expect(Number(result.data[0].age)).toBe(30);
    expect(writes).toBe(0);
  });

  test("@readwrite rejected property edits preserve the old value and support retry", async () => {
    const graphName = getRandomString("propertyRetry");
    await apicalls.addGraph(graphName);
    graphToRemove = graphName;
    await apicalls.runQuery(graphName, "CREATE (:Person {name: 'retry-target', age: 30})");
    const graph = await browser.createNewPage(DataPanel, urls.graphUrl);
    await browser.setPageToFullScreen();
    const page = await browser.getPage();
    await graph.selectGraphByName(graphName);
    await graph.insertQuery(FETCH_FIRST_TEN_NODES);
    await graph.clickRunQuery();
    await graph.searchElementInCanvas("retry-target");
    let attempts = 0;
    await page.route(isPropertyWrite(graphName, "age"), async (route) => {
      attempts += 1;
      if (attempts === 1) {
        await route.fulfill({ status: 400, json: { message: "Invalid value: age update rejected" } });
      } else {
        await route.continue();
      }
    });
    await graph.hoverDataPanelAttribute("age");
    await graph.clickDataPanelSetAttribute();
    await graph.fillDataPanelSetAttributeValue("31");
    await graph.clickDataPanelSetAttributeConfirm();
    expect(await graph.getErrorToastText()).toContain("Invalid value: age update rejected");
    expect(await graph.isEditingAttribute()).toBe(true);
    expect(await graph.getDataPanelSetAttributeValue()).toBe("31");
    // The mock keeps the write from the backend, so what can regress is the
    // panel adopting the rejected value; its value cell is keyed by the value.
    expect(await graph.isAttributeValueByNameVisible("30")).toBe(true);
    expect(await graph.isAttributeValueByNameVisible("31")).toBe(false);
    await graph.clickDataPanelSetAttributeConfirm();
    expect(await graph.isNotEditingAttribute()).toBe(true);
    expect(await graph.getAttributeValueByName("31")).toBe("31");
    const saved = await apicalls.runQuery(graphName, "MATCH (n:Person) RETURN n.age AS age");
    expect(Number(saved.data[0].age)).toBe(31);
    expect(attempts).toBe(2);
  });

  test(`@readwrite Validate delete node via ui and validation via API`, async () => {
    const graphName = getRandomString("datapanel");
    await apicalls.addGraph(graphName);
    await apicalls.runQuery(
      graphName,
      'CREATE (a:Person {name: "Alice", age: 30}), (b:Person {name: "Bob"})'
    );
    const graph = await browser.createNewPage(DataPanel, urls.graphUrl);
    await browser.setPageToFullScreen();
    await graph.selectGraphByName(graphName);
    await graph.insertQuery(FETCH_FIRST_TEN_NODES);
    await graph.clickRunQuery();
    await graph.searchElementInCanvas("Alice");
    await graph.deleteElementByName("Alice");
    const response = await apicalls.runQuery(
      graphName,
      FETCH_FIRST_TEN_NODES ?? ""
    );
    expect(response.data.length).toBe(1);
    await apicalls.removeGraph(graphName);
  });

  test(`@readwrite Validate delete node via API and validation via UI`, async () => {
    const graphName = getRandomString("datapanel");
    await apicalls.addGraph(graphName);
    await apicalls.runQuery(
      graphName,
      'CREATE (a:Person {name: "Alice", age: 30}), (b:Person {name: "Bob"})'
    );
    await apicalls.runQuery(
      graphName,
      'MATCH (b:Person {name: "Alice"}) DELETE b'
    );
    const graph = await browser.createNewPage(DataPanel, urls.graphUrl);
    await browser.setPageToFullScreen();
    await graph.selectGraphByName(graphName);
    await graph.insertQuery(FETCH_FIRST_TEN_NODES);
    await graph.clickRunQuery();
    const nodes = await graph.getNodesCount();
    expect(parseInt(nodes ?? "0", 10)).toBe(1);
    await apicalls.removeGraph(graphName);
  });

  test("@readwrite validate selecting node opens data panel", async () => {
    const graphName = getRandomString("DataPanel");
    await apicalls.addGraph(graphName);
    const dataPanel = await browser.createNewPage(DataPanel, urls.graphUrl);
    await dataPanel.selectGraphByName(graphName);
    await dataPanel.insertQuery(CREATE_NODE_QUERY);
    await dataPanel.clickRunQuery();
    await dataPanel.searchElementInCanvas("a");
    expect(await dataPanel.isVisibleDataPanel()).toBe(true);
    await apicalls.removeGraph(graphName);
  });

  test("@readwrite validate pressing x closes data panel", async () => {
    const graphName = getRandomString("DataPanel");
    await apicalls.addGraph(graphName);
    const dataPanel = await browser.createNewPage(DataPanel, urls.graphUrl);
    await dataPanel.selectGraphByName(graphName);
    await dataPanel.insertQuery(CREATE_NODE_QUERY);
    await dataPanel.clickRunQuery();
    await dataPanel.searchElementInCanvas("a");
    await dataPanel.closeDataPanel();
    expect(await dataPanel.isVisibleDataPanel()).toBe(false);
    await apicalls.removeGraph(graphName);
  });

  test("@readwrite validate adding node label updates canvas labels", async () => {
    const graphName = getRandomString("DataPanel");
    await apicalls.addGraph(graphName);
    const dataPanel = await browser.createNewPage(DataPanel, urls.graphUrl);
    await dataPanel.selectGraphByName(graphName);
    await dataPanel.insertQuery(CREATE_NODE_QUERY);
    await dataPanel.clickRunQuery();
    await dataPanel.searchElementInCanvas("a");
    await dataPanel.addLabel("test", true);
    await dataPanel.closeDataPanel();
    expect(
      await dataPanel.isVisibleLabelsButtonByName("Labels", "test")
    ).toBe(true);
    await apicalls.removeGraph(graphName);
  });

  test("@readwrite validate removing node label updates canvas lables", async () => {
    const graphName = getRandomString("DataPanel");
    await apicalls.addGraph(graphName);
    const dataPanel = await browser.createNewPage(DataPanel, urls.graphUrl);
    await dataPanel.selectGraphByName(graphName);
    await dataPanel.insertQuery(CREATE_NODE_QUERY);
    await dataPanel.clickRunQuery();
    await dataPanel.searchElementInCanvas("a");
    await dataPanel.addLabel("test", true);
    await dataPanel.removeLabel("person1");
    await dataPanel.closeDataPanel();
    expect(
      await dataPanel.isVisibleLabelsButtonByName("Labels", "test")
    ).toBe(true);
    await apicalls.removeGraph(graphName);
  });

  test("@readwrite validate removing node label updates data panel lables", async () => {
    const graphName = getRandomString("DataPanel");
    await apicalls.addGraph(graphName);
    const dataPanel = await browser.createNewPage(DataPanel, urls.graphUrl);
    await dataPanel.selectGraphByName(graphName);
    await dataPanel.insertQuery(CREATE_NODE_QUERY);
    await dataPanel.clickRunQuery();
    await dataPanel.searchElementInCanvas("a");
    await dataPanel.addLabel("test");
    await dataPanel.removeLabel("person1");
    expect(await dataPanel.isVisibleLabel("person1")).toBe(false);
    await apicalls.removeGraph(graphName);
  });

  test("@readwrite validate adding node attribute update attribute count", async () => {
    const graphName = getRandomString("DataPanel");
    await apicalls.addGraph(graphName);
    const dataPanel = await browser.createNewPage(DataPanel, urls.graphUrl);
    await dataPanel.selectGraphByName(graphName);
    await dataPanel.insertQuery(CREATE_NODE_QUERY);
    await dataPanel.clickRunQuery();
    await dataPanel.searchElementInCanvas("a");
    const initialCount = await dataPanel.getContentDataPanelAttributesCount();
    await dataPanel.addAttribute("test", "test", "string");
    const newCount = await dataPanel.getContentDataPanelAttributesCount();
    expect(newCount).toBe(initialCount + 1);
    await apicalls.removeGraph(graphName);
  });

  test("@readwrite validate removing node attribute updates attribute count", async () => {
    const graphName = getRandomString("DataPanel");
    await apicalls.addGraph(graphName);
    const dataPanel = await browser.createNewPage(DataPanel, urls.graphUrl);
    await browser.setPageToFullScreen();
    await dataPanel.selectGraphByName(graphName);
    await dataPanel.insertQuery(CREATE_NODE_QUERY);
    await dataPanel.clickRunQuery();
    await dataPanel.searchElementInCanvas("a");
    await dataPanel.addAttribute("testname", "testvalue", "string");
    const initialCount = await dataPanel.getContentDataPanelAttributesCount();
    await dataPanel.removeAttribute("testname");
    const newCount = await dataPanel.getContentDataPanelAttributesCount();
    expect(newCount).toBe(initialCount - 1);
    await apicalls.removeGraph(graphName);
  });

  test("@readwrite validate deleting node closes data panel", async () => {
    const graphName = getRandomString("DataPanel");
    await apicalls.addGraph(graphName);
    const dataPanel = await browser.createNewPage(DataPanel, urls.graphUrl);
    await dataPanel.selectGraphByName(graphName);
    await dataPanel.insertQuery(CREATE_TWO_NODES_QUERY);
    await dataPanel.clickRunQuery();
    await dataPanel.searchElementInCanvas("a");
    await dataPanel.deleteElementByName("a");
    expect(await dataPanel.isVisibleDataPanel()).toBe(false);
    await apicalls.removeGraph(graphName);
  });

  test(`@readwrite validate undo functionally after modifying node attributes update correctly`, async () => {
    const graphName = getRandomString("graph");
    await apicalls.addGraph(graphName);
    const graph = await browser.createNewPage(DataPanel, urls.graphUrl);
    await browser.setPageToFullScreen();
    await graph.selectGraphByName(graphName);
    await graph.insertQuery(
      'CREATE (a:person1 {id: "1"}), (b:person2 {id: "2"}) RETURN a, b'
    );
    await graph.clickRunQuery();
    await graph.searchElementInCanvas("1");
    const valueAttribute = await graph.getAttributeValue("id");
    await graph.setAttribute("id", "10", "integer");
    await graph.clickUnDoButtonInToast();
    // Undo only queues the write; the panel is not repainted until it returns.
    await expect.poll(() => graph.getAttributeValue("id")).toBe(valueAttribute);
    await apicalls.removeGraph(graphName);
  });

  test(`@readwrite validate adding attribute updates attributes count in data panel`, async () => {
    const graphName = getRandomString("graph");
    await apicalls.addGraph(graphName);
    const graph = await browser.createNewPage(DataPanel, urls.graphUrl);
    await browser.setPageToFullScreen();
    await graph.selectGraphByName(graphName);
    await graph.insertQuery(
      'CREATE (a:person1 {id: "1"}), (b:person2 {id: "2"}) RETURN a, b'
    );
    await graph.clickRunQuery();
    await graph.searchElementInCanvas("1");
    await graph.addAttribute("name", "Naseem", "string");
    expect(await graph.getContentDataPanelAttributesCount()).toBe(2);
    await apicalls.removeGraph(graphName);
  });

  test(`@readwrite validate removing attribute updates attributes count in data panel`, async () => {
    const graphName = getRandomString("graph");
    await apicalls.addGraph(graphName);
    const graph = await browser.createNewPage(DataPanel, urls.graphUrl);
    await browser.setPageToFullScreen();
    await graph.selectGraphByName(graphName);
    await graph.insertQuery(
      'CREATE (a:Person {id: "1", name: "Alice"}) RETURN a'
    );
    await graph.clickRunQuery();
    await graph.searchElementInCanvas("Alice");
    await graph.removeAttribute("name");
    expect(await graph.getContentDataPanelAttributesCount()).toBe(1);
    await apicalls.removeGraph(graphName);
  });

  test(`@readwrite validate modifying attribute via UI and verify via API`, async () => {
    const graphName = getRandomString("graph");
    await apicalls.addGraph(graphName);
    const graph = await browser.createNewPage(DataPanel, urls.graphUrl);
    await browser.setPageToFullScreen();
    await graph.selectGraphByName(graphName);
    await graph.insertQuery(
      'CREATE (a:person1 {id: "1"}), (b:person2 {id: "2"}) RETURN a, b'
    );
    await graph.clickRunQuery();
    await graph.searchElementInCanvas("1");
    await graph.setAttribute("id", "10", "integer");
    const response = await apicalls.runQuery(graphName, "match (n) return n");
    expect(response.data.length).toBeGreaterThan(1);
    expect(response.data[1].n.properties.id).toBe(10);
    await apicalls.removeGraph(graphName);
  });

  test(`@readwrite validate deleting attribute via UI and verify via API`, async () => {
    const graphName = getRandomString("graph");
    await apicalls.addGraph(graphName);
    const graph = await browser.createNewPage(DataPanel, urls.graphUrl);
    await browser.setPageToFullScreen();
    await graph.selectGraphByName(graphName);
    await graph.insertQuery(
      'CREATE (a:Person {id: "1", name: "Alice"}) RETURN a'
    );
    await graph.clickRunQuery();
    await graph.searchElementInCanvas("Alice");
    await graph.removeAttribute("name");
    const response = await apicalls.runQuery(graphName, "match (n) return n");
    expect(response.data[0].n.properties).not.toHaveProperty("name");
    await apicalls.removeGraph(graphName);
  });

  test(`@readwrite validate undo functionally after deleting attribute update correctly`, async () => {
    const graphName = getRandomString("graph");
    await apicalls.addGraph(graphName);
    const graph = await browser.createNewPage(DataPanel, urls.graphUrl);
    await browser.setPageToFullScreen();
    await graph.selectGraphByName(graphName);
    await graph.insertQuery(
      'CREATE (a:Person {id: "1", name: "Alice"}) RETURN a'
    );
    await graph.clickRunQuery();
    await graph.searchElementInCanvas("Alice");
    await graph.removeAttribute("name");
    await graph.clickUnDoButtonInToast();
    // Undo only queues the write; the panel is not repainted until it returns.
    await expect.poll(() => graph.getContentDataPanelAttributesCount()).toBe(2);
    await apicalls.removeGraph(graphName);
  });

  test(`@readwrite Attempting to add existing label name for a node display error`, async () => {
    const graphName = getRandomString("graph");
    await apicalls.addGraph(graphName);
    const graph = await browser.createNewPage(DataPanel, urls.graphUrl);
    await browser.setPageToFullScreen();
    await graph.selectGraphByName(graphName);
    await graph.insertQuery(
      'CREATE (a:Person {id: "1", name: "Alice"}) RETURN a'
    );
    await graph.clickRunQuery();
    await graph.searchElementInCanvas("Alice");
    await graph.addLabel("Person");
    expect(await graph.getNotificationErrorToast()).toBeTruthy();
    await apicalls.removeGraph(graphName);
  });

  test(`@readwrite add node label via API and validate label exists via UI`, async () => {
    const graphName = getRandomString("graph");
    await apicalls.addGraph(graphName);
    await apicalls.runQuery(graphName, CREATE_QUERY);
    await apicalls.addGraphNodeLabel(graphName, "0", { label: "artist" });

    const graph = await browser.createNewPage(DataPanel, urls.graphUrl);
    await browser.setPageToFullScreen();
    await graph.selectGraphByName(graphName);
    await graph.insertQuery("match (n) return n");
    await graph.clickRunQuery();
    expect(
      await graph.isVisibleLabelsButtonByName("Labels", "artist")
    ).toBeTruthy();
    await apicalls.removeGraph(graphName);
  });

  test(`@readwrite delete node label via API and validate label doesn't exists via UI`, async () => {
    const graphName = getRandomString("graph");
    await apicalls.addGraph(graphName);
    const graph = await browser.createNewPage(DataPanel, urls.graphUrl);
    await browser.setPageToFullScreen();
    await graph.selectGraphByName(graphName);
    await graph.insertQuery(CREATE_NODE_QUERY);
    await graph.clickRunQuery(false);
    await apicalls.deleteGraphNodeLabel(graphName, "0", { label: "Employee" });
    await graph.refreshPage();
    await graph.selectGraphByName(graphName);
    await graph.insertQuery("match (n) return n");
    await graph.clickRunQuery(false);
    expect(
      await graph.isVisibleLabelsButtonByName("Labels", "Employee")
    ).toBeFalsy();
    await apicalls.removeGraph(graphName);
  });

  test(`@readwrite delete node via API and validate node count via UI`, async () => {
    const graphName = getRandomString("graph");
    await apicalls.addGraph(graphName);
    await apicalls.runQuery(graphName, CREATE_TWO_NODES_QUERY);
    const idRes = await apicalls.runQuery(
      graphName,
      'MATCH (n {name: "a"}) RETURN ID(n) AS id LIMIT 1'
    );
    const nodeId = idRes?.data?.[0]?.id ?? idRes?.data?.[0]?.n?.identity ?? "0";
    await apicalls.deleteGraphNode(graphName, String(nodeId), { type: true });
    const graph = await browser.createNewPage(DataPanel, urls.graphUrl);
    await browser.setPageToFullScreen();
    await graph.selectGraphByName(graphName);
    await graph.insertQuery("match (n) return n");
    await graph.clickRunQuery();
    const nodesCount = await graph.getNodesCount();
    expect(parseInt(nodesCount ?? "0", 10)).toBe(1);
    await apicalls.removeGraph(graphName);
  });

  test(`@readwrite add node via API and validate node count via UI`, async () => {
    const graphName = getRandomString("graph");
    await apicalls.addGraph(graphName);
    await apicalls.runQuery(graphName, CREATE_QUERY);
    const graph = await browser.createNewPage(DataPanel, urls.graphUrl);
    await browser.setPageToFullScreen();
    await graph.selectGraphByName(graphName);
    await graph.insertQuery("match (n) return n");
    await graph.clickRunQuery(false);
    const nodesCount = await graph.getNodesCount();
    expect(parseInt(nodesCount ?? "0", 10)).toBe(2);
    await apicalls.removeGraph(graphName);
  });

  // The mobile sheets close one another because they all cover the same region.
  // Desktop has the room to show them at once, so opening one leaves the rest.
  test(`@readwrite Validate selecting a node keeps the chat and graph info open`, async () => {
    const graphName = getRandomString("datapanel");
    await apicalls.addGraph(graphName);
    await apicalls.runQuery(
      graphName,
      'CREATE (:Person {name: "Alice"}), (:Person {name: "Bob"})'
    );
    const graph = await browser.createNewPage(DataPanel, urls.graphUrl);
    await browser.setPageToFullScreen();
    await graph.selectGraphByName(graphName);
    await graph.insertQuery(FETCH_FIRST_TEN_NODES);
    await graph.clickRunQuery();

    const page = await browser.getPage();
    await page.getByTestId("chatToggleButton").click();
    await expect(page.getByTestId("chatPanel")).toBeVisible();
    await expect(page.getByTestId("graphInfoPanel")).toBeVisible();

    await graph.searchElementInCanvas("Bob");
    expect(await graph.isVisibleDataPanel()).toBe(true);
    await expect(page.getByTestId("chatPanel")).toBeVisible();
    await expect(page.getByTestId("graphInfoPanel")).toBeVisible();

    await apicalls.removeGraph(graphName);
  });

  // A phone has no hover, so there the pencil is always out and the value cell
  // is left alone to scroll the row. Desktop keeps the shortcut: clicking the
  // value is how most edits start.
  test(`@readwrite Validate clicking an attribute value starts an edit`, async () => {
    const graphName = getRandomString("datapanel");
    await apicalls.addGraph(graphName);
    await apicalls.runQuery(graphName, 'CREATE (:Person {name: "Alice"})');
    const graph = await browser.createNewPage(DataPanel, urls.graphUrl);
    await browser.setPageToFullScreen();
    await graph.selectGraphByName(graphName);
    await graph.insertQuery(FETCH_FIRST_TEN_NODES);
    await graph.clickRunQuery();
    await graph.searchElementInCanvas("Alice");

    await graph.clickDataPanelValueSetAttribute();
    expect(await graph.isEditingAttribute()).toBe(true);

    await graph.clickDataPanelSetAttributeCancel();
    await apicalls.removeGraph(graphName);
  });

  test("@admin Enter saves a property edit and Escape abandons one", async () => {
    const graphName = getRandomString("propertyKeys");
    await apicalls.addGraph(graphName);
    graphToRemove = graphName;
    await apicalls.runQuery(graphName, "CREATE (:Person {name: 'keyboard-target', age: 30})");
    const graph = await browser.createNewPage(DataPanel, urls.graphUrl);
    await browser.setPageToFullScreen();
    await graph.selectGraphByName(graphName);
    await graph.insertQuery(FETCH_FIRST_TEN_NODES);
    await graph.clickRunQuery();
    await graph.searchElementInCanvas("keyboard-target");

    await graph.hoverDataPanelAttribute("age");
    await graph.clickDataPanelSetAttribute();
    await graph.fillDataPanelSetAttributeValue("31");
    await graph.pressInDataPanelSetAttributeValue("Enter");
    expect(await graph.isNotEditingAttribute()).toBe(true);
    expect(await graph.getAttributeValueByName("31")).toBe("31");
    const saved = await apicalls.runQuery(graphName, "MATCH (n:Person) RETURN n.age AS age");
    expect(Number(saved.data[0].age)).toBe(31);

    await graph.hoverDataPanelAttribute("age");
    await graph.clickDataPanelSetAttribute();
    await graph.fillDataPanelSetAttributeValue("99");
    await graph.pressInDataPanelSetAttributeValue("Escape");
    expect(await graph.isNotEditingAttribute()).toBe(true);
    // Escape stops at the editor rather than also closing the panel
    expect(await graph.isVisibleDataPanel()).toBe(true);
    expect(await graph.getAttributeValueByName("31")).toBe("31");
    expect(await graph.isAttributeValueByNameVisible("99")).toBe(false);
    const kept = await apicalls.runQuery(graphName, "MATCH (n:Person) RETURN n.age AS age");
    expect(Number(kept.data[0].age)).toBe(31);
  });

  test("@admin adding an attribute from the keyboard refuses empty fields, saves on Enter and discards on Escape", async () => {
    const graphName = getRandomString("propertyAddKeys");
    await apicalls.addGraph(graphName);
    graphToRemove = graphName;
    await apicalls.runQuery(graphName, "CREATE (:Person {name: 'add-keyboard-target'})");
    const graph = await browser.createNewPage(DataPanel, urls.graphUrl);
    await browser.setPageToFullScreen();
    await graph.selectGraphByName(graphName);
    await graph.insertQuery(FETCH_FIRST_TEN_NODES);
    await graph.clickRunQuery();
    await graph.searchElementInCanvas("add-keyboard-target");

    await graph.clickDataPanelAddAttribute();
    await graph.pressInDataPanelAddAttributeKey("Enter");
    expect(await graph.getErrorToastText()).toContain("Please fill in both fields");
    expect(await graph.isAddingAttribute()).toBe(true);

    await graph.fillDataPanelAddAttributeKey("city");
    await graph.fillDataPanelAddAttributeValue("Haifa");
    await graph.pressInDataPanelAddAttributeValue("Enter");
    expect(await graph.isNotAddingAttribute()).toBe(true);
    expect(await graph.getAttributeValueByName("Haifa")).toBe("Haifa");

    await graph.clickDataPanelAddAttribute();
    await graph.fillDataPanelAddAttributeKey("discarded");
    await graph.fillDataPanelAddAttributeValue("never saved");
    await graph.pressInDataPanelAddAttributeKey("Escape");
    expect(await graph.isNotAddingAttribute()).toBe(true);
    expect(await graph.isVisibleDataPanel()).toBe(true);
    expect(await graph.isAttributeValueByNameVisible("never saved")).toBe(false);

    const result = await apicalls.runQuery(graphName, "MATCH (n:Person) RETURN n.city AS city, n.discarded AS discarded");
    expect(result.data[0].city).toBe("Haifa");
    expect(result.data[0].discarded).toBeNull();
  });

  test("@admin a value that does not fit the chosen type is refused until it is corrected", async () => {
    const graphName = getRandomString("propertyType");
    await apicalls.addGraph(graphName);
    graphToRemove = graphName;
    await apicalls.runQuery(graphName, "CREATE (:Person {name: 'type-target'})");
    const graph = await browser.createNewPage(DataPanel, urls.graphUrl);
    await browser.setPageToFullScreen();
    await graph.selectGraphByName(graphName);
    await graph.insertQuery(FETCH_FIRST_TEN_NODES);
    await graph.clickRunQuery();
    await graph.searchElementInCanvas("type-target");

    await graph.clickDataPanelAddAttribute();
    await graph.fillDataPanelAddAttributeKey("score");
    await graph.selectDataPanelValueType("integer");
    await graph.fillDataPanelAddAttributeValue("1.5");
    await graph.clickDataPanelAddAttributeConfirm();
    expect(await graph.getErrorToastText()).toContain("Value has to be a whole number");
    expect(await graph.isAddingAttribute()).toBe(true);
    const refused = await apicalls.runQuery(graphName, "MATCH (n:Person) RETURN n.score AS score");
    expect(refused.data[0].score).toBeNull();

    await graph.fillDataPanelAddAttributeValue("2");
    await graph.clickDataPanelAddAttributeConfirm();
    expect(await graph.isNotAddingAttribute()).toBe(true);
    const saved = await apicalls.runQuery(graphName, "MATCH (n:Person) RETURN n.score AS score, typeOf(n.score) AS type");
    expect(Number(saved.data[0].score)).toBe(2);
    expect(saved.data[0].type).toBe("Integer");
  });

  test("@admin a value longer than three lines is clamped and expands with Show more", async () => {
    const graphName = getRandomString("propertyLong");
    await apicalls.addGraph(graphName);
    graphToRemove = graphName;
    const longValue = Array.from({ length: 300 }, (_, i) => `word${i}`).join(" ");
    await apicalls.runQuery(graphName, `CREATE (:Note {name: 'long-target', body: '${longValue}'})`);
    const graph = await browser.createNewPage(DataPanel, urls.graphUrl);
    await browser.setPageToFullScreen();
    await graph.selectGraphByName(graphName);
    await graph.insertQuery(FETCH_FIRST_TEN_NODES);
    await graph.clickRunQuery();
    await graph.searchElementInCanvas("long-target");

    await expect(graph.dataPanelValueToggle).toHaveText("Show more");
    const clamped = await graph.getAttributeValueHeight(longValue);

    await graph.clickDataPanelValueToggle();
    await expect(graph.dataPanelValueToggle).toHaveText("Show less");
    await expect.poll(() => graph.getAttributeValueHeight(longValue)).toBeGreaterThan(clamped * 2);

    // The toggle is a keyboard control too
    await graph.pressDataPanelValueToggle("Enter");
    await expect(graph.dataPanelValueToggle).toHaveText("Show more");
    await expect.poll(() => graph.getAttributeValueHeight(longValue)).toBe(clamped);
  });
});