import { createServer } from "node:http";
import { expect } from "@playwright/test";
import { test } from "../infra/coverage";
import QueryHistory from "../logic/POM/queryHistoryComponent";

for (const { description, user, expectedKey } of [
    {
        description: "the default username and port",
        user: { host: "localhost", port: 6379 },
        expectedKey: "localhost:6379:default:query history",
    },
    {
        description: "a non-default port and escaped username",
        user: { host: "localhost", port: 17379, username: "test:user%name" },
        expectedKey: "localhost:17379:test%3Auser%25name:query history",
    },
]) {
    // Checks the page object's key helper, which queryHistory.spec.ts relies on to seed and read the app's history.
    test(`@admin query-history storage key helper uses ${description}`, async ({ page }) => {
        const server = createServer((request, response) => {
            if (request.url === "/api/auth/session") {
                response.writeHead(200, { "Content-Type": "application/json" });
                response.end(JSON.stringify({ user }));
                return;
            }
            response.writeHead(200, { "Content-Type": "text/html" });
            response.end("<!doctype html><title>History storage test</title>");
        });
        await new Promise<void>((resolve, reject) => {
            server.once("error", reject);
            server.listen(0, "127.0.0.1", resolve);
        });
        try {
            const address = server.address();
            if (!address || typeof address === "string") throw new Error("Missing test server address");
            await page.goto(`http://127.0.0.1:${address.port}/`);
            await page.evaluate((key) => {
                localStorage.setItem("localhost:9999:default:query history", "wrong connection");
                localStorage.setItem(key, "expected connection");
            }, expectedKey);

            const history = new QueryHistory(page);
            const storageKey = await history.getQueryHistoryStorageKey();
            expect(storageKey).toBe(expectedKey);
            expect(await history.getStoredQueryHistory(storageKey)).toBe("expected connection");
        } finally {
            await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
        }
    });
}
