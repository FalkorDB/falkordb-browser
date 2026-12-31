import type { Page } from "@playwright/test";
import type { Session, SessionConnection } from "next-auth";
import urls from "../config/urls.json";
import { expect, test } from "../infra/coverage";
import BrowserWrapper from "../infra/ui/browserWrapper";
import { readOwnedTutorialGraphs } from "../infra/tutorialGraphs";
import TutorialPanel from "../logic/POM/tutorialPanelComponent";
import ApiCalls from "../logic/api/apiCalls";
import { delay, getQueryRequestParam, getRandomString, initializeLocalStorage } from "../infra/utils";
import { parseTutorialDemoOwnership, tutorialDemoOwnershipKey } from "../../lib/tutorialDemoGraphs";
import { createTab, forStorage, TABS_STORAGE_KEY } from "../../lib/graphTabs";
import { GRAPH_OFFLOAD_VERSION_THRESHOLD } from "../../app/utils";

async function mockTutorialConnectionSwitches(page: Page) {
    const sessionResponse = await page.request.get(`${urls.localHost}/api/auth/session`);
    const connectionsResponse = await page.request.get(`${urls.localHost}/api/connections`);
    expect(sessionResponse.ok()).toBe(true);
    expect(connectionsResponse.ok()).toBe(true);
    const session = await sessionResponse.json() as Session;
    const { connections } = await connectionsResponse.json() as { connections: SessionConnection[] };
    const first = connections[0];
    if (!first) throw new Error("Tutorial switch fixture needs an authenticated connection");
    const second = { ...first, id: getRandomString("tutorial-connection"), host: "tutorial-secondary.invalid" };
    let active = first;
    let synced!: () => void;
    const sessionSynced = new Promise<void>(resolve => { synced = resolve; });
    await page.route("**/api/**", route => {
        const headers = route.request().headers();
        const url = new URL(route.request().url());
        if (url.searchParams.get("connectionId") === second.id) url.searchParams.set("connectionId", first.id);
        return route.continue({
            url: url.toString(),
            headers: headers["x-connection-id"] === second.id ? { ...headers, "x-connection-id": first.id } : headers,
        });
    });
    await page.route("**/api/connections", route => route.fulfill({ json: { connections: [first, second] } }));
    await page.route("**/api/auth/csrf", route => route.fulfill({ json: { csrfToken: "tutorial-test-csrf" } }));
    await page.route("**/api/auth/session", async route => {
        let accepted: boolean | undefined;
        if (route.request().method() === "POST") {
            const body = route.request().postDataJSON() as { data?: { activeConnectionId?: string } };
            const requested = body.data?.activeConnectionId;
            if (requested) active = requested === second.id ? second : first;
            accepted = requested === active.id;
        }
        await route.fulfill({ json: {
            ...session,
            activeConnectionId: active.id,
            connectionUpdateAccepted: accepted,
            user: { ...session.user, host: active.host, port: active.port },
        } });
        if (route.request().method() === "POST") synced();
    });
    await page.addInitScript(id => {
        localStorage.setItem("lastActiveConnectionId", id);
    }, first.id);
    return {
        first,
        second,
        switchTo: async (connection: SessionConnection, duringSetup = false) => {
            await sessionSynced;
            await page.evaluate(() => new Promise<void>(resolve => {
                requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
            }));
            const trigger = page.getByTestId("connections-dropdown-trigger");
            if (duringSetup) await trigger.dispatchEvent("pointerdown", { button: 0, ctrlKey: false });
            else await trigger.click();
            const item = page.getByTestId(`connection-item-${connection.id}`);
            if (duringSetup) await item.dispatchEvent("click");
            else await item.click();
            if (duringSetup) await trigger.dispatchEvent("pointerdown", { button: 0, ctrlKey: false });
            else await trigger.click();
            await expect(page.getByTestId(`connection-item-${connection.id}`).locator("svg.text-primary")).toBeVisible();
            await page.keyboard.press("Escape");
        },
    };
}

// Attempts every graph, accepts only the deleted or already-missing responses, and fails the test softly so a
// cleanup problem never replaces the error that made the test fail.
async function removeTutorialGraphs(apiCall: ApiCalls, names: Iterable<string>) {
    const graphs = [...names];
    const results = await Promise.allSettled(graphs.map(name => apiCall.removeGraph(name, "admin")));
    const failures = results.flatMap((result, index) => {
        if (result.status === "rejected") return [`${graphs[index]}: ${String(result.reason)}`];
        return /deleted|empty key/.test(result.value.message) ? [] : [`${graphs[index]}: ${result.value.message}`];
    });
    expect.soft(failures, "tutorial graphs that could not be removed").toEqual([]);
}

/*
 * Full tutorial walkthrough test.
 *
 * Walks through every tutorial step from the first to the last, interacting
 * with each step that requires user action (advanceOn).  After the tutorial
 * finishes, verifies that the demo graphs have been cleaned up and the user's
 * original graphs are restored.
 */

test.describe("Tutorial", () => {
    // Keep the walkthroughs sequential within each project; each tour creates
    // unique demo graphs so separate browser projects do not share graph names.
    test.describe.configure({ mode: "default" });

    let browser: BrowserWrapper;
    let apiCall: ApiCalls;
    const userGraph = getRandomString("tutorialTest");

    test.beforeEach(async () => {
        browser = new BrowserWrapper();
        apiCall = new ApiCalls();
    });

    test.afterEach(async () => {
        let ownedTutorialGraphs: string[] = [];
        let teardownError: unknown;
        try {
            if (browser.getContext()?.pages().some(page => !page.isClosed())) {
                ownedTutorialGraphs = await readOwnedTutorialGraphs(await browser.getPage());
            }
        } catch (error) {
            teardownError = error;
        }

        // Close before cleanup: a live graph page polls graph info and can
        // recreate a graph deleted out from under it. Always close, even if the
        // ownership record is malformed.
        try {
            await browser.closeBrowser();
        } catch (error) {
            teardownError ??= error;
        }

        for (const graph of ownedTutorialGraphs) {
            try {
                const { message } = await apiCall.removeGraph(graph, "admin");
                if (!message.includes("deleted") && !message.includes("empty key")) {
                    throw new Error(`Failed to remove owned tutorial graph ${graph}: ${message}`);
                }
            } catch (error) {
                teardownError ??= error;
            }
        }

        try {
            const { message } = await apiCall.removeGraph(userGraph, "admin");
            if (!message.includes("deleted") && !message.includes("empty key")) {
                throw new Error(`Failed to remove ${userGraph}: ${message}`);
            }
        } catch (error) {
            teardownError ??= error;
        }
        if (teardownError) {
            if (test.info().status === test.info().expectedStatus) throw teardownError;
            console.error("Tutorial teardown failed after the original test failure", teardownError);
        }
    });

    test("@readwrite the built-in Read-Write role can start the tutorial", async () => {
        const tutorial = await browser.createNewPage(TutorialPanel);
        const page = await browser.getPage();
        const sessionResponse = await page.request.get(`${urls.localHost}/api/auth/session`);
        expect(sessionResponse.ok()).toBe(true);
        const session = await sessionResponse.json() as Session;
        expect(session.user.role).toBe("Read-Write");
        await page.addInitScript(() => localStorage.setItem("tutorial", "true"));

        const graphNames = new Set<string>();
        page.on("request", request => {
            const match = new URL(request.url()).pathname.match(/^\/api\/graph\/(tutorial-social-(?:demo|test)-[a-zA-Z0-9-]+)$/);
            if (match) graphNames.add(match[1]);
        });
        const graphResults = ["demo", "test"].map(kind => page.waitForResponse(response =>
            response.request().method() === "POST"
            && new URL(response.url()).pathname.startsWith(`/api/graph/tutorial-social-${kind}-`)));
        try {
            const [responses] = await Promise.all([Promise.all(graphResults), page.goto(urls.graphUrl)]);
            for (const response of responses) {
                expect(response.ok()).toBe(true);
                expect(await response.text()).toContain("event: result");
            }
            await expect(tutorial.stepHeading).toHaveText("Welcome to FalkorDB Browser");
            expect(graphNames.size).toBe(2);
        } finally {
            await browser.closeBrowser();
            await removeTutorialGraphs(apiCall, graphNames);
        }
    });

    test("@admin read-only sessions do not start or replay the tutorial", async ({ page }) => {
        test.setTimeout(60_000);
        await page.addInitScript(() => {
            localStorage.removeItem("tutorial");
            localStorage.setItem("whatsNewSeen", "v9999.0.0");
        });
        await page.route("**/api/auth/session", async route => {
            const response = await route.fetch();
            const session = await response.json() as Session;
            await route.fulfill({ response, json: { ...session, user: { ...session.user, role: "Read-Only" } } });
        });
        const demoRequests: string[] = [];
        page.on("request", request => {
            if (request.url().includes("/api/graph/tutorial-social-")) demoRequests.push(request.url());
        });
        const ownershipKeys = () => page.evaluate(() =>
            Object.keys(localStorage).filter(key => key.includes("tutorialDemoGraphOwnership:")));

        await page.goto(urls.graphUrl);
        await expect(page.getByTestId("selectGraph")).toBeVisible({ timeout: 30000 });
        await expect(page.getByTestId("tutorialSpotlight")).toHaveCount(0);
        expect(await ownershipKeys()).toEqual([]);
        await page.reload();
        await expect(page.getByTestId("selectGraph")).toBeVisible({ timeout: 30000 });
        await expect(page.getByTestId("tutorialSpotlight")).toHaveCount(0);
        await page.getByTestId("settings").click();
        await page.getByTestId("settingsTabBrowser").click();
        await page.getByTestId("replayTutorial").click();
        await expect(page.getByTestId("toast-description").filter({ hasText: "The tutorial requires permission to create demo graphs." })).toBeVisible();
        expect(await ownershipKeys()).toEqual([]);
        expect(demoRequests).toEqual([]);
    });

    test("@admin tutorial query example can be copied and reports clipboard errors", async () => {
        const tutorial = await browser.createNewPage(TutorialPanel);
        const page = await browser.getPage();
        await page.addInitScript(() => {
            localStorage.setItem("tutorial", "true");
            Object.defineProperty(navigator, "clipboard", {
                configurable: true,
                value: {
                    writeText: async (text: string) => {
                        if (sessionStorage.getItem("rejectTutorialCopy")) throw new Error("Clipboard unavailable");
                        sessionStorage.setItem("copiedTutorialCode", text);
                    },
                },
            });
        });
        await page.goto(urls.graphUrl);
        await expect(tutorial.stepHeading).toHaveText("Welcome to FalkorDB Browser");
        await tutorial.selectTrack(2);
        await expect(tutorial.stepHeading).toHaveText("Query Editor");
        await tutorial.codeCopyButton.click();
        await expect(tutorial.toast).toContainText("Code copied to clipboard!");
        expect(await page.evaluate(() => sessionStorage.getItem("copiedTutorialCode")))
            .toBe("MATCH p=()-[r:KNOWS]-() WHERE r.since > 2018 RETURN p");

        await page.evaluate(() => sessionStorage.setItem("rejectTutorialCopy", "true"));
        await tutorial.codeCopyButton.click();
        await expect(tutorial.errorToast).toContainText("Failed to copy code");
        await tutorial.skip();
    });

    test("@admin re-opening the tutorial does not duplicate the demo data", async () => {
        test.setTimeout(120_000);

        await apiCall.addGraph(userGraph);
        const tutorial = await browser.createNewPage(TutorialPanel);
        const page = await browser.getPage();
        await browser.setPageToFullScreen();
        await page.addInitScript(() => {
            // Keep the refreshInterval polls off the accelerated 60s heartbeat cadence (see the Web Locks test below).
            localStorage.setItem("refreshInterval", "30");
            const nativeInterval = window.setInterval.bind(window);
            Object.defineProperty(window, "setInterval", {
                value: (handler: TimerHandler, timeout?: number, ...args: unknown[]) =>
                    nativeInterval(handler, timeout === 60000 ? 1000 : timeout, ...args),
            });
        });
        const graphList = (url: URL) => /^\/api\/graph\/?$/.test(url.pathname);
        await page.route(graphList, route => route.fulfill({ json: { opts: [userGraph] } }));
        await page.goto(urls.graphUrl);
        await expect.poll(() => new URL(page.url()).searchParams.get("graph")).toBe(userGraph);
        await page.unroute(graphList);

        const demoNames: string[] = [];
        const countPeople = async () => {
            const page = await browser.getPage();
            const { ownerId, records } = await page.evaluate(() => {
                const ownerId = sessionStorage.getItem("tutorialDemoOwnerId");
                if (!ownerId) throw new Error("Tutorial graph owner ID was not recorded");

                const suffix = `tutorialDemoGraphOwnership:${ownerId}`;
                const records = Object.keys(localStorage)
                    .filter(key => key.endsWith(suffix))
                    .map(key => ({ key, stored: localStorage.getItem(key) }))
                    .filter((record): record is { key: string; stored: string } => record.stored !== null);
                return { ownerId, records };
            });
            const suffix = tutorialDemoOwnershipKey(ownerId);
            const demoGraph = records
                .filter(record => record.key.endsWith(suffix))
                .flatMap(record => {
                    const scope = record.key.slice(0, -suffix.length);
                    if (!scope) throw new Error("Tutorial graph ownership has no connection scope");
                    return parseTutorialDemoOwnership(record.stored, scope, ownerId).names;
                })
                .find(name => name.startsWith("tutorial-social-demo-"));
            if (!demoGraph) throw new Error("Tutorial demo graph was not recorded");
            demoNames.push(demoGraph);
            const result = await apiCall.runQuery(
                demoGraph,
                "MATCH (n:Person) RETURN count(n) AS cnt"
            );
            const cnt = result.data[0]?.cnt ?? result.data[0]?.["count(n)"];
            return Number(cnt);
        };

        try {
            await tutorial.changeLocalStorage("true");
            // Sole-graph auto-selection adds share parameters. A refresh there
            // deliberately defers the tutorial, so start from a regular visit.
            await browser.navigateTo(urls.graphUrl);
            await tutorial.waitForStep("Welcome to FalkorDB Browser");
            expect(await countPeople()).toBe(9);
            const heartbeat = () => page.evaluate(() => {
                const ownerId = sessionStorage.getItem("tutorialDemoOwnerId");
                const key = Object.keys(localStorage).find(key => key.endsWith(`tutorialDemoGraphOwnership:${ownerId}`));
                const stored = key ? localStorage.getItem(key) : null;
                const timestamp: unknown = stored ? JSON.parse(stored).lastActiveAt : undefined;
                if (typeof timestamp !== "number") throw new Error("Active tutorial ownership has no heartbeat");
                return timestamp;
            });
            const previousHeartbeat = await heartbeat();
            await expect.poll(heartbeat).toBeGreaterThan(previousHeartbeat);

            // Leaving mid-tutorial skips the cleanup, and the tutorial re-opens by
            // itself on the next load and loads the demo data again — which used to
            // stack another copy of the dataset on top of the old one (#2087).
            await tutorial.refreshPage();
            await tutorial.waitForStep("Welcome to FalkorDB Browser");
            expect(await countPeople()).toBe(9);
            expect(demoNames[1]).not.toBe(demoNames[0]);
            expect((await apiCall.getGraphs()).opts).not.toContain(demoNames[0]);
        } finally {
            if (await (await browser.getPage()).getByTestId("skipTutorial").isVisible()) await tutorial.skip();
        }
    });

    for (const [webLocks, ownRecord, failedCleanup] of [[true, false, false], [false, false, false], [true, true, false], [false, false, true], [false, true, true]]) {
        test(`@admin app startup reclaims recorded abandoned tutorials only (Web Locks ${webLocks}, own record ${ownRecord}, failed cleanup ${failedCleanup})`, async () => {
            test.setTimeout(90_000);
            const suffix = getRandomString("owner").replaceAll("_", "-");
            const orphanOwner = `abandoned-${suffix}`;
            const orphan = `tutorial-social-demo-${suffix}`;
            const userNamedLikeDemo = `tutorial-social-test-user-${suffix}`;
            const recent = `tutorial-social-test-recent-${suffix}`;
            const recentOwner = `recent-${suffix}`;
            for (const name of [orphan, userNamedLikeDemo, recent]) {
                await apiCall.runQuery(name, "CREATE (:Mine {keep: true})");
            }
            try {
                await browser.createNewPage(TutorialPanel);
                const page = await browser.getPage();
                if (webLocks) {
                    const context = browser.getContext();
                    if (!context) throw new Error("Tutorial test context was not created");
                    const activeOwner = await context.newPage();
                    await activeOwner.goto(`${urls.localHost}/api/auth/providers`);
                    await activeOwner.evaluate(async ownerId => new Promise<void>(resolve => {
                        void navigator.locks.request(`falkordb-browser:tutorialDemoOwner:${ownerId}`, () => {
                            resolve();
                            return new Promise<void>(() => {});
                        });
                    }), recentOwner);
                }
                await page.addInitScript(({ orphanOwnerId, orphanName, recentOwnerId, recentName, locks, own }) => {
                    if (!locks) Object.defineProperty(navigator, "locks", { value: undefined, configurable: true });
                    const scope = "localhost:6379:default:";
                    if (localStorage.getItem("tutorial") === null) localStorage.setItem("tutorial", "false");
                    if (own) sessionStorage.setItem("tutorialDemoOwnerId", orphanOwnerId);
                    localStorage.setItem(`${scope}tutorialDemoGraphOwnership:${orphanOwnerId}`, JSON.stringify({
                        scope, ownerId: orphanOwnerId, names: [orphanName], pendingNames: [], lastActiveAt: Date.now() - 25 * 60 * 60 * 1000,
                    }));
                    localStorage.setItem(`${scope}tutorialDemoGraphOwnership:${recentOwnerId}`, JSON.stringify({
                        scope, ownerId: recentOwnerId, names: [recentName], pendingNames: [], lastActiveAt: locks ? Date.now() - 25 * 60 * 60 * 1000 : Date.now(),
                    }));
                }, { orphanOwnerId: orphanOwner, orphanName: orphan, recentOwnerId: recentOwner, recentName: recent, locks: webLocks, own: ownRecord });
                const cleanupUrl = `**/api/graph/${orphan}`;
                if (failedCleanup) {
                    await page.route(cleanupUrl, route => route.request().method() === "DELETE"
                        ? route.fulfill({ status: 503, json: { message: "Simulated tutorial cleanup failure" } })
                        : route.continue());
                }
                await page.goto(urls.graphUrl);
                if (ownRecord && !webLocks) await page.reload();
                if (failedCleanup) {
                    await expect(page.getByText("Tutorial cleanup failed", { exact: true })).toBeVisible({ timeout: 30000 });
                    expect((await apiCall.getGraphs()).opts).toContain(orphan);
                    const lastActiveAt = await page.evaluate(ownerId => {
                        const key = Object.keys(localStorage).find(name => name.endsWith(`tutorialDemoGraphOwnership:${ownerId}`));
                        if (!key) throw new Error("Failed cleanup lost its ownership record");
                        const timestamp: unknown = JSON.parse(localStorage.getItem(key)!).lastActiveAt;
                        if (typeof timestamp !== "number") throw new Error("Failed cleanup lost its ownership timestamp");
                        return timestamp;
                    }, orphanOwner);
                    expect(lastActiveAt).toBeLessThan(Date.now() - 24 * 60 * 60 * 1000);
                    await page.evaluate(() => localStorage.setItem("tutorial", "true"));
                    await page.reload();
                    const tutorial = new TutorialPanel(page);
                    await tutorial.waitForStep("Welcome to FalkorDB Browser");
                    expect((await apiCall.getGraphs()).opts).toContain(orphan);
                    await tutorial.skip();
                    await page.unroute(cleanupUrl);
                    await page.reload();
                }
                await expect.poll(async () => (await apiCall.getGraphs()).opts, { timeout: 30_000 }).not.toContain(orphan);
                const { opts } = await apiCall.getGraphs();
                expect(opts).toContain(userNamedLikeDemo);
                expect(opts).toContain(recent);
                const result = await apiCall.runQuery(userNamedLikeDemo, "MATCH (n:Mine {keep: true}) RETURN count(n) AS c");
                expect(Number(result.data[0].c)).toBe(1);
                await expect(page.getByTestId("tutorialSpotlight")).toHaveCount(0);
            } finally {
                await browser.closeBrowser();
                const { opts } = await apiCall.getGraphs();
                for (const name of [orphan, userNamedLikeDemo, recent]) {
                    if (opts.includes(name)) {
                        const { message } = await apiCall.removeGraph(name, "admin");
                        expect(message).toMatch(/deleted|empty key/);
                    }
                }
            }
        });
    }

    for (const suppressedBy of ["mobile", "share link"]) {
        test(`@admin a ${suppressedBy} visit reclaims completed samples owned by this tab`, async () => {
            test.setTimeout(60_000);
            const suffix = getRandomString("suppressed").replaceAll("_", "-");
            const ownerId = `owner-${suffix}`;
            const name = `tutorial-social-demo-${suffix}`;
            const scope = "localhost:6379:default:";
            const ownershipKey = `${scope}${tutorialDemoOwnershipKey(ownerId)}`;
            await apiCall.runQuery(name, "CREATE (:Mine)");
            if (suppressedBy === "share link") await apiCall.runQuery(userGraph, "CREATE (:Mine)");
            const page = await browser.createNewPage(TutorialPanel).then(() => browser.getPage());
            if (suppressedBy === "mobile") await page.setViewportSize({ width: 900, height: 900 });
            await page.addInitScript(({ ownerId, name, scope, ownershipKey }) => {
                sessionStorage.setItem("tutorialDemoOwnerId", ownerId);
                localStorage.setItem("tutorial", "true");
                localStorage.setItem(ownershipKey, JSON.stringify({
                    scope, ownerId, names: [name], pendingNames: [], lastActiveAt: Date.now(),
                }));
            }, { ownerId, name, scope, ownershipKey });
            try {
                await page.goto(suppressedBy === "mobile" ? urls.graphUrl : `${urls.graphUrl}?graph=${userGraph}&query=RETURN%201`);
                await expect.poll(() => page.evaluate(key => localStorage.getItem(key), ownershipKey), { timeout: 30000 }).toBeNull();
                expect((await apiCall.getGraphs()).opts).not.toContain(name);
                await expect(page.getByTestId("tutorialSpotlight")).toHaveCount(0);
            } finally {
                await browser.closeBrowser();
                const { message } = await apiCall.removeGraph(name, "admin");
                expect(message).toMatch(/deleted|empty key/);
            }
        });
    }

    test("@admin returning during an unfinished recovery runs a fresh owner sweep", async () => {
        test.setTimeout(60_000);
        await apiCall.runQuery(userGraph, "CREATE (:Mine)");
        await browser.createNewPage(TutorialPanel);
        const page = await browser.getPage();
        const connections = await mockTutorialConnectionSwitches(page);
        const suffix = getRandomString("inflight").replaceAll("_", "-");
        const names = [`tutorial-social-demo-${suffix}`, `tutorial-social-test-${suffix}`];
        const scope = `${connections.first.host}:${connections.first.port}:${connections.first.username || "default"}:`;
        const deleted = new Set<string>();
        const deletions: string[] = [];
        let release!: () => void;
        const gate = new Promise<void>(resolve => { release = resolve; });
        const routes: Promise<void>[] = [];
        await page.route(url => url.pathname === "/api/graph", route => route.fulfill({ json: {
            opts: route.request().headers()["x-connection-id"] === connections.second.id ? [userGraph] : [userGraph, ...names.filter(name => !deleted.has(name))],
        } }));
        await page.route(url => names.some(name => url.pathname === `/api/graph/${name}`), route => {
            const name = decodeURIComponent(new URL(route.request().url()).pathname.split("/")[3]);
            if (route.request().method() !== "DELETE") return route.fulfill({ status: 400, json: { message: "Recovery must finish first" } });
            deletions.push(name);
            const pending = (async () => {
                if (name === names[0]) await gate;
                deleted.add(name);
                await route.fulfill({ json: { message: `${name} graph deleted` } });
            })();
            routes.push(pending);
            return pending;
        });
        await page.addInitScript(({ scope, name, suffix }) => {
            localStorage.setItem("tutorial", "false");
            localStorage.setItem(`${scope}tutorialDemoGraphOwnership:first-${suffix}`, JSON.stringify({
                scope, ownerId: `first-${suffix}`, names: [name], pendingNames: [], lastActiveAt: 1,
            }));
        }, { scope, name: names[0], suffix });
        try {
            await page.goto(urls.graphUrl);
            await expect.poll(() => deletions.length).toBe(1);
            await connections.switchTo(connections.second);
            await expect(page.getByTestId("selectGraph")).toBeEnabled({ timeout: 15000 });
            await page.evaluate(({ scope, name, suffix }) => {
                localStorage.setItem(`${scope}tutorialDemoGraphOwnership:second-${suffix}`, JSON.stringify({
                    scope, ownerId: `second-${suffix}`, names: [name], pendingNames: [], lastActiveAt: 1,
                }));
            }, { scope, name: names[1], suffix });
            await connections.switchTo(connections.first);
            await expect(page.getByTestId("selectGraph")).toBeDisabled();
            release();
            await expect.poll(() => deletions.includes(names[1]), { timeout: 15000 }).toBe(true);
            await expect(page.getByTestId("selectGraph")).toBeEnabled({ timeout: 15000 });
            await expect.poll(() => page.evaluate(scope =>
                Object.keys(localStorage).filter(key => key.startsWith(`${scope}tutorialDemoGraphOwnership:`)).length, scope)).toBe(0);
        } finally {
            release();
            await Promise.all(routes);
        }
    });

    test("@admin tutorial canvas forwards wheel zoom without advancing", async () => {
        const tutorial = await browser.createNewPage(TutorialPanel);
        const page = await browser.getPage();
        await page.addInitScript(() => localStorage.setItem("tutorial", "true"));
        await page.goto(urls.graphUrl);
        await tutorial.waitForStep("Welcome to FalkorDB Browser");
        await tutorial.selectTrack(2);
        await tutorial.waitForStep("Query Editor");
        await tutorial.waitForTargetOverlay();
        await tutorial.clickTutorialTarget('[data-testid="editorRun"]');
        await tutorial.waitForStep("Graph Visualization");
        await tutorial.waitForCanvasAnimationToEnd();
        const before = (await tutorial.getCanvasScaling()).scaleX;
        await tutorial.scrollTutorialCanvas(-200);
        await expect.poll(async () => (await tutorial.getCanvasScaling()).scaleX).toBeGreaterThan(before);
        await expect.poll(() => tutorial.getStepTitle()).toBe("Graph Visualization");
        await tutorial.skip();
    });

    test("@admin a new tutorial heartbeat does not renew failed samples without Web Locks", async () => {
        test.setTimeout(60_000);
        const tutorial = await browser.createNewPage(TutorialPanel);
        const page = await browser.getPage();
        const failedName = `tutorial-social-demo-${getRandomString("failed-lease").replaceAll("_", "-")}`;
        const names = [failedName];
        await apiCall.runQuery(failedName, "CREATE (:Mine)");
        await page.addInitScript(() => {
            localStorage.setItem("tutorial", "false");
            // Only the 60s ownership heartbeat may be accelerated: the e2e-seeded 60s refreshInterval would put the
            // header memory poll on that cadence too, and its rate-limited (429) toast would replace the cleanup toast.
            localStorage.setItem("refreshInterval", "30");
            Object.defineProperty(navigator, "locks", { value: undefined, configurable: true });
            const nativeInterval = window.setInterval.bind(window);
            window.setInterval = ((handler: TimerHandler, timeout?: number, ...args: unknown[]) =>
                nativeInterval(handler, timeout === 60_000 ? 200 : timeout, ...args)) as typeof window.setInterval;
        });
        await page.route(url => url.pathname === `/api/graph/${failedName}` && !url.search, route =>
            route.request().method() === "DELETE"
                ? route.fulfill({ status: 503, json: { message: "Fixture deletion failure" } })
                : route.continue());
        page.on("request", request => {
            const url = new URL(request.url());
            if (url.pathname.startsWith("/api/graph/tutorial-social-") && getQueryRequestParam(request, "query")?.includes("CREATE")) {
                names.push(decodeURIComponent(url.pathname.split("/")[3]));
            }
        });
        try {
            await page.goto(urls.graphUrl);
            await expect(page.getByTestId("selectGraph")).toBeEnabled({ timeout: 15000 });
            await page.evaluate(name => {
                const ownerId = sessionStorage.getItem("tutorialDemoOwnerId");
                if (!ownerId) throw new Error("Missing tutorial owner");
                const scope = "localhost:6379:default:";
                localStorage.setItem(`${scope}tutorialDemoGraphOwnership:${ownerId}`, JSON.stringify({
                    scope, ownerId, names: [name], pendingNames: [], lastActiveAt: 1,
                }));
            }, failedName);
            await page.getByTestId("settings").click();
            await page.getByTestId("settingsTabBrowser").click();
            await page.getByTestId("replayTutorial").click();
            await tutorial.waitForStep("Welcome to FalkorDB Browser", 30000);
            await expect(page.getByText("Tutorial cleanup failed", { exact: true }).first()).toBeVisible();
            const records = () => page.evaluate(() => {
                const owner = sessionStorage.getItem("tutorialDemoOwnerId");
                const key = `localhost:6379:default:tutorialDemoGraphOwnership:${owner}`;
                const retired = Object.keys(localStorage).find(candidate => candidate.startsWith(`${key}-retired-`));
                return {
                    active: JSON.parse(localStorage.getItem(key)!) as { names: string[]; lastActiveAt: number },
                    retired: retired ? JSON.parse(localStorage.getItem(retired)!) as { names: string[]; lastActiveAt: number } : null,
                };
            });
            const before = await records();
            expect(before.retired?.names).toEqual([failedName]);
            expect(before.retired?.lastActiveAt).toBe(1);
            expect(before.active.names).not.toContain(failedName);
            await expect.poll(async () => (await records()).active.lastActiveAt).toBeGreaterThan(before.active.lastActiveAt);
            expect((await records()).retired?.lastActiveAt).toBe(1);
        } finally {
            await browser.closeBrowser();
            for (const name of new Set(names)) {
                const { message } = await apiCall.removeGraph(name, "admin");
                expect(message).toMatch(/deleted|empty key/);
            }
        }
    });

    test("@admin the demo graphs expire on the server unless the open tutorial keeps renewing them (#2387)", async () => {
        test.setTimeout(60_000);
        const tutorial = await browser.createNewPage(TutorialPanel);
        const page = await browser.getPage();
        await page.addInitScript(() => {
            localStorage.setItem("tutorial", "true");
            // Only the 60s ownership heartbeat may be accelerated (see the heartbeat test above).
            localStorage.setItem("refreshInterval", "30");
            const nativeInterval = window.setInterval.bind(window);
            window.setInterval = ((handler: TimerHandler, timeout?: number, ...args: unknown[]) =>
                nativeInterval(handler, timeout === 60_000 ? 200 : timeout, ...args)) as typeof window.setInterval;
        });
        const createdTtls = new Map<string, unknown>();
        const renewed: { name: string; body: unknown }[] = [];
        page.on("request", request => {
            const { pathname } = new URL(request.url());
            if (!pathname.startsWith("/api/graph/tutorial-social-")) return;
            const name = decodeURIComponent(pathname.split("/")[3]);
            if (pathname.endsWith("/expire")) {
                renewed.push({ name, body: request.postDataJSON() });
            } else if (request.method() === "POST" && getQueryRequestParam(request, "query")?.includes("CREATE")) {
                createdTtls.set(name, request.postDataJSON().ttl);
            }
        });
        await page.goto(urls.graphUrl);
        await tutorial.waitForStep("Welcome to FalkorDB Browser", 30000);
        await expect.poll(() => [...createdTtls.values()], { timeout: 30000 }).toEqual([1800, 1800]);
        // Two renewal rounds for both graphs, so it is periodic and not a one-off after setup.
        await expect.poll(() => Math.min(...[...createdTtls.keys()].map(name =>
            renewed.filter(renewal => renewal.name === name).length)), { timeout: 30000 }).toBeGreaterThanOrEqual(2);
        expect(new Set(renewed.map(({ name }) => name))).toEqual(new Set(createdTtls.keys()));
        for (const { body } of renewed) expect(body).toEqual({ ttl: 1800 });
    });

    test("@admin graph styling track selects its demo graph", async () => {
        const tutorial = await browser.createNewPage(TutorialPanel);
        const page = await browser.getPage();
        await page.addInitScript(() => localStorage.setItem("tutorial", "true"));
        await page.goto(urls.graphUrl);
        await tutorial.waitForStep("Welcome to FalkorDB Browser");

        await tutorial.selectTrack(4);
        await tutorial.waitForStep("Graph Tabs");
        const demoGraph = await tutorial.getSelectedGraphName();
        expect(demoGraph).not.toBe("Select Graph");
        await expect(tutorial.layoutControl).toContainText("Radial");

        await tutorial.selectTrack(1);
        await tutorial.waitForStep("Graph Info Panel");
        await expect.poll(() => tutorial.getSelectedGraphName()).toBe(demoGraph);
        await expect(tutorial.layoutControl).toHaveCount(0);

        await tutorial.selectTrack(0);
        await tutorial.waitForStep("Select a Graph");
        await expect.poll(() => tutorial.getSelectedGraphName()).toBe("Select Graph");
        await tutorial.selectTrack(1);
        await tutorial.waitForStep("Graph Info Panel");
        await expect.poll(() => tutorial.getSelectedGraphName()).toBe(demoGraph);
        await tutorial.skip();
    });

    test("@admin returning to a recovered connection waits for its new cleanup activation", async () => {
        test.setTimeout(60_000);
        await apiCall.runQuery(userGraph, "CREATE (:Mine)");
        await browser.createNewPage(TutorialPanel);
        const page = await browser.getPage();
        const connections = await mockTutorialConnectionSwitches(page);
        const suffix = getRandomString("activation").replaceAll("_", "-");
        const firstName = `tutorial-social-demo-${suffix}`;
        const secondName = `tutorial-social-test-${suffix}`;
        const stubName = `offloaded-${suffix}`;
        await page.route("**/api/DBVersion", route => route.fulfill({ json: {
            result: ["graph", GRAPH_OFFLOAD_VERSION_THRESHOLD], enterprise: true,
        } }));
        await page.route("**/api/graph/stubs", route => route.fulfill({ json: { stubs: [stubName] } }));
        const firstOwner = `first-${suffix}`;
        const secondOwner = `second-${suffix}`;
        const firstScope = `${connections.first.host}:${connections.first.port}:${connections.first.username || "default"}:`;
        const secondScope = `${connections.second.host}:${connections.second.port}:${connections.second.username || "default"}:`;
        await apiCall.runQuery(firstName, "CREATE (:Mine)");
        let release!: () => void;
        const gate = new Promise<void>(resolve => { release = resolve; });
        let firstStarted!: () => void;
        let secondStarted!: () => void;
        const firstDeletion = new Promise<void>(resolve => { firstStarted = resolve; });
        const secondDeletion = new Promise<void>(resolve => { secondStarted = resolve; });
        const queries: string[] = [];
        const routes: Promise<void>[] = [];
        let deleted = false;
        let returning = false;
        await page.route(url => url.pathname === "/api/graph", route => route.fulfill({ json: {
            opts: deleted ? [] : route.request().headers()["x-connection-id"] === connections.second.id ? [secondName] : returning ? [firstName] : [userGraph],
        } }));
        await page.route(url => [firstName, secondName].some(name => url.pathname === `/api/graph/${name}` || url.pathname.startsWith(`/api/graph/${name}/`)), async route => {
            const name = decodeURIComponent(new URL(route.request().url()).pathname.split("/")[3]);
            if (route.request().method() !== "DELETE") {
                queries.push(route.request().url());
                return route.fulfill({ status: 400, json: { message: "Recovery must finish before queries" } });
            }
            const pending = (async () => {
                if (name === firstName) firstStarted(); else secondStarted();
                await gate;
                deleted = true;
                await route.fulfill({ json: { message: `${name} graph deleted` } });
            })();
            routes.push(pending);
            return pending;
        });
        await page.addInitScript(() => localStorage.setItem("tutorial", "false"));
        try {
            await page.goto(urls.graphUrl);
            await expect(page.getByRole("button", { name: "New tab", exact: true }).last()).toBeEnabled();
            await page.getByTestId("selectGraph").click();
            await expect(page.getByTestId(`selectGraph${userGraph}Button`)).toBeVisible();
            await expect(page.getByTestId(`selectGraph${stubName}Button`)).toBeVisible();
            await page.keyboard.press("Escape");
            await page.evaluate(({ scope, ownerId, name }) => {
                localStorage.setItem(`${scope}tutorialDemoGraphOwnership:${ownerId}`, JSON.stringify({
                    scope, ownerId, names: [name], pendingNames: [], lastActiveAt: 1,
                }));
            }, { scope: secondScope, ownerId: secondOwner, name: secondName });
            await connections.switchTo(connections.second);
            await expect.poll(() => routes.length, { timeout: 15000 }).toBe(1);
            await secondDeletion;
            await expect(page.getByTestId("selectGraph")).toBeDisabled();
            await expect(page.getByTestId(`selectGraph${userGraph}Button`)).toHaveCount(0);
            await expect(page.getByTestId(`selectGraph${stubName}Button`)).toHaveCount(0);
            await page.evaluate(({ scope, ownerId, name, tab, tabsKey }) => {
                localStorage.setItem(`${scope}tutorialDemoGraphOwnership:${ownerId}`, JSON.stringify({
                    scope, ownerId, names: [name], pendingNames: [], lastActiveAt: 1,
                }));
                localStorage.setItem(`${scope}${tabsKey}`, JSON.stringify({ tabs: [tab], activeTabId: tab.id }));
            }, { scope: firstScope, ownerId: firstOwner, name: firstName, tab: forStorage({ ...createTab(), graphName: firstName }), tabsKey: TABS_STORAGE_KEY });
            returning = true;
            await connections.switchTo(connections.first);
            await expect.poll(() => routes.length, { timeout: 15000 }).toBe(2);
            await firstDeletion;
            await expect(page.getByTestId("selectGraph")).toBeDisabled();
            await page.clock.install();
            await page.clock.runFor(2000);
            expect(queries).toEqual([]);
            release();
            await Promise.all(routes);
            await expect(page.getByTestId("selectGraph")).toHaveText("Select Graph");
            expect(queries).toEqual([]);
        } finally {
            release();
            await Promise.all(routes);
            await browser.closeBrowser();
            const { message } = await apiCall.removeGraph(firstName, "admin");
            expect(message).toMatch(/deleted|empty key/);
        }
    });

    test("@admin closing a tutorial gates browsing until cleanup retry finishes", async () => {
        test.setTimeout(90_000);
        const tutorial = await browser.createNewPage(TutorialPanel);
        const page = await browser.getPage();
        await page.addInitScript(() => localStorage.setItem("tutorial", "true"));
        await page.goto(urls.graphUrl);
        await tutorial.waitForStep("Welcome to FalkorDB Browser", 30000);
        const name = await page.evaluate(() => {
            const owner = sessionStorage.getItem("tutorialDemoOwnerId");
            const key = Object.keys(localStorage).find(key => key.endsWith(`tutorialDemoGraphOwnership:${owner}`));
            if (!key) throw new Error("Missing tutorial ownership");
            return (JSON.parse(localStorage.getItem(key)!) as { names: string[] }).names[0];
        });
        let attempts = 0;
        let release!: () => void;
        const gate = new Promise<void>(resolve => { release = resolve; });
        const pending: Promise<void>[] = [];
        await page.route(url => url.pathname === `/api/graph/${name}`, route => {
            if (route.request().method() !== "DELETE") return route.continue();
            attempts += 1;
            if (attempts === 1) return route.fulfill({ status: 503, json: { message: "Temporary delete failure" } });
            const request = gate.then(() => route.continue());
            pending.push(request);
            return request;
        });
        try {
            await page.getByTestId("skipTutorial").click();
            await expect.poll(() => attempts, { timeout: 30000 }).toBe(2);
            await expect(page.getByTestId("tutorialSpotlight")).toHaveCount(0);
            await expect(page.getByTestId("selectGraph")).toBeDisabled();
            await expect(page.getByTestId("selectGraph")).toHaveAttribute("aria-label", "Restoring graphs");
            release();
            await Promise.all(pending);
            await expect.poll(() => apiCall.getGraphs().then(result => result.opts.includes(name)), { timeout: 30000 }).toBe(false);
        } finally {
            release();
            await Promise.all(pending);
        }
    });

    test("@admin a late tutorial target replaces the fallback Next button", async () => {
        const tutorial = await browser.createNewPage(TutorialPanel);
        const page = await browser.getPage();
        await page.addInitScript(() => localStorage.setItem("tutorial", "true"));
        await page.goto(urls.graphUrl);
        await tutorial.waitForStep("Welcome to FalkorDB Browser");
        const restore = await tutorial.temporarilyRemoveGraphSelector();
        try {
            await tutorial.selectTrack(0);
            await tutorial.waitForStep("Select a Graph");
            await expect(tutorial.nextStepButton).toBeEnabled();
        } finally {
            await restore();
        }
        await expect(tutorial.nextStepButton).toHaveCount(0);
        await tutorial.clickTutorialTarget('[data-testid="selectGraph"]');
        await tutorial.waitForStep("Manage Graphs");
        await tutorial.skip();
    });

    test("@admin ordinary browsing without ownership does not wait for failed discovery", async () => {
        await apiCall.runQuery(userGraph, "CREATE (:Mine)");
        await browser.createNewPage(TutorialPanel);
        const page = await browser.getPage();
        await page.route("**/api/connections", route => route.fulfill({ status: 503, json: { message: "Discovery unavailable" } }));
        await page.goto(urls.graphUrl);
        await expect(page.getByTestId("selectGraph")).toBeEnabled({ timeout: 10000 });
        await expect(page.getByTestId("toast-title").filter({ hasText: "Tutorial cleanup failed" })).toHaveCount(0);
    });

    for (const failPublication of [false, true]) {
        test(`@admin a shared verification failure stops the abandoned-owner sweep (publication ${failPublication})`, async () => {
            test.setTimeout(60_000);
            await browser.createNewPage(TutorialPanel);
            const page = await browser.getPage();
            const scope = "localhost:6379:default:";
            const owners = Array.from({ length: 20 }, (_, index) => `verification-owner-${index}-${getRandomString().replaceAll("_", "-")}`);
            await page.addInitScript(({ scope, owners }) => {
                localStorage.setItem("tutorial", "false");
                for (const ownerId of owners) {
                    localStorage.setItem(`${scope}tutorialDemoGraphOwnership:${ownerId}`, JSON.stringify({
                        scope, ownerId, names: [`tutorial-social-demo-${ownerId}`], pendingNames: [], lastActiveAt: 1,
                    }));
                }
            }, { scope, owners });
            // Verification lists hang until the sweep gives up; the graph list the
            // page loads afterwards is answered so the tab strip can unlock.
            let requests = 0;
            let released = false;
            let release!: () => void;
            const gate = new Promise<void>(resolve => { release = resolve; });
            await page.route(url => url.pathname === "/api/graph", async route => {
                if (released) {
                    await route.continue();
                    return;
                }
                requests += 1;
                if (failPublication && requests === 1) {
                    await route.fulfill({ json: { opts: [] } });
                    return;
                }
                await gate;
                // The page has usually abandoned a held verification by now.
                await route.continue().catch(() => {});
            });
            try {
                await page.goto(urls.graphUrl);
                await expect(page.getByTestId("toast-title").filter({ hasText: "Tutorial cleanup failed" })).toBeVisible({ timeout: 25000 });
                const sweepRequests = requests;
                released = true;
                release();
                expect(sweepRequests).toBeLessThan(5);
                await expect(page.getByTestId("graphTabAdd")).toBeEnabled();
                expect(await page.evaluate(({ scope, owners }) => owners.every(owner =>
                    localStorage.getItem(`${scope}tutorialDemoGraphOwnership:${owner}`) !== null), { scope, owners })).toBe(true);
            } finally {
                release();
                await browser.closeBrowser();
            }
    });
    }

    test("@admin unreadable other-owner records block setup without stranding pending names", async () => {
        test.setTimeout(60_000);
        const tutorial = await browser.createNewPage(TutorialPanel);
        const page = await browser.getPage();
        const badKey = `localhost:6379:default:tutorialDemoGraphOwnership:bad-${getRandomString().replaceAll("_", "-")}`;
        await page.addInitScript(key => {
            if (sessionStorage.getItem(key)) return;
            sessionStorage.setItem(key, "seeded");
            localStorage.setItem("tutorial", "true");
            localStorage.setItem(key, "not-json");
        }, badKey);
        const failures: string[] = [];
        page.on("console", message => {
            if (message.type() === "error") failures.push(message.text());
        });
        const creations: string[] = [];
        page.on("request", request => {
            const url = new URL(request.url());
            if (url.pathname.startsWith("/api/graph/tutorial-social-demo-")
                && getQueryRequestParam(request, "query")?.trim().startsWith("CREATE")) creations.push(url.pathname);
        });
        await page.goto(urls.graphUrl);
        await expect.poll(() => failures.some(message => message.includes("Failed to load demo graphs")), { timeout: 30000 }).toBe(true);
        // Step zero has no spotlight, so wait for setup itself to close before repairing storage.
        await expect(page.locator("[data-tutorial-overlay]")).toHaveCount(0);
        const ownership = await page.evaluate(() => {
            const owner = sessionStorage.getItem("tutorialDemoOwnerId");
            const key = Object.keys(localStorage).find(key => key.endsWith(`tutorialDemoGraphOwnership:${owner}`));
            return key ? JSON.parse(localStorage.getItem(key)!) as { names: string[]; pendingNames: string[] } : null;
        });
        expect(ownership).toBeNull();
        expect(creations).toEqual([]);
        expect(await page.evaluate(key => localStorage.getItem(key), badKey)).toBe("not-json");
        await page.evaluate(key => localStorage.removeItem(key), badKey);
        // Not a reload: with one user graph on the shared DB the app selects it and
        // writes ?graph= into the URL, and a share link holds the tutorial back.
        await page.goto(urls.graphUrl);
        await tutorial.waitForStep("Welcome to FalkorDB Browser", 30000);
        await page.getByTestId("skipTutorial").click();
        await expect(page.getByTestId("tutorialSpotlight")).toHaveCount(0, { timeout: 30000 });
    });

    for (const [trackIndex, advance] of [[2, false], [3, false], [4, false], [5, false], [3, true]] as const) {
        test(`@admin a delayed tutorial track ${trackIndex} read cannot recreate samples after mobile cleanup (advance ${advance})`, async () => {
            test.setTimeout(60_000);
            const tutorial = await browser.createNewPage(TutorialPanel);
            const page = await browser.getPage();
            await page.addInitScript(() => localStorage.setItem("tutorial", "true"));
            let release!: () => void;
            const gate = new Promise<void>(resolve => { release = resolve; });
            let heldUrl: URL | undefined;
            let responseBody = "";
            let completed!: () => void;
            const routeCompleted = new Promise<void>(resolve => { completed = resolve; });
            await page.route("**/api/graph/**", async route => {
                const query = getQueryRequestParam(route.request(), "query") ?? "";
                if (!query.startsWith("MATCH p=") || (advance && !query.includes("[:MANAGES]"))) return route.fallback();
                heldUrl = new URL(route.request().url());
                await gate;
                const response = await route.fetch();
                responseBody = await response.text();
                await route.fulfill({ response });
                completed();
            });
            let name: string | undefined;
            try {
                await page.goto(urls.graphUrl);
                await tutorial.waitForStep("Welcome to FalkorDB Browser", 30000);
                await page.getByTestId(`track-${trackIndex}`).click();
                if (advance) {
                    await tutorial.waitForStep("Graph View", 15000);
                    await tutorial.mousedownTutorialTarget('[data-testid="graphTab"]');
                }
                await expect.poll(() => heldUrl?.pathname).toBeTruthy();
                name = decodeURIComponent(heldUrl!.pathname.split("/").pop()!);
                await page.setViewportSize({ width: 900, height: 900 });
                await expect(page.getByTestId("tutorialSpotlight")).toHaveCount(0);
                await expect.poll(async () => (await apiCall.getGraphs()).opts.includes(name!), { timeout: 30000 }).toBe(false);
                await expect.poll(() => page.evaluate(() => {
                    const owner = sessionStorage.getItem("tutorialDemoOwnerId");
                    return Object.keys(localStorage).some(key => key.endsWith(`tutorialDemoGraphOwnership:${owner}`));
                }), { timeout: 30000 }).toBe(false);
                release();
                await routeCompleted;
                expect(heldUrl!.searchParams.get("readOnly")).toBe("true");
                expect(responseBody).toContain("event: error");
                // The read fails after the unmount, so its track setup must not switch the view.
                await expect(page.getByText("Tutorial closed while its query was running")).toHaveCount(0);
                await expect(page.getByTestId("graphTab")).toHaveAttribute("data-state", "active");
                expect((await apiCall.getGraphs()).opts).not.toContain(name);
            } finally {
                release();
                await browser.closeBrowser();
                if (name && (await apiCall.getGraphs()).opts.includes(name)) {
                    const { message } = await apiCall.removeGraph(name, "admin");
                    expect(message).toMatch(/deleted|empty key/);
                }
            }
        });
    }

    test("@admin a delayed automatic default query cannot recreate a deleted sample", async () => {
        test.setTimeout(60_000);
        const name = `tutorial-social-demo-${getRandomString("default-read").replaceAll("_", "-")}`;
        await apiCall.runQuery(name, "CREATE (:Mine)");
        const graph = await browser.createNewPage(TutorialPanel);
        const page = await browser.getPage();
        const query = "MATCH (n) RETURN n";
        await page.addInitScript(query => {
            localStorage.setItem("tutorial", "false");
            localStorage.setItem("runDefaultQuery", "true");
            localStorage.setItem("defaultQuery", query);
        }, query);
        let release!: () => void;
        const gate = new Promise<void>(resolve => { release = resolve; });
        let heldUrl: URL | undefined;
        let responseBody: string | undefined;
        const routes: Promise<void>[] = [];
        await page.route(`**/api/graph/${name}{,?*}`, route => {
            if (!getQueryRequestParam(route.request(), "query")?.startsWith(query)) return route.fallback();
            heldUrl = new URL(route.request().url());
            const pending = (async () => {
                await gate;
                const response = await route.fetch();
                responseBody = await response.text();
                await route.fulfill({ response });
            })();
            routes.push(pending);
            return pending;
        });
        try {
            await page.goto(urls.graphUrl);
            await graph.selectGraphByName(name);
            await expect.poll(() => heldUrl).toBeTruthy();
            expect(heldUrl!.searchParams.get("readOnly")).toBe("true");
            const { message } = await apiCall.removeGraph(name, "admin");
            expect(message).toContain("deleted");
            release();
            await Promise.all(routes);
            expect(responseBody).toContain("event: error");
            expect((await apiCall.getGraphs()).opts).not.toContain(name);
        } finally {
            release();
            await Promise.all(routes);
            await browser.closeBrowser();
            const { message } = await apiCall.removeGraph(name, "admin");
            expect(message).toMatch(/deleted|empty key/);
        }
    });

    test("@admin explicit editor writes work on unrecorded generated-looking names", async () => {
        test.setTimeout(60_000);
        const name = `tutorial-social-demo-user-${getRandomString().replaceAll("_", "-")}`;
        await apiCall.runQuery(name, "CREATE (:Existing)");
        const graph = await browser.createNewPage(TutorialPanel);
        const page = await browser.getPage();
        const query = "CREATE (:WrittenByUser) RETURN 1";
        try {
            await page.goto(`${urls.graphUrl}?graph=${name}&query=${encodeURIComponent(query)}`);
            await expect(page.getByTestId("editorContainer")).toHaveAttribute("data-value", query, { timeout: 30000 });
            const request = page.waitForRequest(request => {
                const url = new URL(request.url());
                return url.pathname === `/api/graph/${name}` && getQueryRequestParam(request, "query")?.startsWith(query) === true;
            });
            await graph.clickRunQuery(false);
            expect(new URL((await request).url()).searchParams.get("readOnly")).not.toBe("true");
            await expect(page.getByTestId("editorRun")).not.toHaveAttribute("aria-busy", "true", { timeout: 30000 });
            const result = await apiCall.runQuery(name, "MATCH (n:WrittenByUser) RETURN count(n) AS total");
            expect(Number(result.data[0].total)).toBe(1);
        } finally {
            await browser.closeBrowser();
            const { message } = await apiCall.removeGraph(name, "admin");
            expect(message).toMatch(/deleted|empty key/);
        }
    });

    test("@admin stalled config initialization releases recovery and saved tabs", async ({ page }) => {
        test.setTimeout(60_000);
        await page.addInitScript(initializeLocalStorage("localhost", 6379, "default", false));
        await apiCall.runQuery(userGraph, "CREATE (:Mine)");
        const tab = forStorage({ ...createTab(), graphName: userGraph });
        await page.addInitScript(({ tab, key }) => {
            localStorage.removeItem("timeout");
            localStorage.setItem("tutorial", "false");
            localStorage.setItem(`localhost:6379:default:${key}`, JSON.stringify({ tabs: [tab], activeTabId: tab.id }));
        }, { tab, key: TABS_STORAGE_KEY });
        let configRequests = 0;
        await page.route("**/api/graph/config", () => { configRequests += 1; });
        try {
            await page.goto(urls.graphUrl);
            await expect.poll(() => configRequests, { timeout: 30000 }).toBeGreaterThan(0);
            await expect(page.getByTestId("selectGraph")).toBeEnabled({ timeout: 30000 });
            await expect(page.getByRole("button", { name: `Rename ${userGraph}`, exact: true })).toBeVisible();
        } finally {
            await page.close();
        }
    });

    test("@admin tutorial allocation excludes other owners' pending names", async () => {
        const suffix = "00000000-0000-4000-8000-000000000001";
        const names = [`tutorial-social-demo-${suffix}`, `tutorial-social-test-${suffix}`];
        await browser.createNewPage(TutorialPanel);
        const page = await browser.getPage();
        await page.addInitScript(({ suffix, names }) => {
            localStorage.setItem("tutorial", "true");
            sessionStorage.setItem("tutorialDemoOwnerId", "allocation-owner");
            Object.defineProperty(crypto, "randomUUID", { value: () => suffix });
            const scope = "localhost:6379:default:";
            localStorage.setItem(`${scope}tutorialDemoGraphOwnership:other-owner`, JSON.stringify({
                scope, ownerId: "other-owner", names, pendingNames: names, lastActiveAt: 1,
            }));
        }, { suffix, names });
        const creations: string[] = [];
        await page.route("**/api/graph/tutorial-social-*", route => {
            if (!getQueryRequestParam(route.request(), "query")?.includes("CREATE")) return route.fallback();
            creations.push(route.request().url());
            return route.fulfill({ status: 400, json: { message: "Must not create a pending graph owned by another tutorial" } });
        });
        await page.goto(urls.graphUrl);
        await expect(page.getByText("Failed to load demo graphs", { exact: true })).toBeVisible({ timeout: 30000 });
        expect(creations).toEqual([]);
        const ownership = await page.evaluate(() => JSON.parse(localStorage.getItem("localhost:6379:default:tutorialDemoGraphOwnership:other-owner")!));
        expect(ownership.names).toEqual(names);
        expect(ownership.pendingNames).toEqual(names);
    });

    test("@admin Replay waits for pending mobile-close recovery before creating new samples", async () => {
        test.setTimeout(60_000);
        const tutorial = await browser.createNewPage(TutorialPanel);
        const page = await browser.getPage();
        await page.addInitScript(() => localStorage.setItem("tutorial", "true"));
        const names: string[] = [];
        page.on("request", request => {
            const url = new URL(request.url());
            if (url.pathname.startsWith("/api/graph/tutorial-social-") && getQueryRequestParam(request, "query")?.includes("CREATE")) {
                names.push(decodeURIComponent(url.pathname.split("/")[3]));
            }
        });
        let release!: () => void;
        const gate = new Promise<void>(resolve => { release = resolve; });
        const routes: Promise<void>[] = [];
        let deletions = 0;
        await page.route(url => url.pathname.startsWith("/api/graph/tutorial-social-"), route => {
            if (route.request().method() !== "DELETE") return route.continue();
            deletions += 1;
            const pending = (async () => {
                await gate;
                await route.fulfill({ response: await route.fetch() });
            })();
            routes.push(pending);
            return pending;
        });
        try {
            await page.goto(urls.graphUrl);
            await tutorial.waitForStep("Welcome to FalkorDB Browser", 30000);
            expect(names).toHaveLength(2);
            await page.setViewportSize({ width: 900, height: 900 });
            await expect.poll(() => deletions).toBeGreaterThan(0);
            await page.setViewportSize({ width: 1440, height: 900 });
            await page.getByTestId("settings").click();
            await page.getByTestId("settingsTabBrowser").click();
            await page.getByTestId("replayTutorial").click();
            await expect(page.getByTestId("selectGraph")).toBeDisabled();
            expect(names).toHaveLength(2);
            release();
            await tutorial.waitForStep("Welcome to FalkorDB Browser", 30000);
            expect(names).toHaveLength(4);
            await tutorial.clickNextButton();
            await tutorial.waitForStep("Select a Graph");
            await tutorial.clickTutorialTarget('[data-testid="selectGraph"]');
            for (const name of names.slice(0, 2)) await expect(page.getByTestId(`selectGraph${name}Button`)).toHaveCount(0);
            for (const name of names.slice(2)) await expect(page.getByTestId(`selectGraph${name}Button`)).toBeVisible();
        } finally {
            release();
            await Promise.all(routes);
        }
    });

    test("@admin mobile suppression resets loaded tutorial state before Replay", async () => {
        test.setTimeout(90_000);
        const tutorial = await browser.createNewPage(TutorialPanel);
        const page = await browser.getPage();
        await page.addInitScript(() => localStorage.setItem("tutorial", "true"));
        await page.goto(urls.graphUrl);
        await tutorial.waitForStep("Welcome to FalkorDB Browser", 30000);
        const readNames = () => page.evaluate(() => {
            const owner = sessionStorage.getItem("tutorialDemoOwnerId");
            const key = Object.keys(localStorage).find(key => key.endsWith(`tutorialDemoGraphOwnership:${owner}`));
            return key ? (JSON.parse(localStorage.getItem(key)!) as { names: string[] }).names : [];
        });
        const oldNames = await readNames();
        expect(oldNames).toHaveLength(2);
        await tutorial.clickNextButton();
        await page.setViewportSize({ width: 900, height: 900 });
        await expect(page.getByTestId("tutorialSpotlight")).toHaveCount(0);
        await expect.poll(readNames, { timeout: 30000 }).toEqual([]);
        await page.setViewportSize({ width: 1440, height: 900 });
        await page.getByTestId("settings").click();
        await expect(page).toHaveURL(/\/settings/, { timeout: 30000 });
        await page.getByTestId("settingsTabBrowser").click();
        await page.getByTestId("replayTutorial").click();
        await tutorial.waitForStep("Welcome to FalkorDB Browser", 30000);
        const newNames = await readNames();
        expect(newNames).toHaveLength(2);
        expect(newNames.every(name => !oldNames.includes(name))).toBe(true);
        expect((await apiCall.getGraphs()).opts.filter(name => oldNames.includes(name))).toEqual([]);
    });

    test("@admin stalled setup cannot block mobile recovery or publish a late tutorial", async () => {
        test.setTimeout(90_000);
        await apiCall.runQuery(userGraph, "CREATE (:Mine)");
        await browser.createNewPage(TutorialPanel);
        const page = await browser.getPage();
        await page.addInitScript(() => {
            const nativeTimeout = window.setTimeout.bind(window);
            window.setTimeout = ((handler: TimerHandler, timeout?: number, ...args: unknown[]) =>
                nativeTimeout(handler, timeout === 30_000 ? 1000 : timeout, ...args)) as typeof window.setTimeout;
        });
        let release!: () => void;
        const gate = new Promise<void>(resolve => { release = resolve; });
        const routes: Promise<void>[] = [];
        const names: string[] = [];
        await page.route("**/api/graph/tutorial-social-*", route => {
            if (!getQueryRequestParam(route.request(), "query")?.includes("CREATE")) return route.fallback();
            names.push(decodeURIComponent(new URL(route.request().url()).pathname.split("/")[3]));
            const pending = gate.then(() => route.fulfill({ contentType: "text/event-stream", body: "event: result\ndata: {}\n\n" }));
            routes.push(pending);
            return pending;
        });
        await page.addInitScript(() => localStorage.setItem("tutorial", "true"));
        try {
            await page.goto(urls.graphUrl);
            await expect.poll(() => names.length, { timeout: 30000 }).toBe(2);
            await page.setViewportSize({ width: 900, height: 900 });
            await expect(page.getByTestId("tutorialSpotlight")).toHaveCount(0);
            await expect(page.getByText("Tutorial cleanup failed", { exact: true })).toBeVisible({ timeout: 40000 });
            await expect(page.getByTestId("selectGraph")).toBeEnabled({ timeout: 10000 });
            const pendingNames = await page.evaluate(() => {
                const owner = sessionStorage.getItem("tutorialDemoOwnerId");
                const key = Object.keys(localStorage).find(key => key.endsWith(`tutorialDemoGraphOwnership:${owner}`));
                return key ? (JSON.parse(localStorage.getItem(key)!) as { pendingNames: string[] }).pendingNames : [];
            });
            expect(pendingNames.sort()).toEqual([...names].sort());
            await page.setViewportSize({ width: 1440, height: 900 });
            await page.getByTestId("settings").click();
            await page.getByTestId("settingsTabBrowser").click();
            await page.getByTestId("replayTutorial").click();
            await expect(page.getByText("Tutorial unavailable", { exact: true })).toBeVisible({ timeout: 10000 });
            await expect(page.getByTestId("tutorialSpotlight")).toHaveCount(0);
            expect(names).toHaveLength(2);
            release();
            await Promise.all(routes);
            await expect.poll(() => page.evaluate(() => {
                const owner = sessionStorage.getItem("tutorialDemoOwnerId");
                return Object.keys(localStorage).some(key => key.endsWith(`tutorialDemoGraphOwnership:${owner}`));
            }), { timeout: 30000 }).toBe(false);
            await expect(page.getByTestId("tutorialSpotlight")).toHaveCount(0);
            await page.setViewportSize({ width: 1440, height: 900 });
            await expect(page.getByTestId("tutorialSpotlight")).toHaveCount(0);
        } finally {
            release();
            await Promise.all(routes);
            await browser.closeBrowser();
        }
    });

    test("@admin a stalled fresh setup closes the tutorial instead of parking it on step 0", async () => {
        test.setTimeout(60_000);
        await browser.createNewPage(TutorialPanel);
        const page = await browser.getPage();
        await page.addInitScript(() => {
            const nativeTimeout = window.setTimeout.bind(window);
            window.setTimeout = ((handler: TimerHandler, timeout?: number, ...args: unknown[]) =>
                nativeTimeout(handler, timeout === 30_000 ? 1000 : timeout, ...args)) as typeof window.setTimeout;
            localStorage.setItem("tutorial", "true");
        });
        let release!: () => void;
        const gate = new Promise<void>(resolve => { release = resolve; });
        const routes: Promise<void>[] = [];
        const names: string[] = [];
        await page.route("**/api/graph/tutorial-social-*", route => {
            if (!getQueryRequestParam(route.request(), "query")?.includes("CREATE")) return route.fallback();
            names.push(decodeURIComponent(new URL(route.request().url()).pathname.split("/")[3]));
            const pending = gate.then(() => route.continue());
            routes.push(pending);
            return pending;
        });
        const readOwnership = () => page.evaluate(() => {
            const owner = sessionStorage.getItem("tutorialDemoOwnerId");
            return Object.keys(localStorage).some(key => key.endsWith(`tutorialDemoGraphOwnership:${owner}`));
        });
        try {
            await page.goto(urls.graphUrl);
            await expect.poll(() => names.length, { timeout: 30000 }).toBe(2);
            await expect(page.getByText("Tutorial unavailable", { exact: true })).toBeVisible({ timeout: 10000 });
            await expect(page.getByTestId("tutorialSpotlight")).toHaveCount(0);
            release();
            await Promise.all(routes);
            // The late completion sees the closed tutorial and drops its samples.
            await expect.poll(readOwnership, { timeout: 30000 }).toBe(false);
            expect((await apiCall.getGraphs()).opts.filter(name => names.includes(name))).toEqual([]);
            await expect(page.getByTestId("tutorialSpotlight")).toHaveCount(0);
        } finally {
            release();
            await Promise.all(routes);
        }
    });

    test("@admin a Skip cleanup that finishes after Replay leaves the new tutorial open", async () => {
        test.setTimeout(90_000);
        const tutorial = await browser.createNewPage(TutorialPanel);
        const page = await browser.getPage();
        await page.addInitScript(() => localStorage.setItem("tutorial", "true"));
        let release!: () => void;
        const gate = new Promise<void>(resolve => { release = resolve; });
        const routes: Promise<void>[] = [];
        let oldNames: string[] = [];
        let deletions = 0;
        await page.route(url => url.pathname.startsWith("/api/graph/tutorial-social-"), route => {
            if (route.request().method() !== "DELETE" || !oldNames.some(name => route.request().url().includes(name))) return route.continue();
            deletions += 1;
            const pending = gate.then(async () => { await route.fulfill({ response: await route.fetch() }); });
            routes.push(pending);
            return pending;
        });
        const readNames = () => page.evaluate(() => {
            const owner = sessionStorage.getItem("tutorialDemoOwnerId");
            const key = Object.keys(localStorage).find(key => key.endsWith(`tutorialDemoGraphOwnership:${owner}`));
            return key ? (JSON.parse(localStorage.getItem(key)!) as { names: string[] }).names : [];
        });
        try {
            await page.goto(urls.graphUrl);
            await tutorial.waitForStep("Welcome to FalkorDB Browser", 30000);
            oldNames = await readNames();
            expect(oldNames).toHaveLength(2);
            await page.getByTestId("skipTutorial").click();
            await expect.poll(() => deletions).toBeGreaterThan(0);
            // Unmount the skipping tutorial while its cleanup is still awaited.
            await page.setViewportSize({ width: 900, height: 900 });
            await expect(page.getByTestId("tutorialSpotlight")).toHaveCount(0);
            await page.setViewportSize({ width: 1440, height: 900 });
            await page.getByTestId("settings").click();
            await page.getByTestId("settingsTabBrowser").click();
            await page.getByTestId("replayTutorial").click();
            await expect(page).toHaveURL(/\/graph/, { timeout: 30000 });
            release();
            await Promise.all(routes);
            await tutorial.waitForStep("Welcome to FalkorDB Browser", 30000);
            await expect.poll(async () => (await apiCall.getGraphs()).opts.some(name => oldNames.includes(name)), { timeout: 30000 }).toBe(false);
            await tutorial.clickNextButton();
            await tutorial.waitForStep("Select a Graph");
            // Skip saved the flag when clicked; Replay cleared it, and the late cleanup must not set it again.
            expect(await page.evaluate(() => localStorage.getItem("tutorial"))).not.toBe("false");
        } finally {
            release();
            await Promise.all(routes);
        }
    });

    test("@admin closing the tab right after Skip keeps the tutorial dismissed and reclaims its graphs", async ({ page }) => {
        test.setTimeout(120_000);
        // Seeded once per profile: an init script that rewrites `tutorial` on every
        // load would hide whether Skip persisted it.
        await page.context().addInitScript(() => {
            if (localStorage.getItem("e2eSeeded")) return;
            localStorage.removeItem("tutorial");
            localStorage.setItem("whatsNewSeen", "v9999.0.0");
            localStorage.setItem("e2eSeeded", "true");
        });
        const created = new Set<string>();
        const trackCreates = (target: Page) => target.on("request", request => {
            const { pathname } = new URL(request.url());
            if (request.method() === "POST" && pathname.startsWith("/api/graph/tutorial-social-")
                && getQueryRequestParam(request, "query")?.includes("CREATE")) {
                created.add(decodeURIComponent(pathname.split("/")[3]));
            }
        });
        // Skip's cleanup reads the graph list before its first DELETE, so holding
        // every list read after the click keeps all DELETEs unsent until the tab is gone.
        let leaving = false;
        let release!: () => void;
        const gate = new Promise<void>(resolve => { release = resolve; });
        const held: Promise<void>[] = [];
        await page.route("**/api/graph", route => {
            if (!leaving || route.request().method() !== "GET") return route.fallback();
            // The page is closed by then, so releasing the request may fail.
            const pending = gate.then(() => route.continue()).catch(() => undefined);
            held.push(pending);
            return pending;
        });
        // Which tab sent a DELETE for a tutorial graph: the scenario is only the reported one if the
        // original tab sent none before it closed, and the reopened tab is what removed the graphs.
        const deletes = { original: [] as string[], reopened: [] as string[] };
        const trackDeletes = (target: Page, sent: string[]) => target.on("request", request => {
            const { pathname } = new URL(request.url());
            if (request.method() === "DELETE" && pathname.startsWith("/api/graph/tutorial-social-")) {
                sent.push(decodeURIComponent(pathname.split("/")[3]));
            }
        });
        trackCreates(page);
        trackDeletes(page, deletes.original);
        const reopened = await page.context().newPage();
        trackCreates(reopened);
        trackDeletes(reopened, deletes.reopened);
        try {
            await page.goto(urls.graphUrl);
            await new TutorialPanel(page).waitForStep("Welcome to FalkorDB Browser", 30000);
            expect(await readOwnedTutorialGraphs(page)).toHaveLength(2);
            expect(created.size).toBe(2);
            leaving = true;
            await page.getByTestId("skipTutorial").click();
            await expect.poll(() => held.length).toBeGreaterThan(0);
            expect(deletes.original, "the original tab must not have sent a DELETE before it closed").toEqual([]);
            await page.close();

            await reopened.goto(urls.graphUrl);
            await expect(reopened.getByTestId("selectGraph")).toBeVisible({ timeout: 30000 });
            await expect(reopened.getByTestId("tutorialSpotlight")).toHaveCount(0);
            expect(await reopened.evaluate(() => localStorage.getItem("tutorial"))).toBe("false");
            await expect.poll(async () => (await apiCall.getGraphs()).opts.some(name => created.has(name)), { timeout: 30000 }).toBe(false);
            expect(created.size).toBe(2);
            expect(new Set(deletes.reopened), "the reopened tab reclaimed exactly the abandoned pair").toEqual(created);
            expect(deletes.original).toEqual([]);
        } finally {
            release();
            await Promise.all(held);
            // Live graph pages poll graph info and can recreate a deleted graph.
            await page.close();
            await reopened.close();
            await removeTutorialGraphs(apiCall, created);
        }
    });

    test("@admin Skip still cleans up and closes when the dismissal cannot be saved", async ({ page }) => {
        test.setTimeout(90_000);
        await page.context().addInitScript(() => {
            if (localStorage.getItem("e2eSeeded")) return;
            localStorage.removeItem("tutorial");
            localStorage.setItem("whatsNewSeen", "v9999.0.0");
            localStorage.setItem("e2eSeeded", "true");
            const nativeSetItem = Storage.prototype.setItem;
            Storage.prototype.setItem = function setItem(key: string, value: string) {
                if (key === "tutorial") throw new DOMException("The quota has been exceeded.", "QuotaExceededError");
                return nativeSetItem.call(this, key, value);
            };
        });
        // Tracked from the requests before navigating, so a setup that stalls still leaves exact names to remove.
        const names = new Set<string>();
        page.on("request", request => {
            const { pathname } = new URL(request.url());
            if (request.method() === "POST" && pathname.startsWith("/api/graph/tutorial-social-")
                && getQueryRequestParam(request, "query")?.includes("CREATE")) {
                names.add(decodeURIComponent(pathname.split("/")[3]));
            }
        });
        try {
            await page.goto(urls.graphUrl);
            await new TutorialPanel(page).waitForStep("Welcome to FalkorDB Browser", 30000);
            expect(await readOwnedTutorialGraphs(page)).toHaveLength(2);
            expect(names.size).toBe(2);
            await page.getByTestId("skipTutorial").click();
            await expect(page.getByTestId("tutorialSpotlight")).toHaveCount(0);
            await expect.poll(async () => (await apiCall.getGraphs()).opts.some(name => names.has(name)), { timeout: 30000 }).toBe(false);
        } finally {
            await page.close();
            await removeTutorialGraphs(apiCall, names);
        }
    });

    test("@admin late tutorial background reads cannot recreate a deleted sample", async ({ page }) => {
        const name = `tutorial-social-demo-${getRandomString("late-read").replaceAll("_", "-")}`;
        await apiCall.runQuery(name, "CREATE (:Mine)");
        const removed = await page.request.delete(`${urls.api.graphUrl}${name}`, {
            headers: { Origin: new URL(urls.localHost).origin },
        });
        expect(removed.ok()).toBe(true);
        for (const suffix of ["/info?type=(label)", "/info?type=(property%20key)", "/0", "/count", "/count/nodes", "/count/edges", "?query=RETURN%201&readOnly=true"]) {
            const response = await page.request.get(`${urls.api.graphUrl}${name}${suffix}`);
            if (suffix.startsWith("?") || suffix.startsWith("/count")) {
                expect(await response.text()).toContain("event: error");
            } else {
                expect(response.status()).toBe(400);
            }
            expect((await apiCall.getGraphs()).opts).not.toContain(name);
        }
    });

    test("@admin setup completion stays with its original ownership record after switching away", async () => {
        test.setTimeout(60_000);
        await browser.createNewPage(TutorialPanel);
        const page = await browser.getPage();
        const connections = await mockTutorialConnectionSwitches(page);
        const scope = `${connections.first.host}:${connections.first.port}:${connections.first.username || "default"}:`;
        let release!: () => void;
        const gate = new Promise<void>(resolve => { release = resolve; });
        const createdNames: string[] = [];
        const routes: Promise<void>[] = [];
        await page.route("**/api/DBVersion", route => route.request().headers()["x-connection-id"] === connections.second.id
            ? route.fulfill({ status: 503, json: { message: "Second connection cannot allocate tutorial samples" } })
            : route.continue());
        await page.route("**/api/graph/tutorial-social-*", route => {
            if (!getQueryRequestParam(route.request(), "query")?.includes("CREATE")) return route.fallback();
            const name = decodeURIComponent(new URL(route.request().url()).pathname.split("/")[3]);
            createdNames.push(name);
            const pending = (async () => {
                await gate;
                await apiCall.runQuery(name, "CREATE (:Mine)");
                await route.fulfill({ contentType: "text/event-stream", body: "event: result\ndata: {}\n\n" });
            })();
            routes.push(pending);
            return pending;
        });
        await page.addInitScript(() => localStorage.setItem("tutorial", "true"));
        try {
            await page.goto(urls.graphUrl);
            await expect.poll(() => createdNames.length, { timeout: 30000 }).toBe(2);
            await connections.switchTo(connections.second, true);
            release();
            await Promise.all(routes);
            await expect.poll(() => page.evaluate(scope => {
                const ownerId = sessionStorage.getItem("tutorialDemoOwnerId");
                const stored = localStorage.getItem(`${scope}tutorialDemoGraphOwnership:${ownerId}`);
                if (!stored) throw new Error("Original setup ownership was lost");
                return (JSON.parse(stored) as { pendingNames: string[] }).pendingNames;
            }, scope), { timeout: 30000 }).toEqual([]);
        } finally {
            release();
            await Promise.all(routes);
            await browser.closeBrowser();
            for (const name of createdNames) {
                const { message } = await apiCall.removeGraph(name, "admin");
                expect(message).toMatch(/deleted|empty key/);
            }
        }
    });

    test("@admin switching connections after Welcome restarts the tutorial on the new connection's samples", async () => {
        test.setTimeout(120_000);
        const tutorial = await browser.createNewPage(TutorialPanel);
        await browser.setPageToFullScreen();
        const page = await browser.getPage();
        const connections = await mockTutorialConnectionSwitches(page);
        const scopeOf = (connection: SessionConnection) => `${connection.host}:${connection.port}:${connection.username || "default"}:`;
        const ownedNames = (scope: string) => page.evaluate(scope => {
            const ownerId = sessionStorage.getItem("tutorialDemoOwnerId");
            const stored = ownerId ? localStorage.getItem(`${scope}tutorialDemoGraphOwnership:${ownerId}`) : null;
            return stored ? (JSON.parse(stored) as { names: string[] }).names : [];
        }, scope);
        await page.addInitScript(() => localStorage.setItem("tutorial", "true"));
        await page.goto(urls.graphUrl);
        await tutorial.waitForStep("Welcome to FalkorDB Browser", 30000);
        const firstNames = await ownedNames(scopeOf(connections.first));
        expect(firstNames).toHaveLength(2);

        // Anything the tutorial asks of the first connection's samples from now
        // on would be the stale tutorial walking the new server.
        const staleRequests: string[] = [];
        page.on("request", request => {
            const { pathname } = new URL(request.url());
            if (firstNames.some(name => pathname === `/api/graph/${name}` || pathname.startsWith(`/api/graph/${name}/`))) staleRequests.push(request.url());
        });

        await connections.switchTo(connections.second, true);
        await expect.poll(() => ownedNames(scopeOf(connections.second)), { timeout: 30000 }).toHaveLength(2);
        const secondNames = await ownedNames(scopeOf(connections.second));
        expect(secondNames.filter(name => firstNames.includes(name))).toEqual([]);
        // The old samples stay recorded where they were made, for that
        // connection's next recovery to reclaim.
        expect(await ownedNames(scopeOf(connections.first))).toEqual(firstNames);

        await tutorial.waitForStep("Welcome to FalkorDB Browser", 30000);
        await tutorial.clickNextButton();
        await tutorial.waitForStep("Select a Graph");
        await tutorial.clickTutorialTarget('[data-testid="selectGraph"]');
        await tutorial.waitForStep("Manage Graphs");
        await expect(page.getByTestId(`selectGraph${secondNames[0]}Button`)).toBeVisible();
        await expect(page.getByTestId(`selectGraph${firstNames[0]}Button`)).toHaveCount(0);
        await tutorial.clickTutorialTarget('[data-testid="manageGraphs"]');
        await tutorial.waitForStep("Manage Graphs Window");
        await tutorial.clickNextButton();
        await tutorial.waitForStep("Close Manage Graphs Window");
        await tutorial.clickTutorialTarget('[data-testid="closeManage"]');
        await tutorial.waitForStep("Select a Demo Graph");
        await tutorial.clickTutorialTarget(`[data-testid="selectGraph${secondNames[0]}Button"]`);
        await tutorial.waitForStep("Graph Info Panel");
        expect(staleRequests).toEqual([]);
    });

    test("@admin closing retains pending ownership while reclaiming confirmed abandoned samples", async () => {
        test.setTimeout(60_000);
        const suffix = getRandomString("pending-close").replaceAll("_", "-");
        const abandonedOwner = `owner-${suffix}`;
        const abandonedGraph = `tutorial-social-demo-${suffix}`;
        const scope = "localhost:6379:default:";
        await apiCall.runQuery(abandonedGraph, "CREATE (:Mine)");
        const tutorial = await browser.createNewPage(TutorialPanel);
        const page = await browser.getPage();
        await page.addInitScript(() => localStorage.setItem("tutorial", "true"));
        try {
            await page.goto(urls.graphUrl);
            await tutorial.waitForStep("Welcome to FalkorDB Browser", 30000);
            const pendingGraph = await page.evaluate(({ abandonedOwner, abandonedGraph, scope }) => {
                const owner = sessionStorage.getItem("tutorialDemoOwnerId");
                const key = `${scope}tutorialDemoGraphOwnership:${owner}`;
                const stored = localStorage.getItem(key);
                if (!owner || !stored) throw new Error("Missing active tutorial ownership");
                const ownership = JSON.parse(stored) as { names: string[]; pendingNames: string[] };
                const pending = ownership.names[0];
                if (!pending) throw new Error("Missing tutorial graph");
                ownership.pendingNames = [pending];
                localStorage.setItem(key, JSON.stringify(ownership));
                localStorage.setItem(`${scope}tutorialDemoGraphOwnership:${abandonedOwner}`, JSON.stringify({
                    scope, ownerId: abandonedOwner, names: [abandonedGraph], pendingNames: [],
                    lastActiveAt: Date.now() - 25 * 60 * 60 * 1000,
                }));
                return pending;
            }, { abandonedOwner, abandonedGraph, scope });
            const pendingDeletes: string[] = [];
            await page.route(url => url.pathname === `/api/graph/${encodeURIComponent(pendingGraph)}` && url.search === "", route => {
                if (route.request().method() === "DELETE") pendingDeletes.push(route.request().url());
                return route.continue();
            });
            expect((await apiCall.getGraphs()).opts).toContain(abandonedGraph);
            await page.evaluate(() => {
                (window as Window & { tutorialCleanupFailureSeen?: boolean }).tutorialCleanupFailureSeen = false;
                const observer = new MutationObserver(() => {
                    if (document.body.textContent?.includes("Tutorial cleanup failed")) {
                        (window as Window & { tutorialCleanupFailureSeen?: boolean }).tutorialCleanupFailureSeen = true;
                    }
                });
                observer.observe(document.body, { childList: true, subtree: true, characterData: true });
            });
            await tutorial.skip();
            await expect(page.getByText("Tutorial samples retained", { exact: true })).toBeVisible();
            await expect.poll(async () => (await apiCall.getGraphs()).opts.includes(abandonedGraph), { timeout: 30000 }).toBe(false);
            await expect(page.getByText("Tutorial cleanup failed", { exact: true })).toHaveCount(0);
            expect(await page.evaluate(() => (window as Window & { tutorialCleanupFailureSeen?: boolean }).tutorialCleanupFailureSeen)).toBe(false);
            expect(pendingDeletes).toEqual([]);
            expect((await apiCall.getGraphs()).opts).toContain(pendingGraph);
            expect(await page.evaluate(scope => {
                const owner = sessionStorage.getItem("tutorialDemoOwnerId");
                const stored = localStorage.getItem(`${scope}tutorialDemoGraphOwnership:${owner}`);
                return stored ? (JSON.parse(stored) as { pendingNames: string[] }).pendingNames : [];
            }, scope)).toContain(pendingGraph);
        } finally {
            const { message } = await apiCall.removeGraph(abandonedGraph, "admin");
            expect(message).toMatch(/deleted|empty key/);
        }
    });

    test("@admin closing reports pending ownership even when cleanup verification fails", async () => {
        test.setTimeout(60_000);
        const scope = "localhost:6379:default:";
        const tutorial = await browser.createNewPage(TutorialPanel);
        const page = await browser.getPage();
        await page.addInitScript(() => localStorage.setItem("tutorial", "true"));
        let failVerification = false;
        await page.route(url => url.pathname === "/api/graph", route => {
            if (failVerification && route.request().method() === "GET") {
                failVerification = false;
                return route.fulfill({ status: 503, json: { message: "Graph list unavailable" } });
            }
            return route.continue();
        });
        await page.goto(urls.graphUrl);
        await tutorial.waitForStep("Welcome to FalkorDB Browser", 30000);
        const pendingGraph = await page.evaluate(scope => {
            const owner = sessionStorage.getItem("tutorialDemoOwnerId");
            const key = `${scope}tutorialDemoGraphOwnership:${owner}`;
            const stored = localStorage.getItem(key);
            if (!owner || !stored) throw new Error("Missing active tutorial ownership");
            const ownership = JSON.parse(stored) as { names: string[]; pendingNames: string[] };
            const pending = ownership.names[0];
            if (!pending) throw new Error("Missing tutorial graph");
            ownership.pendingNames = [pending];
            localStorage.setItem(key, JSON.stringify(ownership));
            return pending;
        }, scope);
        failVerification = true;
        await tutorial.skip();
        await expect(page.getByText("Tutorial cleanup failed", { exact: true }).first()).toBeVisible();
        await expect(page.getByTestId("toast-description")).toContainText("Unconfirmed samples were retained for manual verification");
        expect((await apiCall.getGraphs()).opts).toContain(pendingGraph);
    });

    test("@admin closing the tutorial cannot restore and recreate another owner's reclaimed sample", async () => {
        test.setTimeout(60_000);
        const suffix = getRandomString("snapshot").replaceAll("_", "-");
        const ownerId = `owner-${suffix}`;
        const name = `tutorial-social-demo-${suffix}`;
        const scope = "localhost:6379:default:";
        const ownershipKey = `${scope}${tutorialDemoOwnershipKey(ownerId)}`;
        await apiCall.runQuery(name, "CREATE (:Mine)");
        const tutorial = await browser.createNewPage(TutorialPanel);
        const page = await browser.getPage();
        const visibleNames = new Set([name]);
        const staleQueries: string[] = [];
        let failCleanup = true;
        let deleted = false;
        await page.route(url => url.pathname === "/api/graph", async route => {
            const response = await route.fetch();
            const { opts } = await response.json() as { opts: string[] };
            await route.fulfill({ json: { opts: opts.filter(option => visibleNames.has(option)) } });
        });
        await page.route(url => url.pathname.startsWith("/api/graph/tutorial-social-"), async route => {
            const request = route.request();
            const url = new URL(request.url());
            const graph = decodeURIComponent(url.pathname.split("/")[3]);
            if (graph === name && request.method() === "DELETE") {
                if (failCleanup) return route.fulfill({ status: 503, json: { message: "Held abandoned sample" } });
                const response = await route.fetch();
                deleted = response.ok();
                return route.fulfill({ response });
            }
            if (getQueryRequestParam(request, "query")?.includes("CREATE")) visibleNames.add(graph);
            if (graph === name && deleted) {
                staleQueries.push(request.url());
                return route.fulfill({ status: 400, json: { message: "Reclaimed sample must not be queried" } });
            }
            return route.continue();
        });
        await page.addInitScript(({ ownerId, name, scope, ownershipKey }) => {
            localStorage.setItem("tutorial", "true");
            if (localStorage.getItem(ownershipKey) === null) {
                localStorage.setItem(ownershipKey, JSON.stringify({
                    scope, ownerId, names: [name], pendingNames: [], lastActiveAt: Date.now() - 25 * 60 * 60 * 1000,
                }));
            }
        }, { ownerId, name, scope, ownershipKey });
        try {
            await page.goto(urls.graphUrl);
            await tutorial.waitForStep("Welcome to FalkorDB Browser", 30000);
            failCleanup = false;
            await page.clock.install();
            await page.getByTestId("skipTutorial").click();
            await expect(page.getByTestId("tutorialSpotlight")).toBeHidden({ timeout: 30000 });
            await page.clock.runFor(1000);
            expect(deleted).toBe(true);
            expect(staleQueries).toEqual([]);
            expect((await apiCall.getGraphs()).opts).not.toContain(name);
            await expect(page.getByTestId("selectGraph")).toBeDisabled();
            await expect(page.getByTestId(`selectGraph${name}Button`)).toHaveCount(0);
        } finally {
            await browser.closeBrowser();
            const { message } = await apiCall.removeGraph(name, "admin");
            expect(message).toMatch(/deleted|empty key/);
        }
    });

    test("@admin startup cleanup precedes restored and auto-selected tutorial graph queries", async () => {
        test.setTimeout(60_000);
        const suffix = getRandomString("restored").replaceAll("_", "-");
        const ownerId = `owner-${suffix}`;
        const name = `tutorial-social-demo-${suffix}`;
        const scope = "localhost:6379:default:";
        const ownershipKey = `${scope}${tutorialDemoOwnershipKey(ownerId)}`;
        const tab = forStorage({ ...createTab(), graphName: name, query: "MATCH (n) RETURN n" });
        await apiCall.runQuery(name, "CREATE (:Mine)");
        await browser.createNewPage(TutorialPanel);
        const page = await browser.getPage();
        let release!: () => void;
        const gate = new Promise<void>(resolve => { release = resolve; });
        let started!: () => void;
        const deletionStarted = new Promise<void>(resolve => { started = resolve; });
        let finished!: () => void;
        const deletionFinished = new Promise<void>(resolve => { finished = resolve; });
        let deletionPending = false;
        const queries: string[] = [];
        let listReads = 0;
        let deleted = false;
        await page.route(url => url.pathname === "/api/graph", route => {
            listReads += 1;
            return route.fulfill({ json: { opts: deleted ? [] : [name] } });
        });
        await page.route(url => url.pathname === `/api/graph/${name}` || url.pathname.startsWith(`/api/graph/${name}/`), async route => {
            if (route.request().method() === "DELETE") {
                deletionPending = true;
                started();
                try {
                    await gate;
                    const response = await route.fetch();
                    deleted = response.ok();
                    await route.fulfill({ response });
                    return;
                } finally {
                    finished();
                }
            }
            queries.push(route.request().url());
            return route.fulfill({ status: 400, json: { message: "Unexpected query during tutorial recovery" } });
        });
        await page.addInitScript(({ ownershipKey, ownerId, name, scope, tab, tabsKey }) => {
            localStorage.setItem("tutorial", "false");
            localStorage.setItem("refreshInterval", "1");
            localStorage.setItem(ownershipKey, JSON.stringify({
                scope, ownerId, names: [name], pendingNames: [], lastActiveAt: Date.now() - 25 * 60 * 60 * 1000,
            }));
            localStorage.setItem(`${scope}${tabsKey}`, JSON.stringify({ tabs: [tab], activeTabId: tab.id }));
        }, { ownershipKey, ownerId, name, scope, tab, tabsKey: TABS_STORAGE_KEY });
        try {
            await page.goto(`${urls.graphUrl}?tab=${tab.id}`);
            await deletionStarted;
            const readsBeforePolling = listReads;
            await page.clock.install();
            await page.clock.runFor(2000);
            expect(listReads).toBe(readsBeforePolling);
            expect(queries).toEqual([]);
            release();
            await expect.poll(() => page.evaluate(key => localStorage.getItem(key), ownershipKey)).toBeNull();
            await expect(page.getByRole("tab", { name: "No Graph Selected", exact: true })).toBeVisible();
            expect(queries).toEqual([]);
            expect((await apiCall.getGraphs()).opts).not.toContain(name);
        } finally {
            release();
            if (deletionPending) await deletionFinished;
            await browser.closeBrowser();
            const { message } = await apiCall.removeGraph(name, "admin");
            expect(message).toMatch(/deleted|empty key/);
        }
    });

    for (const failedVerification of [false, true, "stalled"] as const) {
        test(`@admin cleanup verifies offloaded tutorial samples (failed verification ${failedVerification})`, async () => {
            test.setTimeout(60_000);
            const suffix = getRandomString("offloaded").replaceAll("_", "-");
            const ownerId = `owner-${suffix}`;
            const name = `tutorial-social-demo-${suffix}`;
            const scope = "localhost:6379:default:";
            const ownershipKey = `${scope}${tutorialDemoOwnershipKey(ownerId)}`;
            await browser.createNewPage(TutorialPanel);
            const page = await browser.getPage();
            let exists = true;
            let deletes = 0;
            let stubReads = 0;
            let listReads = 0;
            await page.route(url => url.pathname === "/api/graph", route => {
                listReads += 1;
                return route.fulfill({ json: { opts: [] } });
            });
            await page.route("**/api/DBVersion", route =>
                route.fulfill({ json: { result: ["graph", 999999], enterprise: true } }));
            await page.route("**/api/graph/stubs", route => {
                stubReads += 1;
                if (failedVerification === "stalled") return;
                return failedVerification
                    ? route.fulfill({ status: 503, json: { message: "Unavailable stubs" } })
                    : route.fulfill({ json: { stubs: exists ? [name] : [] } });
            });
            await page.route(url => url.pathname === `/api/graph/${name}`, route => {
                if (route.request().method() !== "DELETE") return route.continue();
                deletes += 1;
                exists = false;
                return route.fulfill({ json: { message: `${name} graph deleted` } });
            });
            await page.addInitScript(({ ownershipKey, ownerId, name, scope }) => {
                localStorage.setItem("tutorial", "false");
                localStorage.setItem(ownershipKey, JSON.stringify({
                    scope, ownerId, names: [name], pendingNames: [], lastActiveAt: Date.now() - 25 * 60 * 60 * 1000,
                }));
            }, { ownershipKey, ownerId, name, scope });
            await page.goto(urls.graphUrl);
            if (failedVerification) {
                await expect(page.getByText("Tutorial cleanup failed", { exact: true })).toBeVisible({ timeout: 30000 });
                expect(deletes).toBe(0);
                expect(await page.evaluate(key => localStorage.getItem(key), ownershipKey)).not.toBeNull();
                await expect.poll(() => listReads, { timeout: 30000 }).toBeGreaterThan(1);
            } else {
                await expect.poll(() => deletes, { timeout: 30000 }).toBe(1);
                await expect.poll(() => page.evaluate(key => localStorage.getItem(key), ownershipKey)).toBeNull();
                expect(exists).toBe(false);
            }
            expect(stubReads).toBeGreaterThan(0);
        });
    }

    test("@admin tutorial selection targets its owned sample, not an offloaded user graph", async () => {
        test.setTimeout(60_000);
        const tutorial = await browser.createNewPage(TutorialPanel);
        const page = await browser.getPage();
        const unowned = "tutorial-social-demo-00000000-user";
        const unownedQueries: string[] = [];
        await page.route("**/api/DBVersion", route => route.fulfill({ json: { result: ["graph", 999999], enterprise: true } }));
        await page.route("**/api/graph/stubs", route => route.fulfill({ json: { stubs: [unowned] } }));
        await page.route(url => url.pathname === `/api/graph/${unowned}` || url.pathname.startsWith(`/api/graph/${unowned}/`), route => {
            unownedQueries.push(route.request().url());
            return route.fulfill({ status: 400, json: { message: "Must not query the unowned graph" } });
        });
        await page.goto(urls.graphUrl);
        await tutorial.changeLocalStorage("true");
        await page.reload();
        let completed = false;
        try {
            await tutorial.waitForStep("Welcome to FalkorDB Browser", 30000);
            await tutorial.clickNextButton();
            await tutorial.waitForStep("Select a Graph");
            await tutorial.clickTutorialTarget('[data-testid="selectGraph"]');
            await tutorial.waitForStep("Manage Graphs");
            await tutorial.clickTutorialTarget('[data-testid="manageGraphs"]');
            await tutorial.waitForStep("Manage Graphs Window");
            await tutorial.clickNextButton();
            await tutorial.waitForStep("Close Manage Graphs Window");
            await tutorial.clickTutorialTarget('[data-testid="closeManage"]');
            await tutorial.waitForStep("Select a Demo Graph");
            await expect(page.getByTestId(`selectGraph${unowned}Button`)).toHaveCount(0);
            const option = page.locator('[data-testid^="selectGraphtutorial-social-demo-"][data-testid$="Button"]').first();
            const optionId = await option.getAttribute("data-testid");
            if (!optionId) throw new Error("Owned tutorial sample option is missing");
            await tutorial.clickTutorialTarget(`[data-testid="${optionId}"]`);
            await tutorial.waitForStep("Graph Info Panel");
            await expect(page.getByTestId("selectGraph")).toContainText(optionId.slice("selectGraph".length, -"Button".length));
            expect(unownedQueries).toEqual([]);
            completed = true;
        } finally {
            if (completed) {
                await page.getByTestId("skipTutorial").click();
                await expect(page.getByTestId("tutorialSpotlight")).toBeHidden({ timeout: 30000 });
            }
        }
    });

    test("@admin ordinary startup does not wait for tutorial capabilities without ownership records", async () => {
        const tutorial = await browser.createNewPage(TutorialPanel);
        const page = await browser.getPage();
        await page.route("**/api/DBVersion", route => route.fulfill({ status: 503, json: { message: "Capability probe unavailable" } }));
        let listReads = 0;
        await page.route(url => url.pathname === "/api/graph", route => {
            listReads += 1;
            return route.fulfill({ json: { opts: [] } });
        });
        await page.addInitScript(() => {
            if (localStorage.getItem("tutorial") === null) localStorage.setItem("tutorial", "false");
        });
        await page.goto(urls.graphUrl);
        await expect.poll(() => listReads, { timeout: 8000 }).toBeGreaterThan(0);
        await tutorial.changeLocalStorage("true");
        await page.reload();
        await expect(page.getByText("Tutorial unavailable", { exact: true })).toBeVisible({ timeout: 8000 });
        await expect(page.getByTestId("skipTutorial")).toBeHidden();
    });

    for (const ownRecord of [false, true]) {
    test(`@admin startup retains pending tutorial ownership without repeated notices (own record ${ownRecord})`, async () => {
        test.setTimeout(60_000);
        const ownerId = `pending-${getRandomString("owner").replaceAll("_", "-")}`;
        const pendingGraph = `tutorial-social-demo-${getRandomString("pending").replaceAll("_", "-")}`;
        const scope = "localhost:6379:default:";
        const ownershipKey = `${scope}tutorialDemoGraphOwnership:${ownerId}`;
        let bodyPassed = false;

        try {
            await browser.createNewPage(TutorialPanel);
            const page = await browser.getPage();
            await page.addInitScript(({ ownerId, pendingGraph, scope, ownRecord }) => {
                localStorage.setItem("tutorial", "false");
                if (ownRecord) sessionStorage.setItem("tutorialDemoOwnerId", ownerId);
                localStorage.setItem(`${scope}tutorialDemoGraphOwnership:${ownerId}`, JSON.stringify({
                    scope,
                    ownerId,
                    names: [pendingGraph],
                    pendingNames: [pendingGraph],
                    lastActiveAt: Date.now() - 25 * 60 * 60 * 1000,
                }));
            }, { ownerId, pendingGraph, scope, ownRecord });
            await page.goto(urls.graphUrl);

            await expect(page.getByText("Tutorial samples retained", { exact: true })).toBeVisible({ timeout: 30000 });
            await expect(page.getByText("Tutorial cleanup failed", { exact: true })).toHaveCount(0);
            expect((await apiCall.getGraphs()).opts).not.toContain(pendingGraph);
            expect(await page.evaluate(key => localStorage.getItem(key), ownershipKey)).not.toBeNull();

            await apiCall.runQuery(pendingGraph, "CREATE (:Late {keep: true})");
            await page.reload();

            await expect(page.getByTestId("selectGraph")).toBeEnabled({ timeout: 30000 });
            await expect(page.getByText("Tutorial samples retained", { exact: true })).toHaveCount(0);
            await expect(page.getByText("Tutorial cleanup failed", { exact: true })).toHaveCount(0);
            expect((await apiCall.getGraphs()).opts).toContain(pendingGraph);
            const result = await apiCall.runQuery(pendingGraph, "MATCH (n:Late {keep: true}) RETURN count(n) AS c");
            expect(Number(result.data[0].c)).toBe(1);
            expect(await page.evaluate(key => localStorage.getItem(key), ownershipKey)).not.toBeNull();
            bodyPassed = true;
        } finally {
            try {
                await browser.closeBrowser();
                const { message } = await apiCall.removeGraph(pendingGraph, "admin");
                if (!message.includes("deleted") && !message.includes("empty key")) {
                    throw new Error(`Failed to remove pending tutorial test graph ${pendingGraph}: ${message}`);
                }
            } catch (error) {
                if (bodyPassed) throw error;
                console.error("Pending tutorial fixture cleanup failed after the original test failure", error);
            }
        }
    });
    }

    test("@admin the tutorial leaves user graphs named social-demo and social-demo-test untouched", async ({ browserName }) => {
        // These names are fixed, so every browser project would share them.
        test.skip(browserName !== "chromium", "Runs in one project to avoid sharing fixed graph names");
        test.setTimeout(120_000);

        const userGraphs = ["social-demo", "social-demo-test"];
        const { opts: existingGraphs } = await apiCall.getGraphs();
        await browser.createNewPage(TutorialPanel);
        const page = await browser.getPage();
        const versionResponse = await page.request.get(`${urls.localHost}/api/DBVersion`);
        expect(versionResponse.ok(), "Verify offload capabilities before touching fixed graph names").toBe(true);
        const version: { result?: unknown; enterprise?: unknown } = await versionResponse.json();
        if (!Array.isArray(version.result) || version.result[0] !== "graph" || typeof version.result[1] !== "number" || typeof version.enterprise !== "boolean") {
            throw new Error("Cannot verify fixed-name fixture safety without graph capabilities");
        }
        if (version.enterprise && version.result[1] >= GRAPH_OFFLOAD_VERSION_THRESHOLD) {
            const stubsResponse = await page.request.get(`${urls.localHost}/api/graph/stubs`);
            expect(stubsResponse.ok(), "Verify offloaded graphs before touching fixed graph names").toBe(true);
            const { stubs }: { stubs?: unknown } = await stubsResponse.json();
            if (!Array.isArray(stubs) || !stubs.every((name): name is string => typeof name === "string")) {
                throw new Error("Cannot verify fixed-name fixture safety without a valid offloaded graph list");
            }
            existingGraphs.push(...stubs);
        }
        test.skip(
            userGraphs.some(name => existingGraphs.includes(name)),
            "A real graph already uses a fixed demo name; leave it alone"
        );

        for (const name of userGraphs) {
            await apiCall.runQuery(name, "CREATE (:Mine {keep: true})");
        }

        try {
            const tutorial = await browser.createNewPage(TutorialPanel, urls.graphUrl);
            await browser.setPageToFullScreen();
            await tutorial.changeLocalStorage("true");
            // A reload would keep any ?graph= the app wrote for an auto-selected graph,
            // and a share link holds the tutorial back.
            await browser.navigateTo(urls.graphUrl);
            await tutorial.waitForStep("Welcome to FalkorDB Browser");
            await tutorial.skip();

            const { opts: graphsAfter } = await apiCall.getGraphs();
            expect(graphsAfter).toEqual(expect.arrayContaining(userGraphs));
            for (const name of userGraphs) {
                const result = await apiCall.runQuery(
                    name,
                    "MATCH (n) RETURN count(n) AS total, sum(CASE WHEN n:Mine THEN 1 ELSE 0 END) AS mine"
                );
                expect(Number(result.data[0].total)).toBe(1);
                expect(Number(result.data[0].mine)).toBe(1);
            }
        } finally {
            await browser.closeBrowser();
            for (const name of userGraphs) {
                const { message } = await apiCall.removeGraph(name, "admin");
                expect(message).toMatch(/deleted|empty key/);
            }
        }
    });

    test("@admin walk through the entire tutorial and verify user data is restored", async () => {
        // Increase timeout — tutorial walkthrough involves many UI interactions
        test.setTimeout(180_000);

        // 1. Create a user graph before the tutorial so we can verify restoration
        await apiCall.addGraph(userGraph);

        // Get the list of graphs before tutorial starts
        const tutorial = await browser.createNewPage(TutorialPanel, urls.graphUrl);
        await browser.setPageToFullScreen();
        await tutorial.waitForPageIdle();

        const graphsBefore = await tutorial.getGraphList();
        expect(graphsBefore).toContain(userGraph);

        // Open a second tab, so the strip the tutorial replaces is one the user
        // can tell apart from the tutorial's own single tab.
        await tutorial.addStripTab();
        const userTabs = 2;
        await expect.poll(() => tutorial.getStripTabCount()).toBe(userTabs);
        // The address bar follows the new blank tab after a short debounce, so the
        // blank tab is the persisted active one; opening the page while a share
        // link is still active would hold the tutorial back.
        await expect(await browser.getPage()).toHaveURL(url => !url.searchParams.has("graph"));

        // 2. Start the tutorial by setting localStorage and reopening the graph page
        await tutorial.changeLocalStorage("true");
        await browser.navigateTo(urls.graphUrl);

        // Step 0: "Preparing Tutorial..." — auto-advances after loading demo graphs
        // Step 1: "Welcome to FalkorDB Browser" — has Next button (no advanceOn)
        await tutorial.waitForStep("Welcome to FalkorDB Browser");
        expect(await tutorial.isTutorialVisible()).toBeTruthy();
        // The tutorial works on a strip of its own — the user's tabs are hidden
        // for its duration, exactly like their graphs.
        expect(await tutorial.getStripTabCount()).toBe(1);
        await tutorial.clickNextButton();

        // Step 2: "Select a Graph" — advanceOn: "click" on selectGraph
        await tutorial.waitForStep("Select a Graph");
        await tutorial.clickTutorialTarget('[data-testid="selectGraph"]');

        // Step 3: "Manage Graphs" — advanceOn: "click" on manageGraphs
        await tutorial.waitForStep("Manage Graphs");
        await tutorial.clickTutorialTarget('[data-testid="manageGraphs"]');

        // Step 4: "Manage Graphs Window" — no advanceOn, has Next button
        await tutorial.waitForStep("Manage Graphs Window");
        await tutorial.clickNextButton();

        // Step 5: "Close Manage Graphs Window" — advanceOn: "click" on closeManage
        await tutorial.waitForStep("Close Manage Graphs Window");
        await tutorial.clickTutorialTarget('[data-testid="closeManage"]');

        // Step 6: "Select a Demo Graph" — advanceOn: "click" on the generated demo graph option
        await tutorial.waitForStep("Select a Demo Graph");
        const page = await browser.getPage();
        const demoOptionSelector = '[data-testid^="selectGraphtutorial-social-demo-"][data-testid$="Button"]';
        const demoOptionId = await page.locator(demoOptionSelector).first().getAttribute("data-testid");
        if (!demoOptionId) throw new Error("Tutorial demo graph option was not found");
        expect(demoOptionId).toMatch(/Button$/);
        const demoGraph = demoOptionId.replace(/^selectGraph/, "").replace(/Button$/, "");
        const demoSuffix = demoGraph.slice("tutorial-social-demo-".length);
        const activeDemoGraphs = [demoGraph, `tutorial-social-test-${demoSuffix}`];
        await tutorial.clickTutorialTarget(demoOptionSelector);

        // Step 7: "Graph Info Panel" — no advanceOn, has Next button
        await tutorial.waitForStep("Graph Info Panel");
        await tutorial.clickNextButton();

        // Step 8: "Open Label Options" — advanceOn: "click" on graphInfoPersonNode
        await tutorial.waitForStep("Open Label Options");
        await tutorial.clickTutorialTarget('[data-testid="graphInfoPersonNode"]');

        // Step 9: "Customize Label Styles" — advanceOn: "click" on customizeStylePerson
        await tutorial.waitForStep("Customize Label Styles");
        await tutorial.clickTutorialTarget('[data-testid="customizeStylePerson"]');

        // Step 10: "Choose Node Color" — advanceOn: "click" on color button
        await tutorial.waitForStep("Choose Node Color");
        await tutorial.clickTutorialTarget('button[aria-label^="Select color"]');

        // Step 11: "Adjust Node Size" — advanceOn: "click" on size button
        await tutorial.waitForStep("Adjust Node Size");
        await tutorial.clickTutorialTarget('button[aria-label^="Select size"]');

        // Step 12: "Save Style Changes" — advanceOn: "click" on saveStyleChanges
        await tutorial.waitForStep("Save Style Changes");
        await tutorial.clickTutorialTarget('[data-testid="saveStyleChanges"]');

        // Step 13: "Get all nodes (*)" — advanceOn: "click" on graphInfoAllNodes
        await tutorial.waitForStep("Get all nodes (*)");
        await tutorial.clickTutorialTarget('[data-testid="graphInfoAllNodes"]');

        // Step 14: "Open Edge Options" — advanceOn: "click" on graphInfoKNOWSEdge
        await tutorial.waitForStep("Open Edge Options");
        await tutorial.waitForTimeout(1000); // Wait for previous query to finish
        await tutorial.clickTutorialTarget('[data-testid="graphInfoKNOWSEdge"]');

        // Step 15: "Customize Edge Styles" — advanceOn: "click" on customizeRelationshipStyleKNOWS
        await tutorial.waitForStep("Customize Edge Styles");
        await tutorial.clickTutorialTarget('[data-testid="customizeRelationshipStyleKNOWS"]');

        // Step 16: "Choose Edge Color" — advanceOn: "click" on color button
        await tutorial.waitForStep("Choose Edge Color");
        await tutorial.clickTutorialTarget('button[aria-label^="Select color"]');

        // Step 17: "Adjust Edge Size" — advanceOn: "click" on size button
        await tutorial.waitForStep("Adjust Edge Size");
        await tutorial.clickTutorialTarget('button[aria-label^="Select size"]');

        // Step 18: "Save Edge Style Changes" — advanceOn: "click" on saveStyleChanges
        await tutorial.waitForStep("Save Edge Style Changes");
        await tutorial.clickTutorialTarget('[data-testid="saveStyleChanges"]');
        // Saving closes the style panel — that is what puts the KNOWS chip back
        // within reach of the next step.
        await expect(tutorial.customizeStyleClose).toHaveCount(0);

        // Step 19: "Reopen Edge Options" — advanceOn: "click" on graphInfoKNOWSEdge
        await tutorial.waitForStep("Reopen Edge Options");
        await tutorial.clickTutorialTarget('[data-testid="graphInfoKNOWSEdge"]');

        // Step 20: "Get KNOWS edge" — advanceOn: "click" on runRelationshipKNOWS
        await tutorial.waitForStep("Get KNOWS edge");
        await tutorial.clickTutorialTarget('[data-testid="runRelationshipKNOWS"]');

        // Step 21: "Query Editor" — advanceOn: "click" on editorRun
        await tutorial.waitForStep("Query Editor");
        await tutorial.waitForTimeout(1000); // Wait for previous query to finish
        await tutorial.clickTutorialTarget('[data-testid="editorRun"]');

        // Step 22: "Graph Visualization" — no advanceOn, has Next button
        await tutorial.waitForStep("Graph Visualization");
        await tutorial.waitForCanvasAnimationToEnd();
        await tutorial.clickNextButton();

        // Step 23: "Expand Node" — no advanceOn, has Next button (forwards events for optional interaction)
        await tutorial.waitForStep("Expand Node");
        // The canvas remains interactive and populated for the optional expand interaction.
        await expect(tutorial.canvasElement).toBeVisible();
        expect((await tutorial.getNodesScreenPositions()).length).toBeGreaterThan(0);
        await tutorial.clickNextButton();

        // Step 24: "Collapse Node" — no advanceOn, has Next button (forwards events for optional interaction)
        await tutorial.waitForStep("Collapse Node");
        await expect(tutorial.canvasElement).toBeVisible();
        expect((await tutorial.getNodesScreenPositions()).length).toBeGreaterThan(0);
        await tutorial.clickNextButton();

        // Step 25: "View Node / Edge Details" — advanceOn: "click", with advanceCondition
        // Click on an actual node so the DataPanel opens reliably.
        await tutorial.waitForStep("View Node / Edge Details");
        const hit = await tutorial.clickCanvasUntilDataPanel();
        expect(hit, "Click fallback: DataPanel never appeared after exhausting all canvas node positions").toBeTruthy();

        // Step 26: "Data Panel" — no advanceOn, has Next button
        await tutorial.waitForStep("Data Panel");
        await tutorial.clickNextButton();

        // Step 27: "Graph Action Toolbar" — no advanceOn, has Next button
        await tutorial.waitForStep("Graph Action Toolbar");
        await tutorial.clickNextButton();

        // Step 28: "Table Results" — advanceOn: "mousedown" on tableTab
        await tutorial.waitForStep("Table Results");
        await tutorial.clickTutorialTarget('[data-testid="tableTab"]');

        // Step 29: "Export Table Results" — no advanceOn, has Next button
        await tutorial.waitForStep("Export Table Results");
        await tutorial.clickNextButton();

        // Step 30: "Query Metadata" — advanceOn: "mousedown" on metadataTab
        await tutorial.waitForStep("Query Metadata");
        await tutorial.clickTutorialTarget('[data-testid="metadataTab"]');

        // Step 31: "Graph Schema" — advanceOn: "mousedown" on schemaTab
        await tutorial.waitForStep("Graph Schema");
        await tutorial.clickTutorialTarget('[data-testid="schemaTab"]');

        // Step 32: "Schema View" — no advanceOn, has Next button
        await tutorial.waitForStep("Schema View");
        await expect(tutorial.schemaView).toBeVisible();
        await tutorial.clickNextButton();

        // Step 33: "Label Properties" — no advanceOn, has Next button
        await tutorial.waitForStep("Label Properties");
        await tutorial.clickNextButton();

        // Step 34: "Query History" — advanceOn: "click" on queryHistory
        await tutorial.waitForStep("Query History");
        await tutorial.clickTutorialTarget('[data-testid="queryHistory"]');

        // Step 35: "Query History Window" — no advanceOn, has Next button
        await tutorial.waitForStep("Query History Window");
        await tutorial.clickNextButton();

        // Step 36: "Close Query History Window" — advanceOn: "click" on queryHistoryCloseButton
        await tutorial.waitForStep("Close Query History Window");
        await tutorial.clickTutorialTarget('[data-testid="queryHistoryCloseButton"]');

        // Track 4: Layouts and canvas actions

        // Step 37: "Graph View" — advanceOn: "mousedown" on graphTab
        await tutorial.waitForStep("Graph View");
        await tutorial.clickTutorialTarget('[data-testid="graphTab"]');

        // Step 38: "Open Layout Dropdown" — advanceOn: "click" on layoutControl
        await tutorial.waitForStep("Open Layout Dropdown");
        await tutorial.clickTutorialTarget('[data-testid="layoutControl"]');

        // Step 39: "Hover Tree" — advanceOn: "pointermove" on layoutTreeSub, advanceCondition checks sub-content
        await tutorial.waitForStep("Hover Tree");
        await tutorial.hoverTutorialTarget(
            '[data-testid="layoutTreeSub"]',
            "Select Tree Direction",
            '[data-testid="layoutTreeDirection-td"]'
        );

        // Step 40: "Select Tree Direction" — advanceOn: "click" on layoutTreeDirection-td, passthrough
        await tutorial.waitForStep("Select Tree Direction");
        await tutorial.clickTutorialTarget('[data-testid="layoutTreeDirection-td"]');

        // Step 41: "Tree Layout Active" — no advanceOn, has Next button
        await tutorial.waitForStep("Tree Layout Active");
        await expect(tutorial.layoutControl).toContainText("Tree");
        await tutorial.clickNextButton();

        // Step 42: "Open Layout Dropdown" (again) — advanceOn: "click" on layoutControl
        await tutorial.waitForStep("Open Layout Dropdown");
        await tutorial.clickTutorialTarget('[data-testid="layoutControl"]');

        // Step 43: "Hover Radial" — advanceOn: "pointermove" on layoutRadialSub, advanceCondition checks sub-content
        await tutorial.waitForStep("Hover Radial");
        await tutorial.hoverTutorialTarget(
            '[data-testid="layoutRadialSub"]',
            "Select Radial Direction",
            '[data-testid="layoutRadialDirection-out"]'
        );

        // Step 44: "Select Radial Direction" — advanceOn: "click" on layoutRadialDirection-out, passthrough
        await tutorial.waitForStep("Select Radial Direction");
        await tutorial.clickTutorialTarget('[data-testid="layoutRadialDirection-out"]');

        // Step 45: "Radial Layout Active" — no advanceOn, has Next button
        await tutorial.waitForStep("Radial Layout Active");
        await expect(tutorial.layoutControl).toContainText("Radial");
        await tutorial.clickNextButton();

        // Step 46: "Animation Control" — no advanceOn, has Next button.
        // The radial layout is active here, so animation auto-pins and the
        // control must be disabled (animationDisabled = pinned || layout !== 'force').
        await tutorial.waitForStep("Animation Control");
        await expect(tutorial.animationControl).toBeVisible();
        await expect(tutorial.animationControl).toBeDisabled();
        await tutorial.clickNextButton();

        // Step 47: "Pin on Drag" — no advanceOn, has Next button.
        await tutorial.waitForStep("Pin on Drag");
        await expect(tutorial.pinControl).toBeVisible();
        await tutorial.clickNextButton();

        // Step 48: "Zoom Controls" — no advanceOn, has Next button
        await tutorial.waitForStep("Zoom Controls");
        await tutorial.clickNextButton();

        // Track 5: Graph tabs

        // Step 49: "Graph Tabs" — no advanceOn, has Next button
        await tutorial.waitForStep("Graph Tabs");
        await expect(tutorial.tabStrip).toBeVisible();
        const tabsBefore = await tutorial.getStripTabCount();
        await tutorial.clickNextButton();

        // Step 50: "Open a New Tab" — advanceOn: "click" on graphTabAdd
        await tutorial.waitForStep("Open a New Tab");
        await tutorial.clickTutorialTarget('[data-testid="graphTabAdd"]');
        expect(await tutorial.getStripTabCount()).toBe(tabsBefore + 1);

        // Step 51: "Rename a Tab" — no advanceOn; the pencil is only pointed at,
        // so the name box must stay closed when the step is advanced with Next.
        await tutorial.waitForStep("Rename a Tab");
        await tutorial.clickNextButton();
        await expect(tutorial.activeTabRenameInput).toHaveCount(0);

        // Step 52: "Switch Between Tabs" — advanceOn: "click" on the first tab
        await tutorial.waitForStep("Switch Between Tabs");
        await tutorial.clickTutorialTarget(
            '[data-testid="graphSubHeader"] > div:first-of-type [data-testid^="graphTabSelect-"]'
        );

        // Step 53: "Close a Tab" — advanceOn: "click" on the last tab's close button.
        await tutorial.waitForStep("Close a Tab");
        await tutorial.clickTutorialTarget(
            '[data-testid="graphSubHeader"] > div:last-of-type [data-testid^="graphTabClose-"]'
        );
        expect(await tutorial.getStripTabCount()).toBe(tabsBefore);

        // Step 54: "Theme Toggle" — no advanceOn, has Next button
        await tutorial.waitForStep("Theme Toggle");
        await tutorial.clickNextButton();

        // Step 55: "Left Menu Navigation" — no advanceOn, has Next button
        await tutorial.waitForStep("Left Menu Navigation");
        await tutorial.clickNextButton();

        // Step 56: "You're All Set!" — has Finish button
        await tutorial.waitForStep("You're All Set!");
        await tutorial.clickNextButton(); // This is the "Finish" button

        // 3. After tutorial closes, verify state restoration
        expect(await tutorial.isTutorialNotVisible()).toBeTruthy();

        // 4. Cleanup is async: this tutorial's demo graphs are deleted, the user's graph is kept
        await expect.poll(async () => {
            const graphs = await tutorial.getGraphList();
            return activeDemoGraphs.filter((g) => graphs.includes(g));
        }, { timeout: 10_000 }).toEqual([]);
        expect(await tutorial.getGraphList()).toContain(userGraph);

        // 5. Verify the user's own tabs came back with them
        await expect.poll(() => tutorial.getStripTabCount()).toBe(userTabs);

        // 6. Verify the tutorial flag is set to "false" (completed)
        const tutorialFlag = await page.evaluate(() =>
            localStorage.getItem("tutorial")
        );
        expect(tutorialFlag).toBe("false");
    });

    test("@admin tutorial track shortcuts restore the required graph view", async () => {
        const tutorial = await browser.createNewPage(TutorialPanel);
        const page = await browser.getPage();
        await page.addInitScript(() => localStorage.setItem("tutorial", "true"));
        await page.goto(urls.graphUrl);
        await tutorial.waitForStep("Welcome to FalkorDB Browser");

        await tutorial.selectTrack(2);
        await tutorial.waitForStep("Query Editor");
        await expect(tutorial.graphTab).toHaveAttribute("data-state", "active");
        await expect.poll(() => tutorial.renderedRelationships()).toEqual(["KNOWS"]);

        await tutorial.selectTrack(3);
        await tutorial.waitForStep("Graph View");
        await expect(tutorial.schemaView).toBeVisible();

        await tutorial.selectTrack(4);
        await tutorial.waitForStep("Graph Tabs");
        await expect(tutorial.graphTab).toHaveAttribute("data-state", "active");
        await expect(tutorial.layoutControl).toContainText("Radial");
        await expect.poll(() => tutorial.renderedRelationships()).toEqual(["MANAGES"]);

        await tutorial.selectTrack(0);
        await tutorial.waitForStep("Select a Graph");
        await expect.poll(() => tutorial.getSelectedGraphName()).toBe("Select Graph");
        await tutorial.skip();
    });

    test("@admin a pointer resting on Tree advances once its directions open", async () => {
        const tutorial = await browser.createNewPage(TutorialPanel);
        // The step panel covers the layout control at the default viewport.
        await browser.setPageToFullScreen();
        const page = await browser.getPage();
        await page.addInitScript(() => localStorage.setItem("tutorial", "true"));
        await page.goto(urls.graphUrl);
        await tutorial.waitForStep("Welcome to FalkorDB Browser");
        await tutorial.selectTrack(3);
        await tutorial.waitForStep("Graph View");
        await tutorial.clickTutorialTarget('[data-testid="graphTab"]');
        await tutorial.waitForStep("Open Layout Dropdown");
        await tutorial.clickTutorialTarget('[data-testid="layoutControl"]');
        await tutorial.waitForStep("Hover Tree");
        // Radix opens the sub-menu on a timer after the move, so no later move
        // arrives once its directions are on screen.
        await tutorial.restPointerOnTutorialTarget('[data-testid="layoutTreeSub"]');
        await tutorial.waitForStep("Select Tree Direction");
        await tutorial.skip();
    });

    test("@admin validate that clicking away doesn't dismiss the tutorial", async () => {
        const tutorial = await browser.createNewPage(TutorialPanel, urls.graphUrl);
        await tutorial.changeLocalStorage("true");
        await browser.navigateTo(urls.graphUrl);
        await tutorial.clickAtTopLeftCorner();
        // Nothing to await on: the assertion is that a dismissal the click could
        // have triggered has had time to happen and did not.
        await delay(1000);
        expect(await tutorial.isTutorialVisible()).toBeTruthy();
        await tutorial.changeLocalStorage("false");
    });

    test("@admin validate that clicking replay tutorial reopens the tutorial", async () => {
        const tutorial = await browser.createNewPage(TutorialPanel, urls.settingsUrl);
        await tutorial.clickReplayTutorial();
        expect(await tutorial.isTutorialVisible()).toBeTruthy();
    });
});
