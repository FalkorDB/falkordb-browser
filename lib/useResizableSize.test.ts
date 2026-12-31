import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { useResizableSize } from "./useResizableSize.ts";

type SizeHook = ReturnType<typeof useResizableSize>;
type StorageDouble = {
    getItem(key: string): string | null;
    setItem(key: string, value: string): void;
};

function renderSize(): SizeHook {
    let result: SizeHook | undefined;
    renderToStaticMarkup(createElement(() => {
        result = useResizableSize("panel-size", 480, 400, 300, 250);
        return null;
    }));
    assert.ok(result);
    return result;
}

function restoreGlobal(name: "window" | "localStorage", descriptor: PropertyDescriptor | undefined): void {
    if (descriptor) {
        Object.defineProperty(globalThis, name, descriptor);
    } else {
        Reflect.deleteProperty(globalThis, name);
    }
}

function withBrowserStorage(
    initial: string | null,
    run: (storage: StorageDouble) => void,
): void {
    const previousWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
    const previousStorage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
    let value = initial;
    const storage: StorageDouble = {
        getItem: () => value,
        setItem: (_key, nextValue) => { value = nextValue; },
    };

    Object.defineProperty(globalThis, "window", { configurable: true, value: {} });
    Object.defineProperty(globalThis, "localStorage", { configurable: true, value: storage });
    try {
        run(storage);
    } finally {
        restoreGlobal("window", previousWindow);
        restoreGlobal("localStorage", previousStorage);
    }
}

test("uses the supplied defaults during server rendering", () => {
    const previousWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
    const previousStorage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
    Reflect.deleteProperty(globalThis, "window");
    Reflect.deleteProperty(globalThis, "localStorage");
    try {
        assert.deepEqual(renderSize().size, { width: 480, height: 400 });
    } finally {
        restoreGlobal("window", previousWindow);
        restoreGlobal("localStorage", previousStorage);
    }
});

test("loads saved dimensions while enforcing each minimum and persists clamped resizes", () => {
    withBrowserStorage('{"width":120,"height":450}', (storage) => {
        const { size, onResize } = renderSize();
        assert.deepEqual(size, { width: 300, height: 450 });

        onResize(250, 200);

        assert.equal(storage.getItem("panel-size"), '{"width":300,"height":250}');
    });
});

test("falls back to defaults when the saved size is malformed", () => {
    withBrowserStorage("{bad json", () => {
        assert.deepEqual(renderSize().size, { width: 480, height: 400 });
    });
});

test("uses the default for a missing saved dimension", () => {
    withBrowserStorage('{"width":600}', () => {
        assert.deepEqual(renderSize().size, { width: 600, height: 400 });
    });
});

test("uses defaults when storage cannot be read", () => {
    withBrowserStorage(null, (storage) => {
        storage.getItem = () => { throw new Error("storage unavailable"); };
        assert.deepEqual(renderSize().size, { width: 480, height: 400 });
    });
});

test("resizing does not propagate storage write failures", () => {
    withBrowserStorage(null, (storage) => {
        storage.setItem = () => { throw new Error("storage quota exceeded"); };
        const { onResize } = renderSize();
        assert.doesNotThrow(() => onResize(600, 500));
    });
});
