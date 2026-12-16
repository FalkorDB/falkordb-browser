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
