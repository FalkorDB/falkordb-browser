import { expect, type Page } from "@playwright/test";
import { test } from "../infra/coverage";
import ApiCalls from "../logic/api/apiCalls";
import LoginPage from "../logic/POM/loginPage";
import GraphPage from "../logic/POM/graphPage";
import HeaderComponent from "../logic/POM/headerComponent";
import ConnectionManagerComponent from "../logic/POM/connectionManagerComponent";
import { getRandomString, initializeLocalStorage, softCleanup } from "../infra/utils";
import urls from "../config/urls.json";
import { user } from "../config/user.json";

// A user who gets into the same browser tab after another one, on the same host and port,
// must start with a clean workspace: never the previous user's tabs or query, and never
// that query run under their own identity (#2425, finding [27]). Saved tabs are keyed
// host:port:username:, and every sign-out ends in a full page load.
const HOST = "localhost";
const PORT = "6379";

test.describe("Workspace isolation between users", () => {
  let api: ApiCalls;
  let alice: string;
  let bob: string;
  let graphName: string;
  let marker: string;

  test.beforeEach(async () => {
    api = new ApiCalls();
    // Unique per test: Playwright runs these in parallel in Chromium and Firefox.
    alice = getRandomString("tabAlice");
    bob = getRandomString("tabBob");
    graphName = getRandomString("tabIsolation");
    marker = `marker_${getRandomString("q").replace(/\W/g, "_")}`;
    await api.createUsers({ username: alice, password: user.password, role: user.ReadWrite });
    await api.createUsers({ username: bob, password: user.password, role: user.ReadWrite });
    await api.addGraph(graphName);
    await api.runQuery(graphName, "CREATE (:Secret {v: 'alice-only'})");
  });

  test.afterEach(async () => {
    await softCleanup(`remove graph ${graphName}`, async () => (await api.removeGraph(graphName, "admin")).status < 400);
    await softCleanup(`remove users ${alice}, ${bob}`, async () =>
      (await api.deleteUsersWithStatus({ users: [{ username: alice }, { username: bob }] }, "admin")).status < 400);
  });

  /** Logs Alice in, runs a query that carries the marker, and records every later request. */
  async function aliceRunsAQuery(page: Page): Promise<{ graph: GraphPage; requests: string[] }> {
    const requests: string[] = [];
    page.on("request", (r) => requests.push(`${r.method()} ${decodeURIComponent(r.url())} ${r.postData() ?? ""}`));
    await page.goto(urls.loginUrl);
    // After login the provider pins the restored connection into the session; let it
    // finish first, or it can land after a later switch and pin Alice again.
    const initialSync = new ConnectionManagerComponent(page).waitForSessionUpdate();
    await new LoginPage(page).connectWithCredentials(alice, user.password, HOST, PORT);
    await page.waitForURL(`${urls.graphUrl}**`);
    await initialSync;
    const graph = new GraphPage(page);
    await graph.selectGraphByName(graphName);
    await graph.insertQuery(`MATCH (n:Secret) RETURN n.v AS ${marker}`);
    await graph.clickRunQuery(false);
    await expect.poll(() => requests.some((r) => r.includes(marker))).toBe(true);
    expect(await graph.getEditorInput()).toContain(marker);
    return { graph, requests };
  }

  /** Bob's workspace shows nothing of Alice's, and nothing ran her query after the switch. */
  async function expectCleanWorkspace(page: Page, graph: GraphPage, requests: string[], since: number) {
    await page.waitForURL(`${urls.graphUrl}**`);
    // Until the session is Bob's, the workspace is still Alice's own.
    const manager = new ConnectionManagerComponent(page);
    await expect.poll(async () => (await (await manager.getSession()).json())?.user?.username).toBe(bob);
    // Tabs are saved only once the restored strip is committed, so this key means the
    // restore is over; then give a wrongly restored tab the time to rebuild and run.
    await expect.poll(() => page.evaluate((key) => localStorage.getItem(key), `${HOST}:${PORT}:${bob}:graph-tabs`)).not.toBeNull();
    await page.waitForLoadState("networkidle");
    expect(await graph.getEditorInput() ?? "").not.toContain(marker);
    expect(requests.slice(since).filter((r) => r.includes(marker))).toEqual([]);
    const keys = await page.evaluate((m) => Object.entries(localStorage)
      .filter(([, value]) => value.includes(m))
      .map(([key]) => key), marker);
    // Alice's own saved query must be there, or the prefix check below proves nothing.
    expect(keys).not.toEqual([]);
    for (const key of keys) expect(key.startsWith(`${HOST}:${PORT}:${alice}:`), key).toBe(true);
  }

  test("@admin the next user after a logout starts with a clean workspace", async ({ browser }) => {
    const context = await browser.newContext({ storageState: { cookies: [], origins: [] } });
    try {
      const page = await context.newPage();
      await page.addInitScript(initializeLocalStorage(HOST, Number(PORT), alice));
      const { graph, requests } = await aliceRunsAQuery(page);

      await new HeaderComponent(page).Logout();
      const since = requests.length;
      await new LoginPage(page).connectWithCredentials(bob, user.password, HOST, PORT);
      await expectCleanWorkspace(page, graph, requests, since);
    } finally {
      await context.close();
    }
  });

  test("@admin switching users in the connection manager starts a clean workspace", async ({ browser }) => {
    const context = await browser.newContext({ storageState: { cookies: [], origins: [] } });
    try {
      const page = await context.newPage();
      await page.addInitScript(initializeLocalStorage(HOST, Number(PORT), alice));
      const { graph, requests } = await aliceRunsAQuery(page);
      const manager = new ConnectionManagerComponent(page);

      let since = requests.length;
      const added = manager.waitForAddConnectionResponse();
      const switched = manager.waitForSessionUpdate();
      await manager.submitAdditionalConnection(bob, user.password, { host: HOST, port: Number(PORT) });
      expect((await added).ok()).toBe(true);
      await switched;
      await expectCleanWorkspace(page, graph, requests, since);

      // Signing Alice out of her connection leaves Bob's, still without her query.
      since = requests.length;
      await manager.openDropdown();
      const aliceConnection = await manager.getConnectionId(alice);
      expect(aliceConnection).toBeTruthy();
      const removed = manager.waitForRemoveConnectionResponse(aliceConnection!);
      await manager.requestRemoval(alice);
      await manager.confirmRemoval();
      expect((await removed).ok()).toBe(true);
      // The list stays open after a removal.
      await expect(manager.connectionForUser(alice)).toHaveCount(0);
      await expect(manager.connectionForUser(bob)).toBeVisible();
      await expectCleanWorkspace(page, graph, requests, since);
    } finally {
      await context.close();
    }
  });
});
