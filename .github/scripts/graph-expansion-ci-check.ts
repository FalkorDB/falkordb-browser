import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { FalkorDB } from "falkordb";
import { NextRequest } from "next/server.js";
import ts from "typescript";
import { parseServerResultSetLimit } from "../../lib/graphExpansion.ts";

declare global {
    var __elementRouteSession: ((request: Request) => Promise<unknown>) | undefined;
}

const routeUrl = import.meta.resolve("../../app/api/graph/[graph]/[element]/route.ts");
const authModule = "data:text/javascript,export async function getClient(request) { return globalThis.__elementRouteSession(request); }";

registerHooks({
    resolve(specifier, context, nextResolve) {
        if (context.parentURL === routeUrl) {
            if (specifier === "@/app/api/auth/[...nextauth]/options") return { url: authModule, shortCircuit: true };
            if (specifier === "next/server") return nextResolve("next/server.js", context);
            if (specifier === "@/lib/cypher") return nextResolve(new URL("../../lib/cypher.ts", import.meta.url).href, context);
            if (specifier === "@/lib/graphExpansion") return nextResolve(new URL("../../lib/graphExpansion.ts", import.meta.url).href, context);
            if (["../../../validate-body", "../../../utils"].includes(specifier)) return nextResolve(`${specifier}.ts`, context);
        }
        return nextResolve(specifier, context);
    },
    load(url, context, nextLoad) {
        if (url === routeUrl) {
            const source = ts.transpileModule(readFileSync(new URL(url), "utf8"), {
                fileName: fileURLToPath(url),
                compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022, inlineSourceMap: true, inlineSources: true },
            }).outputText;
            return { format: "module", source, shortCircuit: true };
        }
        return nextLoad(url, context);
    },
});

function assertDisposableService(): void {
    assert.equal(process.env.GITHUB_ACTIONS, "true");
    assert.equal(process.env.RUNNER_ENVIRONMENT, "github-hosted");
    assert.equal(process.env.GITHUB_REPOSITORY, "FalkorDB/falkordb-browser");
    assert.equal(process.env.GITHUB_WORKFLOW, "Playwright Tests");
    assert.equal(process.env.GITHUB_JOB, "smoke-tests");
    const line = process.env.FALKORDB_LINE;
    assert.ok(line === "4" || line === "6");
    const containerId = process.env.FALKORDB_SERVICE_ID;
    assert.match(containerId ?? "", /^[a-f0-9]{64}$/);
    const inspection = JSON.parse(execFileSync("docker", ["inspect", containerId!], { encoding: "utf8" }));
    assert.equal(inspection.length, 1);
    const service = inspection[0];
    assert.equal(service.Id, containerId);
    assert.equal(service.State.Running, true);
    assert.equal(service.Config.Image, line === "4" ? "falkordb/falkordb:v4.22.5" : "falkordb/falkordb:6.2.1");
    assert.ok(service.NetworkSettings.Ports["6379/tcp"].some(
        (binding: { HostIp: string; HostPort: string }) =>
            (binding.HostIp === "0.0.0.0" || binding.HostIp === "127.0.0.1") && binding.HostPort === "6379"
    ));
}

test("expansion route reports browser and server limits against the disposable FalkorDB service", async () => {
    assertDisposableService();
    const route = await import("../../app/api/graph/[graph]/[element]/route.ts");
    const db = await FalkorDB.connect({ url: "redis://127.0.0.1:6379" });
    const graphName = `ci_expansion_${randomUUID().replaceAll("-", "")}`;
    const errors: unknown[] = [];
    let originalLimit: number | null = null;
    let graphCreated = false;
    try {
        const connection = await db.connection;
        originalLimit = parseServerResultSetLimit(
            await connection.falkordb.configGet("RESULTSET_SIZE"),
            await connection.info("server")
        );
        assert.notEqual(originalLimit, null, "must read the original standalone RESULTSET_SIZE before changing it");
        await connection.falkordb.configSet("RESULTSET_SIZE", -1);
        graphCreated = true;
        const graph = db.selectGraph(graphName);
        const setup = await graph.query("CREATE (hub:Hub)-[:HAS]->(:Neighbor), (hub)-[:HAS]->(:Neighbor), (hub)-[:HAS]->(:Neighbor) RETURN ID(hub) AS id");
        const nodeId = Number(setup.data[0].id);
        assert.ok(Number.isSafeInteger(nodeId) && nodeId >= 0);
        globalThis.__elementRouteSession = async () => ({ client: db, user: { role: "Admin" } });

        for (const [serverLimit, browserLimit, expectedRows, completeness] of [
            [1, 2, 1, "possibly-truncated"],
            [2, 2, 2, "possibly-truncated"],
            [3, 2, 2, "truncated"],
            [-1, 2, 2, "truncated"],
            [-1, 0, 3, "complete"],
        ] as const) {
            await connection.falkordb.configSet("RESULTSET_SIZE", serverLimit);
            for (const readOnly of [false, true]) {
                const search = new URLSearchParams({ expansionLimit: String(browserLimit), readOnly: String(readOnly) });
                const response = await route.GET(
                    new NextRequest(`http://localhost/api/graph/${graphName}/${nodeId}?${search}`),
                    { params: Promise.resolve({ graph: graphName, element: String(nodeId) }) }
                );
                assert.equal(response.status, 200, `server ${serverLimit}, readOnly ${readOnly}`);
                const body = await response.json();
                assert.equal(body.completeness, completeness, `server ${serverLimit}, readOnly ${readOnly}`);
                assert.equal(body.result.data.length, expectedRows, `server ${serverLimit}, readOnly ${readOnly}`);
            }
        }
    } catch (error) {
        errors.push(error);
    } finally {
        delete globalThis.__elementRouteSession;
        if (originalLimit !== null) {
            try {
                const connection = await db.connection;
                await connection.falkordb.configSet("RESULTSET_SIZE", originalLimit);
                const restored = parseServerResultSetLimit(
                    await connection.falkordb.configGet("RESULTSET_SIZE"),
                    await connection.info("server")
                );
                assert.equal(restored, originalLimit, "failed to restore RESULTSET_SIZE");
            } catch (error) {
                errors.push(error);
            }
        }
        if (graphCreated) {
            try {
                const connection = await db.connection;
                await connection.del(graphName);
                assert.equal(await connection.exists(graphName), 0, "failed to delete the test graph");
            } catch (error) {
                errors.push(error);
            }
        }
        try {
            await db.close();
        } catch (error) {
            errors.push(error);
        }
    }
    if (errors.length) throw new AggregateError(errors, "Expansion CI test or cleanup failed");
});
