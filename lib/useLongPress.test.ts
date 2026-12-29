import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";

const hookUrl = new URL("./useLongPress.ts", import.meta.url).href;
registerHooks({
    load(url, context, nextLoad) {
        if (url !== hookUrl) return nextLoad(url, context);
        const source = ts.transpileModule(readFileSync(fileURLToPath(url), "utf8"), {
            fileName: fileURLToPath(url),
            compilerOptions: {
                module: ts.ModuleKind.ESNext,
                target: ts.ScriptTarget.ES2022,
                inlineSourceMap: true,
                inlineSources: true,
            },
        }).outputText;
        return { format: "module", source, shortCircuit: true };
    },
});

const { default: useLongPress } = await import("./useLongPress.ts");

type LongPressResult = ReturnType<typeof useLongPress>;
type PointerEventLike = Parameters<LongPressResult["handlers"]["onPointerDown"]>[0];

function renderLongPress(onLongPress: () => boolean | void): LongPressResult {
    let result: LongPressResult | undefined;
    renderToStaticMarkup(createElement(() => {
        result = useLongPress(onLongPress);
        return null;
    }));
    assert.ok(result);
    return result;
}

function touchPointer(clientX: number, clientY: number): PointerEventLike {
    return { pointerType: "touch", isPrimary: true, clientX, clientY } as PointerEventLike;
}

test("small touch movement preserves a long press, while threshold movement cancels it", (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });

    const belowThreshold = t.mock.fn(() => false);
    const belowThresholdPress = renderLongPress(belowThreshold);
    belowThresholdPress.handlers.onPointerDown(touchPointer(0, 0));
    belowThresholdPress.handlers.onPointerMove(touchPointer(6, 7));
    t.mock.timers.tick(500);
    assert.equal(belowThreshold.mock.callCount(), 1);

    const atThreshold = t.mock.fn(() => false);
    const atThresholdPress = renderLongPress(atThreshold);
    atThresholdPress.handlers.onPointerDown(touchPointer(0, 0));
    atThresholdPress.handlers.onPointerMove(touchPointer(6, 8));
    t.mock.timers.tick(500);
    assert.equal(atThreshold.mock.callCount(), 0);
});
