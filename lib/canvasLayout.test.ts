import test from "node:test";
import assert from "node:assert/strict";
import type { FalkorDBCanvas, TwoDViewportState } from "@falkordb/canvas";
import { applyCanvasLayout, captureCanvasLayout, getActiveTwoDGraph, getActiveTwoDViewport, setActiveTwoDViewport, type CanvasLayout } from "./utils.ts";

// The canvas is a web component we cannot instantiate here, and only a few of
// its methods matter to these helpers, so a stub stands in for it. `getData()`
// mirrors the real thing by stripping x/y — that omission is the whole reason
// `captureCanvasLayout` has to read coordinates off `getGraphData()`.
type StubNode = {
    id: number;
    x?: number;
    y?: number;
    fx?: number;
    fy?: number;
    vx?: number;
    vy?: number;
    initialPositionCalculated?: boolean;
};

const stubCanvas = (nodes: StubNode[], dimension: "2d" | "3d" = "2d") => {
    const state = {
        nodes,
        setDataCalls: 0,
        refreshCalls: 0,
        lastSetData: undefined as unknown,
    };

    const canvas = {
        getData: () => ({ nodes: state.nodes.map(({ id }) => ({ id })), links: [] }),
        getGraphData: () => ({ nodes: state.nodes, links: [] }),
        setData: (data: unknown) => { state.setDataCalls += 1; state.lastSetData = data; },
        refresh: () => { state.refreshCalls += 1; },
        twoD: {
            getGraph: () => {
                if (dimension !== "2d") {
                    throw new Error("[FalkorDBCanvas] 2D renderer is not active (current renderer: 3D)");
                }
                return {};
            },
        },
    } as unknown as FalkorDBCanvas;

    return { canvas, state };
};

const stubTwoDGetters = (
    getGraph: () => unknown,
    getViewport: () => TwoDViewportState,
    setViewport: (viewport: TwoDViewportState) => void = () => undefined,
): FalkorDBCanvas => ({
    twoD: { getGraph, getViewport, setViewport },
} as unknown as FalkorDBCanvas);

test("getActiveTwoDGraph returns the active graph", () => {
    const graph = { nodes: [{ id: 1 }] };
    const canvas = stubTwoDGetters(() => graph, () => undefined);

    assert.equal(getActiveTwoDGraph(canvas), graph);
});

test("getActiveTwoDGraph returns undefined only for the inactive 2D renderer error", () => {
    const canvas = stubTwoDGetters(
        () => { throw new Error("[FalkorDBCanvas] 2D renderer is not active (current renderer: 3D)"); },
        () => undefined,
    );

    assert.equal(getActiveTwoDGraph(canvas), undefined);
});

test("getActiveTwoDViewport returns the active viewport", () => {
    const viewport: TwoDViewportState = { zoom: 1.5, centerX: 12, centerY: -9 };
    const canvas = stubTwoDGetters(() => ({}), () => viewport);

    assert.deepEqual(getActiveTwoDViewport(canvas), viewport);
});

test("getActiveTwoDViewport returns undefined only for the inactive 2D renderer error", () => {
    const canvas = stubTwoDGetters(
        () => ({}),
        () => { throw new Error("[FalkorDBCanvas] 2D renderer is not active (current renderer: 3D)"); },
    );

    assert.equal(getActiveTwoDViewport(canvas), undefined);
});

test("setActiveTwoDViewport leaves the saved viewport pending while 2D is inactive", () => {
    const viewport: TwoDViewportState = { zoom: 2.25, centerX: 123, centerY: -87 };
    const setViewport = () => { throw new Error("setViewport must not run while 2D is inactive"); };
    const canvas = stubTwoDGetters(
        () => { throw new Error("[FalkorDBCanvas] 2D renderer is not active (current renderer: 3D)"); },
        () => undefined,
        setViewport,
    );

    assert.equal(setActiveTwoDViewport(canvas, viewport), false);
});

test("setActiveTwoDViewport applies a saved viewport while 2D is active", () => {
    const viewport: TwoDViewportState = { zoom: 2.25, centerX: 123, centerY: -87 };
    let restored: TwoDViewportState | undefined;
    const canvas = stubTwoDGetters(() => ({}), () => undefined, value => { restored = value; });

    assert.equal(setActiveTwoDViewport(canvas, viewport), true);
    assert.equal(restored, viewport);
});

test("2D getters propagate unrelated errors and non-Error throws unchanged", () => {
    const error = new Error("Unexpected canvas failure");
    const thrownValue = { reason: "non-Error throw" };
    const canvasWith = (failure: unknown) => stubTwoDGetters(
        () => { throw failure; },
        () => { throw failure; },
    );
    const captureThrown = (getValue: (canvas: FalkorDBCanvas) => unknown, canvas: FalkorDBCanvas) => {
        try {
            getValue(canvas);
        } catch (caught) {
            return caught;
        }
        return undefined;
    };

    for (const getValue of [getActiveTwoDGraph, getActiveTwoDViewport]) {
        assert.equal(captureThrown(getValue, canvasWith(error)), error);
        assert.equal(captureThrown(getValue, canvasWith(thrownValue)), thrownValue);
    }
});

test("captureCanvasLayout returns nothing for an empty canvas", () => {
    const { canvas } = stubCanvas([]);
    assert.equal(captureCanvasLayout(canvas), undefined);
});

test("captureCanvasLayout keeps the structure and the settled coordinates", () => {
    const { canvas } = stubCanvas([
        { id: 1, x: 10, y: 20 },
        { id: 2, x: -5, y: 0 },
    ]);

    const layout = captureCanvasLayout(canvas);

    assert.deepEqual(layout?.data.nodes, [{ id: 1 }, { id: 2 }]);
    assert.deepEqual(layout?.positions, [
        { id: 1, x: 10, y: 20 },
        { id: 2, x: -5, y: 0 },
    ]);
});

test("captureCanvasLayout skips nodes the simulation has not placed yet", () => {
    const { canvas } = stubCanvas([
        { id: 1, x: 10, y: 20 },
        { id: 2 },
        { id: 3, x: 1 },
        { id: 4, y: 2 },
    ]);

    assert.deepEqual(captureCanvasLayout(canvas)?.positions, [{ id: 1, x: 10, y: 20 }]);
});

test("captureCanvasLayout copies coordinates out of the live nodes", () => {
    const nodes: StubNode[] = [{ id: 1, x: 10, y: 20 }];
    const { canvas } = stubCanvas(nodes);

    const layout = captureCanvasLayout(canvas);

    // The canvas reuses node objects between updates, so a later simulation
    // step must not be able to rewrite an already-taken snapshot.
    nodes[0].x = 999;
    nodes[0].y = 999;

    assert.deepEqual(layout?.positions, [{ id: 1, x: 10, y: 20 }]);
});

test("applyCanvasLayout writes the saved coordinates back and pins them", () => {
    const nodes: StubNode[] = [{ id: 1 }, { id: 2 }];
    const { canvas, state } = stubCanvas(nodes);

    const layout: CanvasLayout = {
        data: { nodes: [{ id: 1 }, { id: 2 }], links: [] } as unknown as CanvasLayout["data"],
        positions: [
            { id: 1, x: 10, y: 20 },
            { id: 2, x: -5, y: 0 },
        ],
    };

    applyCanvasLayout(canvas, layout);

    assert.equal(state.setDataCalls, 1);
    // The snapshot's own structure has to be what goes back in — not whatever
    // the canvas happened to be holding.
    assert.equal(state.lastSetData, layout.data);
    assert.equal(state.refreshCalls, 1);
    // fx/fy are what makes the restore stick through `setData`'s force warmup,
    // and the velocities are zeroed so nothing drifts before the engine stops.
    assert.deepEqual(nodes[0], {
        id: 1, x: 10, y: 20, fx: 10, fy: 20, vx: 0, vy: 0, initialPositionCalculated: true,
    });
    assert.deepEqual(nodes[1], {
        id: 2, x: -5, y: 0, fx: -5, fy: 0, vx: 0, vy: 0, initialPositionCalculated: true,
    });
});

test("applyCanvasLayout leaves nodes the snapshot does not know about alone", () => {
    const nodes: StubNode[] = [{ id: 1 }, { id: 7 }];
    const { canvas } = stubCanvas(nodes);

    applyCanvasLayout(canvas, {
        data: { nodes: [{ id: 1 }], links: [] } as unknown as CanvasLayout["data"],
        positions: [{ id: 1, x: 10, y: 20 }],
    });

    // A node added since the snapshot keeps its own (unplaced) state so the
    // canvas can lay it out normally.
    assert.deepEqual(nodes[1], { id: 7 });
});

test("applyCanvasLayout lays a 3D canvas out again instead of pinning it flat", () => {
    const nodes: StubNode[] = [{ id: 1 }];
    const { canvas, state } = stubCanvas(nodes, "3d");

    const layout: CanvasLayout = {
        data: { nodes: [{ id: 1 }], links: [] } as unknown as CanvasLayout["data"],
        positions: [{ id: 1, x: 10, y: 20 }],
    };

    applyCanvasLayout(canvas, layout);

    // The snapshot has no depth: pinning x/y would squash the 3D layout flat.
    assert.equal(state.lastSetData, layout.data);
    assert.equal(state.refreshCalls, 0);
    assert.deepEqual(nodes[0], { id: 1 });
});

test("applyCanvasLayout pins a canvas still drawing 2D while its 3D view loads", () => {
    // getDimension() would already say "3d" here; the 2D renderer is what counts.
    const nodes: StubNode[] = [{ id: 1 }];
    const { canvas, state } = stubCanvas(nodes, "2d");
    (canvas as unknown as { getDimension: () => string }).getDimension = () => "3d";

    applyCanvasLayout(canvas, {
        data: { nodes: [{ id: 1 }], links: [] } as unknown as CanvasLayout["data"],
        positions: [{ id: 1, x: 10, y: 20 }],
    });

    assert.equal(state.refreshCalls, 1);
    assert.equal(nodes[0].fx, 10);
    assert.equal(nodes[0].fy, 20);
});
