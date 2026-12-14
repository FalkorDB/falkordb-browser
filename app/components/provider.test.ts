import test, { after } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createElement, useContext, type ContextType } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";
import type { ConnectionContext as ConnectionContextDefinition } from "./provider.ts";

type ConnectionContextType = ContextType<typeof ConnectionContextDefinition>;

const root = fileURLToPath(new URL("../../", import.meta.url));
const bundledModules = new Set([
  new URL("./provider.ts", import.meta.url).href,
  new URL("../api/graph/model.ts", import.meta.url).href,
  new URL("../../lib/useGraphTabs.ts", import.meta.url).href,
]);
const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    const parent = context.parentURL?.startsWith("file:") ? fileURLToPath(context.parentURL) : "";
    const base = specifier.startsWith("@/")
      ? resolve(root, specifier.slice(2))
      : specifier.startsWith(".") && parent.startsWith(root) && !parent.includes("/node_modules/")
        ? resolve(dirname(parent), specifier)
        : null;
    if (base) {
      for (const suffix of ["", ".ts", ".tsx", "/index.ts"]) {
        if (existsSync(base + suffix)) return nextResolve(pathToFileURL(base + suffix).href, context);
      }
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (bundledModules.has(url)) {
      const source = ts.transpileModule(readFileSync(new URL(url), "utf8"), {
        fileName: fileURLToPath(url),
        compilerOptions: {
          module: ts.ModuleKind.ESNext,
          target: ts.ScriptTarget.ES2022,
          jsx: ts.JsxEmit.ReactJSX,
          inlineSourceMap: true,
          inlineSources: true,
        },
      }).outputText;
      return { format: "module", source, shortCircuit: true };
    }
    return nextLoad(url, context);
  },
});
after(() => hooks.deregister());

const { ConnectionContext } = await import("./provider.ts");

function withoutProvider(action: (context: ConnectionContextType) => void): void {
  function Consumer() {
    action(useContext(ConnectionContext));
    return null;
  }
  renderToStaticMarkup(createElement(Consumer));
}

test("connection actions fail closed without their provider", async () => {
  const unavailable = /Connection provider unavailable/;
  const synchronous: ((context: ConnectionContextType) => void)[] = [
    context => context.retryConnectionDiscovery(),
    context => context.connectionRemovalMode("connection"),
    context => context.addConnection({ id: "connection", host: "localhost", port: 6379, username: "user", role: "Admin", tls: false }),
    context => context.removeConnection("connection"),
    context => context.graphReadGate.capture(),
    context => context.graphReadGate.isCurrent(0),
    context => context.captureGraphSessionOwner(),
  ];
  for (const action of synchronous) {
    assert.throws(() => withoutProvider(action), unavailable);
  }

  let select: Promise<boolean> | undefined;
  let mutation: Promise<void> | undefined;
  withoutProvider(context => {
    select = context.selectConnection("connection");
    mutation = context.runConnectionMutation(async () => {});
  });
  assert.ok(select);
  assert.ok(mutation);
  await assert.rejects(select, unavailable);
  await assert.rejects(mutation, unavailable);
});
