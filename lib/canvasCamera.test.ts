import { afterEach, beforeEach, describe, it, mock } from "node:test";
import assert from "node:assert/strict";
import { holdCanvasCamera, isCanvasCameraSettled } from "./canvasCamera.ts";

describe("canvas camera", () => {
    beforeEach(() => mock.timers.enable({ apis: ["setTimeout"] }));
    afterEach(() => mock.timers.reset());

    it("is settled for a canvas nothing was drawn on", () => {
        assert.equal(isCanvasCameraSettled({}), true);
    });

    it("is not settled until the delay has passed, for that canvas only", () => {
        const canvas = {};
        holdCanvasCamera(canvas, 150);
        assert.equal(isCanvasCameraSettled({}), true);
        mock.timers.tick(149);
        assert.equal(isCanvasCameraSettled(canvas), false);
        mock.timers.tick(1);
        assert.equal(isCanvasCameraSettled(canvas), true);
    });

    it("starts over when new data is drawn before the delay has passed", () => {
        const canvas = {};
        holdCanvasCamera(canvas, 150);
        mock.timers.tick(100);
        holdCanvasCamera(canvas, 150);
        mock.timers.tick(100);
        assert.equal(isCanvasCameraSettled(canvas), false);
        mock.timers.tick(50);
        assert.equal(isCanvasCameraSettled(canvas), true);
    });
});
