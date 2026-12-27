import { expect, test } from "../infra/coverage";
import type { Page } from "@playwright/test";
import type { Session, SessionConnection } from "next-auth";
import urls from "../config/urls.json";
import ConnectionManagerComponent from "../logic/POM/connectionManagerComponent";
import HeaderComponent from "../logic/POM/headerComponent";

const cases = [
    {
        name: "sentinel master",
        type: "Sentinel",
        info: "role:master\r\nconnected_slaves:2\r\n",
        topology: { sentinelRole: "master", sentinelReplicas: 2 },
        details: ["Role: Master (2 replicas)"],
        copied: "\nRole: Master (2 replicas)",
    },
    {
        name: "sentinel replica",
        type: "Sentinel",
        info: "role:replica\r\n",
        topology: { sentinelRole: "replica", sentinelMasterHost: "master.example", sentinelMasterPort: 6380 },
        details: ["Role: Replica (master: master.example:6380)"],
        copied: "\nRole: Replica (master: master.example:6380)",
    },
    {
        name: "cluster",
        type: "Cluster",
        info: "cluster_enabled:1\r\n",
        topology: {
            clusterNodes: [
                { host: "node-a.example", port: 7000, role: "master", slots: "0-8191" },
                { host: "node-b.example", port: 7001, role: "slave" },
            ],
        },
        details: ["2 nodes", "node-a.example:7000 (master 0-8191)", "node-b.example:7001 (slave)"],
        copied: "\nNodes: 2\nnode-a.example:7000 (master 0-8191)\nnode-b.example:7001 (slave)",
    },
];

for (const scenario of cases) {
    test(`@admin deployment details and copy reflect ${scenario.name} topology`, async ({ page }) => {
        const response = await page.request.get(`${urls.localHost}/api/auth/session`);
        expect(response.ok()).toBe(true);
        const session: Session = await response.json();
        if (typeof session.user?.host !== "string" || typeof session.user.port !== "number") {
            throw new Error("Session is missing the active connection address");
        }
        const address = `${session.user.host}:${session.user.port}`;
        await page.addInitScript(() => {
            localStorage.setItem("tutorial", "false");
            localStorage.setItem("whatsNewSeen", "v9999.0.0");
            Object.defineProperty(navigator, "clipboard", {
                value: { writeText: async (text: string) => localStorage.setItem("header-test-clipboard", text) },
            });
        });
        const header = new HeaderComponent(page);
        await page.route("**/api/info", route => route.fulfill({ json: { result: scenario.info } }));
        await page.route("**/api/connection-info", route => route.fulfill({ json: { result: scenario.topology } }));
        await page.goto(urls.settingsUrl);
        await expect(header.deploymentStatus).toHaveAttribute("aria-label", new RegExp(`Deployment type: ${scenario.type},`));
        await header.deploymentButton(address).click();
        for (const detail of scenario.details) {
            await expect(header.deploymentDetails).toContainText(detail);
        }
        await header.copyDeploymentButton.click();
        await expect.poll(() => page.evaluate(() => localStorage.getItem("header-test-clipboard"))).toBe(address + scenario.copied);
    });
}

/** The page refreshes its session while loading. Hold that refresh, as a busy server would. */
async function holdSessionRefresh(page: Page) {
    const started = Promise.withResolvers<void>();
    const released = Promise.withResolvers<void>();
    await page.route("**/api/auth/session", async route => {
        if (route.request().method() === "POST") {
            started.resolve();
            await released.promise;
        }
        await route.continue();
    });
    return { started: started.promise, release: released.resolve };
}

/** Opens the header's deployment details while the session refresh is held. */
async function openDeploymentDetails(page: Page, header: HeaderComponent, refreshStarted: Promise<void>) {
    await page.addInitScript(() => {
        localStorage.setItem("tutorial", "false");
        localStorage.setItem("whatsNewSeen", "v9999.0.0");
    });
    const session: Session = await (await page.request.get(`${urls.localHost}/api/auth/session`)).json();
    await page.goto(urls.graphUrl);
    await refreshStarted;
    await header.deploymentButton(`${session.user.host}:${session.user.port}`).click();
}

test("@admin deployment type comes from the first answer and survives a failed refresh", async ({ page }) => {
    const header = new HeaderComponent(page);
    const answer = Promise.withResolvers<void>();
    const refresh = await holdSessionRefresh(page);
    let refreshed = false;
    let failures = 0;
    await page.route("**/api/info", async route => {
        if (refreshed) {
            failures += 1;
            await route.fulfill({ status: 400, json: { message: "INFO failed" } });
            return;
        }
        await answer.promise;
        await route.fulfill({ json: { result: "cluster_enabled:1\r\n" } });
    });
    await page.goto(urls.graphUrl);
    await expect(header.deploymentStatus).toHaveAttribute("aria-label", /^Deployment type: Detecting,/);
    await refresh.started;
    answer.resolve();
    await expect(header.deploymentStatus).toHaveAttribute("aria-label", /^Deployment type: Cluster,/);

    refreshed = true;
    refresh.release();
    await expect.poll(() => failures).toBeGreaterThan(0);
    await page.waitForLoadState("networkidle");
    await expect(header.deploymentStatus).toHaveAttribute("aria-label", /^Deployment type: Cluster,/);
});

test("@admin a session refresh picks up a promoted replica", async ({ page }) => {
    const header = new HeaderComponent(page);
    const refresh = await holdSessionRefresh(page);
    let promoted = false;
    await page.route("**/api/info", route => route.fulfill({ json: {
        result: promoted ? "role:master\r\nconnected_slaves:1\r\n" : "role:slave\r\n",
    } }));
    await page.route("**/api/connection-info", route => route.fulfill({ json: {
        result: promoted
            ? { sentinelRole: "master", sentinelReplicas: 1 }
            : { sentinelRole: "replica", sentinelMasterHost: "master.example", sentinelMasterPort: 6380 },
    } }));
    await openDeploymentDetails(page, header, refresh.started);
    await expect(header.deploymentDetails).toContainText("Role: Replica (master: master.example:6380)");

    promoted = true;
    refresh.release();
    await expect(header.deploymentDetails).toContainText("Role: Master (1 replicas)");
});

test("@admin a late older answer does not undo a newer replica role", async ({ page }) => {
    const header = new HeaderComponent(page);
    const refresh = await holdSessionRefresh(page);
    const late = Promise.withResolvers<void>();
    const lateAnswers: Promise<void>[] = [];
    let promoted = false;
    await page.route("**/api/info", route => route.fulfill({ json: {
        result: promoted ? "role:master\r\nconnected_slaves:1\r\n" : "role:slave\r\n",
    } }));
    await page.route("**/api/connection-info", route => {
        if (promoted) return route.fulfill({ json: { result: { sentinelRole: "master", sentinelReplicas: 1 } } });
        const answer = late.promise.then(() => route.fulfill({ json: {
            result: { sentinelRole: "replica", sentinelMasterHost: "master.example", sentinelMasterPort: 6380 },
        } }));
        lateAnswers.push(answer);
        return answer;
    });
    await openDeploymentDetails(page, header, refresh.started);

    promoted = true;
    refresh.release();
    await expect(header.deploymentDetails).toContainText("Role: Master (1 replicas)");
    expect(lateAnswers.length).toBeGreaterThan(0);
    late.resolve();
    await Promise.all(lateAnswers);
    await page.waitForLoadState("networkidle");
    await expect(header.deploymentDetails).toContainText("Role: Master (1 replicas)");
});

/**
 * Adds a second connection that exists only in this page.
 * With `refuseSwitch`, a switch to it waits for that promise and is then refused.
 */
async function mockSecondConnection(page: Page, refuseSwitch?: Promise<void>) {
    const session: Session = await (await page.request.get(`${urls.localHost}/api/auth/session`)).json();
    const { connections }: { connections: SessionConnection[] } = await (await page.request.get(`${urls.localHost}/api/connections`)).json();
    const first = connections[0];
    const second = { ...first, id: "header-second-connection", host: "second.example" };
    let active = first;
    let updates = 0;
    // The second connection exists only here, so the server gets the first one's id.
    await page.route("**/api/**", route => {
        const headers = route.request().headers();
        return route.continue({ headers: headers["x-connection-id"] === second.id ? { ...headers, "x-connection-id": first.id } : headers });
    });
    await page.route("**/api/connections", route => route.fulfill({ json: { connections: [first, second] } }));
    await page.route("**/api/auth/session", async route => {
        if (route.request().method() === "POST") {
            const next = route.request().postDataJSON().data?.activeConnectionId === second.id ? second : first;
            updates += 1;
            if (next === second && refuseSwitch) await refuseSwitch;
            else active = next;
        }
        await route.fulfill({ json: { ...session, activeConnectionId: active.id, user: { ...session.user, host: active.host, port: active.port } } });
    });
    await page.addInitScript(id => {
        localStorage.setItem("tutorial", "false");
        localStorage.setItem("whatsNewSeen", "v9999.0.0");
        localStorage.setItem("lastActiveConnectionId", id);
    }, first.id);
    return { first, second, updates: () => updates };
}

test("@admin an answer from before a connection switch does not show after switching back", async ({ page }) => {
    const header = new HeaderComponent(page);
    const manager = new ConnectionManagerComponent(page);
    const { first, second, updates } = await mockSecondConnection(page);
    await page.route("**/api/info", route => route.fulfill({ json: { result: "role:slave\r\n" } }));
    const late = Promise.withResolvers<void>();
    const lateAnswers: Promise<void>[] = [];
    let switched = false;
    await page.route("**/api/connection-info", route => {
        if (switched) return route.fulfill({ status: 400, json: { message: "INFO failed" } });
        const answer = late.promise.then(() => route.fulfill({ json: {
            result: { sentinelRole: "replica", sentinelMasterHost: "master.example", sentinelMasterPort: 6380 },
        } }));
        lateAnswers.push(answer);
        return answer;
    });
    await page.goto(urls.graphUrl);
    await expect.poll(updates).toBe(1);
    await expect(header.deploymentButton(`${first.host}:${first.port}`)).toBeVisible();
    await expect.poll(() => lateAnswers.length).toBeGreaterThan(0);

    switched = true;
    await manager.selectConnectionById(second.id);
    await expect(header.deploymentButton(`${second.host}:${second.port}`)).toBeVisible();
    await manager.selectConnectionById(first.id);
    await manager.closeDropdown();
    await header.deploymentButton(`${first.host}:${first.port}`).click();
    await expect(header.deploymentStatus).toHaveAttribute("aria-label", /^Deployment type: Sentinel,/);

    late.resolve();
    await Promise.all(lateAnswers);
    await page.waitForLoadState("networkidle");
    await expect(header.deploymentDetails).toBeVisible();
    await expect(header.deploymentDetails).not.toContainText("Role:");
});

test("@admin a refused connection switch does not leave the other connection's role", async ({ page }) => {
    const header = new HeaderComponent(page);
    const manager = new ConnectionManagerComponent(page);
    const refusal = Promise.withResolvers<void>();
    const { first, second, updates } = await mockSecondConnection(page, refusal.promise);
    await page.route("**/api/info", route => route.fulfill({ json: { result: "role:slave\r\n" } }));
    let switching = false;
    let askedAgain = 0;
    await page.route("**/api/connection-info", route => {
        if (route.request().headers()["x-connection-id"] === second.id) return route.fulfill({ json: {
            result: { sentinelRole: "replica", sentinelMasterHost: "master.example", sentinelMasterPort: 6380 },
        } });
        // Fails from the switch on, so that a new answer cannot hide a wrong one.
        if (switching) {
            askedAgain += 1;
            return route.fulfill({ status: 400, json: { message: "INFO failed" } });
        }
        return route.fulfill({ json: { result: { sentinelRole: "master", sentinelReplicas: 1 } } });
    });
    await page.goto(urls.graphUrl);
    await expect.poll(updates).toBe(1);
    await header.deploymentButton(`${first.host}:${first.port}`).click();
    await expect(header.deploymentDetails).toContainText("Role: Master (1 replicas)");
    await page.waitForLoadState("networkidle");
    await page.keyboard.press("Escape");

    switching = true;
    await manager.selectConnectionById(second.id);
    await expect.poll(updates).toBe(2);
    // Another tab announcing its session makes this page read its own, during the switch.
    const reread = page.waitForResponse(response =>
        new URL(response.url()).pathname === "/api/auth/session" && response.request().method() === "GET");
    await page.evaluate(() => {
        const channel = new BroadcastChannel("next-auth");
        channel.postMessage({ event: "session", data: { trigger: "getSession" } });
        channel.close();
    });
    await reread;
    await page.waitForLoadState("networkidle");

    expect(askedAgain).toBe(0);
    refusal.resolve();
    await expect.poll(() => askedAgain).toBeGreaterThan(0);
    await manager.closeDropdown();
    await header.deploymentButton(`${first.host}:${first.port}`).click();
    await page.waitForLoadState("networkidle");
    await expect(header.deploymentDetails).toContainText("Role: Master (1 replicas)");
});

test("@admin a refresh without cluster nodes keeps the ones shown", async ({ page }) => {
    const header = new HeaderComponent(page);
    const refresh = await holdSessionRefresh(page);
    let failing = false;
    let failures = 0;
    await page.route("**/api/info", route => route.fulfill({ json: { result: "cluster_enabled:1\r\n" } }));
    await page.route("**/api/connection-info", route => {
        if (failing) failures += 1;
        return route.fulfill({ json: {
            result: failing ? {} : { clusterNodes: [{ host: "node-a.example", port: 7000, role: "master", slots: "0-16383" }] },
        } });
    });
    await openDeploymentDetails(page, header, refresh.started);
    await expect(header.deploymentDetails).toContainText("node-a.example:7000");

    failing = true;
    refresh.release();
    await expect.poll(() => failures).toBeGreaterThan(0);
    await page.waitForLoadState("networkidle");
    await expect(header.deploymentDetails).toContainText("node-a.example:7000");
});

test("@admin deployment type is unknown when the server cannot tell", async ({ page }) => {
    const header = new HeaderComponent(page);
    await page.route("**/api/info", route => route.fulfill({ status: 400, json: { message: "INFO failed" } }));
    await page.goto(urls.graphUrl);
    await expect(header.deploymentStatus).toHaveAttribute("aria-label", /^Deployment type: Unknown,/);
});

for (const scenario of [
    { type: "Standalone", info: "role:master\r\n", topology: {}, mobile: false },
    { type: "Cluster", info: "cluster_enabled:1\r\n", topology: { clusterNodes: [] }, mobile: false },
    { type: "Standalone", info: "role:master\r\n", topology: {}, mobile: true },
    { type: "Cluster", info: "cluster_enabled:1\r\n", topology: { clusterNodes: [] }, mobile: true },
]) {
    test(`@admin long ${scenario.type} deployment address truncates without hiding copy (${scenario.mobile ? "mobile" : "desktop"})`, async ({ page }) => {
        await page.setViewportSize({ width: scenario.mobile ? 390 : 1280, height: 800 });
        const response = await page.request.get(`${urls.localHost}/api/auth/session`);
        expect(response.ok()).toBe(true);
        const session: Session = await response.json();
        if (!session.user) throw new Error("Session is missing the active user");
        const host = `${"long-deployment-name-".repeat(10)}example.com`;
        const address = `${host}:${session.user.port}`;

        await page.addInitScript(() => {
            localStorage.setItem("tutorial", "false");
            localStorage.setItem("whatsNewSeen", "v9999.0.0");
            Object.defineProperty(navigator, "clipboard", {
                value: { writeText: async (text: string) => localStorage.setItem("header-test-clipboard", text) },
            });
        });
        await page.route("**/api/auth/session", route =>
            route.fulfill({ json: { ...session, user: { ...session.user, host } } }));
        await page.route("**/api/info", route => route.fulfill({ json: { result: scenario.info } }));
        await page.route("**/api/connection-info", route => route.fulfill({ json: { result: scenario.topology } }));
        await page.goto(urls.settingsUrl);

        const header = new HeaderComponent(page);
        await expect(header.deploymentStatus).toHaveAttribute("aria-label", new RegExp(`Deployment type: ${scenario.type},`));
        if (scenario.mobile) await header.connectionDetailsButton.click();
        await expect(header.deploymentAddress(address, scenario.mobile)).toBeVisible();
        await expect.poll(() => header.deploymentLayout(address, scenario.mobile)).toEqual({
            addressHasWidth: true,
            addressTruncated: true,
            addressUsesEllipsis: true,
            copyInsideContainer: true,
        });
        await header.copyDeploymentButton.click();
        await expect.poll(() => page.evaluate(() => localStorage.getItem("header-test-clipboard")))
            .toBe(scenario.type === "Cluster" ? `${address}\nNodes: 0\n` : address);
    });
}
