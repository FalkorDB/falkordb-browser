import { expect, test } from "@playwright/test";
import urls from "../config/urls.json";
import BrowserWrapper from "../infra/ui/browserWrapper";
import LoginPage from "../logic/POM/loginPage";
import GraphPage from "../logic/POM/graphPage";
import { getRandomString, urlPath } from "../infra/utils";

// The three masters of the real cluster CI creates (see playwright.yml).
const CLUSTER_NODES = [
  { host: "localhost", port: "6380" },
  { host: "localhost", port: "6381" },
  { host: "localhost", port: "6382" },
];

const ORIGIN = { Origin: new URL(urls.localHost).origin };

// Cluster key slot: CRC16-XMODEM of the key (or its non-empty {hash tag}) mod 16384.
function keySlot(key: string): number {
  const open = key.indexOf("{");
  const close = open === -1 ? -1 : key.indexOf("}", open + 1);
  const hashed = close > open + 1 ? key.slice(open + 1, close) : key;
  let crc = 0;
  for (const byte of Buffer.from(hashed)) {
    crc ^= byte << 8;
    for (let bit = 0; bit < 8; bit += 1) {
      crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
    }
  }
  return crc % 16384;
}

// CLUSTER NODES slot field: space-separated "start-end" ranges or single slots.
function ownsSlot(slots: string, slot: number): boolean {
  return slots.split(" ").some((range) => {
    const [start, end = start] = range.split("-").map(Number);
    return slot >= start && slot <= end;
  });
}

test.describe("Cluster Functionality Tests", () => {
  let browser: BrowserWrapper;

  test.beforeEach(async () => {
    browser = new BrowserWrapper();
  });

  test.afterEach(async () => {
    await browser.closeBrowser();
  });

  test.describe("Connection Management", () => {
    test("@cluster Connect to cluster node via host/port fields", async () => {
      const loginPage = await browser.createNewPage(LoginPage, urls.loginUrl);
      await browser.setPageToFullScreen();

      const node = CLUSTER_NODES[0];
      await loginPage.fillHost(node.host);
      await loginPage.fillPort(node.port);
      await loginPage.clickConnect();
      await loginPage.waitForSuccessfulLogin(urls.graphUrl);

      expect(urlPath(loginPage.getCurrentURL())).toBe(urlPath(urls.graphUrl));
    });

    CLUSTER_NODES.forEach((node, index) => {
      test(`@cluster Connect to individual cluster node ${index + 1} (${
        node.host
      }:${node.port})`, async () => {
        const loginPage = await browser.createNewPage(LoginPage, urls.loginUrl);
        await browser.setPageToFullScreen();

        await loginPage.fillHost(node.host);
        await loginPage.fillPort(node.port);
        await loginPage.clickConnect();
        await loginPage.waitForSuccessfulLogin(urls.graphUrl);

        expect(urlPath(loginPage.getCurrentURL())).toBe(urlPath(urls.graphUrl));
      });
    });

    test("@cluster Test connection with invalid cluster node address", async () => {
      const loginPage = await browser.createNewPage(LoginPage, urls.loginUrl);
      await browser.setPageToFullScreen();

      await loginPage.fillHost("unreachable-host");
      await loginPage.fillPort("9999");
      await loginPage.clickConnect();
      expect(loginPage.getCurrentURL()).toContain("login");
    });
  });

  test.describe("Host and Port Field Validation", () => {
    test("@cluster Host and port fields accept cluster node configurations", async () => {
      const loginPage = await browser.createNewPage(LoginPage, urls.loginUrl);
      await browser.setPageToFullScreen();

      await CLUSTER_NODES.reduce(
        (chain, node) =>
          chain.then(async () => {
            await loginPage.fillHost(node.host);
            await loginPage.fillPort(node.port);
            expect(await loginPage.getHost()).toBe(node.host);
            expect(await loginPage.getPort()).toBe(node.port);
            await loginPage.fillHost("");
            await loginPage.fillPort("");
          }),
        Promise.resolve()
      );

      expect(CLUSTER_NODES.length).toBeGreaterThan(0);
    });

    test("@cluster Form validation prevents submission with incomplete cluster config", async () => {
      const loginPage = await browser.createNewPage(LoginPage, urls.loginUrl);
      await browser.setPageToFullScreen();
      await loginPage.fillHost(CLUSTER_NODES[0].host);
      await loginPage.clickConnect();
      expect(loginPage.getCurrentURL()).toContain("login");
    });
  });

  test.describe("Navigation and Session Management", () => {
    test("@cluster Session persists across page navigation with cluster connections", async () => {
      const loginPage = await browser.createNewPage(LoginPage, urls.loginUrl);
      await browser.setPageToFullScreen();

      await loginPage.fillHost(CLUSTER_NODES[0].host);
      await loginPage.fillPort(CLUSTER_NODES[0].port);
      await loginPage.clickConnect();
      await loginPage.waitForSuccessfulLogin(urls.graphUrl);
      await loginPage.refreshPage();

      await loginPage.clickOnSettingsBtn();
      expect(loginPage.getCurrentURL()).toContain("/settings");

      await loginPage.clickOnGraphsButton();
      expect(loginPage.getCurrentURL()).toContain("/graph");

      await loginPage.refreshPage();
      expect(loginPage.getCurrentURL()).toContain("/graph");
    });

    test("@cluster Logout functionality works with cluster connections", async () => {
      const loginPage = await browser.createNewPage(LoginPage, urls.loginUrl);
      await browser.setPageToFullScreen();

      await loginPage.fillHost(CLUSTER_NODES[0].host);
      await loginPage.fillPort(CLUSTER_NODES[0].port);
      await loginPage.clickConnect();
      await loginPage.waitForSuccessfulLogin(urls.graphUrl);
      await loginPage.refreshPage();
      await loginPage.Logout();
      expect(loginPage.getCurrentURL()).toContain("/login");
    });
  });

  test.describe("Graph Operations with Cluster", () => {
    test("@cluster Graph operations work consistently across cluster", async () => {
      const loginPage = await browser.createNewPage(LoginPage, urls.loginUrl);
      await browser.setPageToFullScreen();

      await loginPage.fillHost(CLUSTER_NODES[0].host);
      await loginPage.fillPort(CLUSTER_NODES[0].port);
      await loginPage.clickConnect();
      await loginPage.waitForSuccessfulLogin(urls.graphUrl);

      const graphPage = await browser.createNewPage(GraphPage, urls.graphUrl);
      const graphName = getRandomString("cluster-test");

      const page = await browser.getPage();
      const deleteGraph = () => page.request.delete(`${urls.api.graphUrl}${encodeURIComponent(graphName)}`, { headers: ORIGIN });
      let deleted = false;

      try {
        await graphPage.addGraph(graphName);
        await graphPage.insertQuery(
          "CREATE (n:Person {name: 'ClusterTest'}) RETURN n"
        );
        await graphPage.clickRunQuery();

        expect(await graphPage.getNodesCount()).toBe("1");
        expect((await deleteGraph()).ok()).toBe(true);
        deleted = true;
      } finally {
        // Soft after a failure: the original error stays reported and a leaked graph is listed too.
        if (!deleted) expect.soft((await deleteGraph()).ok(), `remove graph ${graphName}`).toBe(true);
      }
    });

    test("@cluster Creates, lists and deletes graphs owned by every master", async () => {
      const loginPage = await browser.createNewPage(LoginPage, urls.loginUrl);
      await browser.setPageToFullScreen();
      await loginPage.fillHost(CLUSTER_NODES[0].host);
      await loginPage.fillPort(CLUSTER_NODES[0].port);
      await loginPage.clickConnect();
      await loginPage.waitForSuccessfulLogin(urls.graphUrl);

      const page = await browser.getPage();
      await expect(loginPage.deploymentStatus).toHaveAttribute("aria-label", /^Deployment type: Cluster,/);

      const info = await page.request.get(`${urls.localHost}/api/connection-info`);
      expect(info.ok()).toBe(true);
      const { result } = await info.json() as {
        result: { clusterNodes?: { role: string; slots?: string }[] };
      };
      const masters = (result.clusterNodes ?? []).filter((node) => node.role === "master");
      expect(masters).toHaveLength(CLUSTER_NODES.length);
      const masterSlots = masters.map((master) => master.slots ?? "");
      expect(masterSlots.every(Boolean)).toBe(true);

      // One graph whose key lives on each master, so routing to every node is exercised.
      const base = getRandomString("cluster-owner");
      const graphNames = masterSlots.map((slots) => {
        for (let i = 0; ; i += 1) {
          const name = `${base}-${i}`;
          if (ownsSlot(slots, keySlot(name))) return name;
        }
      });
      const graphUrl = (graphName: string) => `${urls.api.graphUrl}${encodeURIComponent(graphName)}`;
      const created = new Set<string>();
      try {
        // Settle every create before asserting, so the cleanup sees each graph that was made.
        const creates = await Promise.allSettled(graphNames.map(async (graphName) => {
          const response = await page.request.post(graphUrl(graphName), { headers: ORIGIN });
          if (response.ok()) created.add(graphName);
          return response;
        }));
        for (const create of creates) {
          if (create.status === "rejected") throw create.reason;
          expect(create.value.ok(), await create.value.text()).toBe(true);
        }

        const listed = await page.request.get(urls.api.graphUrl);
        expect(listed.ok()).toBe(true);
        expect((await listed.json() as { opts: string[] }).opts).toEqual(expect.arrayContaining(graphNames));
      } finally {
        const deleted = await Promise.all([...created].map((graphName) =>
          page.request.delete(graphUrl(graphName), { headers: ORIGIN })));
        // Soft, so a failed cleanup is listed without replacing the body's error.
        expect.soft(deleted.map((response) => response.ok())).toEqual([...created].map(() => true));
      }

      const remaining = (await (await page.request.get(urls.api.graphUrl)).json() as { opts: string[] }).opts;
      expect(remaining.filter((name) => graphNames.includes(name))).toEqual([]);
    });
  });
});
