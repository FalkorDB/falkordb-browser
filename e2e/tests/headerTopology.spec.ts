import { expect, test } from "../infra/coverage";
import type { Session } from "next-auth";
import urls from "../config/urls.json";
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
        await page.goto(urls.graphUrl);
        await expect(header.deploymentStatus).toHaveAttribute("aria-label", new RegExp(`Deployment type: ${scenario.type},`));
        await header.deploymentButton(address).click();
        for (const detail of scenario.details) {
            await expect(header.deploymentDetails).toContainText(detail);
        }
        await header.copyDeploymentButton.click();
        await expect.poll(() => page.evaluate(() => localStorage.getItem("header-test-clipboard"))).toBe(address + scenario.copied);
    });
}

test("@admin deployment type comes from the first answer and is not asked for again", async ({ page }) => {
    const header = new HeaderComponent(page);
    const answer = Promise.withResolvers<void>();
    const refresh = Promise.withResolvers<void>();
    const refreshing = Promise.withResolvers<void>();
    let requests = 0;
    await page.route("**/api/info", async route => {
        requests += 1;
        await answer.promise;
        await route.fulfill({ json: { result: "cluster_enabled:1\r\n" } });
    });
    // The page refreshes its session while loading. Hold that, as a busy server would.
    await page.route("**/api/auth/session", async route => {
        if (route.request().method() === "POST") {
            refreshing.resolve();
            await refresh.promise;
        }
        await route.continue();
    });
    await page.goto(urls.graphUrl);
    await expect(header.deploymentStatus).toHaveAttribute("aria-label", /^Deployment type: Detecting,/);
    await refreshing.promise;
    answer.resolve();
    await expect(header.deploymentStatus).toHaveAttribute("aria-label", /^Deployment type: Cluster,/);

    const refreshed = page.waitForResponse(response =>
        new URL(response.url()).pathname === "/api/auth/session" && response.request().method() === "POST");
    refresh.resolve();
    await refreshed;
    await page.waitForLoadState("networkidle");
    await expect(header.deploymentStatus).toHaveAttribute("aria-label", /^Deployment type: Cluster,/);
    expect(requests).toBe(1);
});

test("@admin deployment type is unknown when the server cannot tell", async ({ page }) => {
    const header = new HeaderComponent(page);
    await page.route("**/api/info", route => route.fulfill({ status: 400, json: { message: "INFO failed" } }));
    await page.goto(urls.graphUrl);
    await expect(header.deploymentStatus).toHaveAttribute("aria-label", /^Deployment type: Unknown,/);
});
