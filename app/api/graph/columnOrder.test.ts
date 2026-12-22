import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const modelUrl = new URL("./model.ts", import.meta.url).href;
const rootUrl = new URL("../../../", import.meta.url);
const utilsUrl = new URL("../../../lib/utils.ts", import.meta.url).href;

registerHooks({
    resolve(specifier, context, nextResolve) {
        if (context.parentURL === modelUrl && specifier.startsWith("@/")) {
            return nextResolve(new URL(`${specifier.slice(2)}.ts`, rootUrl).href, context);
        }
        return nextResolve(specifier, context);
    },
    load(url, context, nextLoad) {
        if (url === utilsUrl) {
            return {
                format: "module",
                source: `
                    export async function getMetaStats() {
                        throw new Error("Unexpected graph model metadata request");
                    }
                `,
                shortCircuit: true,
            };
        }
        if (url === modelUrl) {
            const source = ts.transpileModule(readFileSync(new URL(url), "utf8"), {
                fileName: fileURLToPath(url),
                compilerOptions: {
                    module: ts.ModuleKind.ESNext,
                    target: ts.ScriptTarget.ES2022,
                },
            }).outputText;
            return { format: "module", source, shortCircuit: true };
        }
        return nextLoad(url, context);
    },
});

const { Graph } = await import("./model.ts");

test("graph columns keep query header order for integer-like column names", async () => {
    const graph = await Graph.create(
        "test-graph",
        {
            headers: ["greeting", "42", "7"],
            data: [{ greeting: "hello", 42: 42, 7: "z" }],
        },
        false,
        100,
    );

    assert.deepEqual(graph.Columns, ["greeting", "42", "7"]);
});

test("merging graph results appends new columns after the existing header order", async () => {
    const graph = await Graph.create(
        "test-graph",
        {
            headers: ["greeting", "7"],
            data: [{ greeting: "hello", 7: "z" }],
        },
        false,
        100,
    );

    await graph.extend(
        {
            headers: ["42", "greeting"],
            data: [{ greeting: "hi", 42: 42 }],
        },
        false,
        true,
    );

    assert.deepEqual(graph.Columns, ["greeting", "7", "42"]);
});
