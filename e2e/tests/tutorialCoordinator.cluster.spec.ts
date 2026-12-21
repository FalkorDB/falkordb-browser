import { randomUUID } from "node:crypto";
import { createClient } from "@redis/client";
import type { APIRequestContext, BrowserContext } from "@playwright/test";
import { expect, test } from "../infra/coverage";
import { initializeLocalStorage } from "../infra/utils";
import TutorialPanel from "../logic/POM/tutorialPanelComponent";
import { tutorialDemoGraphLockKey } from "../../app/api/graph/tutorial-demo-graph-lock";

const origin = process.env.E2E_COORDINATOR_ORIGIN;
const databasePort = Number(process.env.E2E_COORDINATOR_DATABASE_PORT);
const configured = !!origin && Number.isInteger(databasePort) && databasePort >= 1 && databasePort <= 65535;

test("@cluster configured coordinator supports the built-in Read-Write tutorial", async ({ browser }) => {
    test.skip(!configured && !process.env.CI,
        "Requires a disposable coordinator-configured Browser and standalone database");
    if (!configured || !origin) throw new Error("Missing coordinator integration configuration");
    const root = origin;
    const headers = { Origin: root };
    const username = `tutorial-test-${randomUUID().replaceAll("-", "")}`;
    const password = randomUUID();
    const redis = createClient({ socket: { host: "127.0.0.1", port: databasePort, reconnectStrategy: false } });
    redis.on("error", () => console.error("Standalone test connection error"));
    const graphNames = new Set<string>();
    let admin: BrowserContext | undefined;
    let readWrite: BrowserContext | undefined;

    async function signIn(request: APIRequestContext, user: string, pass: string) {
        const csrf = await request.get(`${root}/api/auth/csrf`);
        expect(csrf.ok()).toBe(true);
        const { csrfToken } = await csrf.json() as { csrfToken: string };
        const response = await request.post(`${root}/api/auth/callback/credentials`, {
            headers: { ...headers, "X-Auth-Return-Redirect": "1" },
            form: {
                host: "127.0.0.1", port: String(databasePort), username: user,
                password: pass, tls: "false", csrfToken, callbackUrl: root,
            },
        });
        expect(response.ok()).toBe(true);
        const result = await response.json() as { url?: string };
        const session = await request.get(`${root}/api/auth/session`);
        const sessionData = await session.json() as { user?: { role?: string } } | null;
        const loginError = result.url ? new URL(result.url, root).searchParams.get("error") : null;
        expect(sessionData?.user?.role, `Login failed: ${loginError ?? "no session"}`)
            .toBe(user === "default" ? "Admin" : "Read-Write");
    }

    try {
        await redis.connect();
        admin = await browser.newContext();
        await signIn(admin.request, "default", "");
        const createUser = await admin.request.post(`${root}/api/user`, {
            headers, data: { username, password, role: "Read-Write" },
        });
        expect(createUser.status()).toBe(201);
        readWrite = await browser.newContext();
        await signIn(readWrite.request, username, password);
        const page = await readWrite.newPage();
        await page.addInitScript(`${initializeLocalStorage("127.0.0.1", databasePort, username)}
            localStorage.setItem("tutorial", "true");`);
        page.on("request", request => {
            const match = new URL(request.url()).pathname.match(/^\/api\/graph\/(tutorial-social-(?:demo|test)-[a-zA-Z0-9-]+)$/);
            if (match) graphNames.add(match[1]);
        });
        const graphResults = ["demo", "test"].map(kind => page.waitForResponse(response =>
            response.request().method() === "POST"
            && new URL(response.url()).pathname.startsWith(`/api/graph/tutorial-social-${kind}-`)));
        const [responses] = await Promise.all([Promise.all(graphResults), page.goto(`${root}/graph`)]);
        for (const response of responses) {
            expect(response.ok()).toBe(true);
            expect(await response.text()).toContain("event: result");
        }
        const tutorial = new TutorialPanel(page);
        await expect(tutorial.stepHeading).toHaveText("Welcome to FalkorDB Browser");
        expect(await tutorial.isTutorialVisible()).toBe(true);
        expect(graphNames.size).toBe(2);
    } finally {
        if (readWrite) await readWrite.close();
        if (admin) {
            for (const name of graphNames) {
                const response = await admin.request.delete(`${root}/api/graph/${name}`, { headers });
                expect.soft(response.ok(), `clean up graph ${name}`).toBe(true);
            }
            await admin.close();
        }
        if (redis.isOpen) {
            await redis.sendCommand(["ACL", "DELUSER", username]);
            await redis.close();
        }
    }
});

test("@cluster duplicate, profile and neighbor reads cannot create a locked tutorial graph", async ({ browser }) => {
    test.skip(!configured && !process.env.CI,
        "Requires a disposable coordinator-configured Browser and standalone database");
    if (!configured || !origin) throw new Error("Missing coordinator integration configuration");
    const root = origin;
    const headers = { Origin: root };
    const redis = createClient({ socket: { host: "127.0.0.1", port: databasePort, reconnectStrategy: false } });
    redis.on("error", () => console.error("Standalone test connection error"));
    const source = `tutorial-source-${randomUUID()}`;
    const destination = `tutorial-social-demo-${randomUUID()}`;
    const lockKey = tutorialDemoGraphLockKey(destination);
    let admin: BrowserContext | undefined;
    let sourceCreated = false;
    let locked = false;
    try {
        await redis.connect();
        admin = await browser.newContext();
        const csrf = await admin.request.get(`${root}/api/auth/csrf`);
        const { csrfToken } = await csrf.json() as { csrfToken: string };
        const signIn = await admin.request.post(`${root}/api/auth/callback/credentials`, {
            headers: { ...headers, "X-Auth-Return-Redirect": "1" },
            form: {
                host: "127.0.0.1", port: String(databasePort), username: "default",
                password: "", tls: "false", csrfToken, callbackUrl: root,
            },
        });
        expect(signIn.ok()).toBe(true);
        const created = await admin.request.post(`${root}/api/graph/${source}`, {
            headers, data: { query: "CREATE (:Person)" },
        });
        sourceCreated = true;
        expect(created.status()).toBe(200);
        expect(await created.text()).toContain("event: result");
        expect(await redis.sendCommand(["SET", lockKey, "test-held", "NX", "PX", "30000"])).toBe("OK");
        locked = true;
        const neighbors = await admin.request.get(`${root}/api/graph/${destination}/42`, { headers });
        expect(neighbors.status()).toBe(400);
        expect(Number(await redis.sendCommand(["EXISTS", destination]))).toBe(0);
        const duplicate = await admin.request.patch(`${root}/api/graph/${destination}/duplicate`, {
            headers, data: { sourceName: source },
        });
        expect(duplicate.status()).toBe(409);
        const profile = await admin.request.post(`${root}/api/graph/${destination}/profile`, {
            headers, data: { query: "RETURN 1" },
        });
        expect(profile.status()).toBe(409);
        expect(Number(await redis.sendCommand(["EXISTS", destination]))).toBe(0);
    } finally {
        if (locked && redis.isOpen) await redis.sendCommand(["DEL", lockKey]);
        if (admin) {
            if (redis.isOpen && Number(await redis.sendCommand(["EXISTS", destination])) > 0) {
                const response = await admin.request.delete(`${root}/api/graph/${destination}`, { headers });
                expect.soft(response.ok(), `clean up graph ${destination}`).toBe(true);
            }
            if (sourceCreated) {
                const response = await admin.request.delete(`${root}/api/graph/${source}`, { headers });
                expect.soft(response.ok(), `clean up graph ${source}`).toBe(true);
            }
            await admin.close();
        }
        if (redis.isOpen) await redis.close();
    }
});
