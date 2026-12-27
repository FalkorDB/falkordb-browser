const pending = new WeakMap<object, ReturnType<typeof setTimeout>>();

/**
 * Call after drawing new data: the canvas fits the view on a timer of its own, so
 * for `delay` ms its camera is not one the user has seen. A timer rather than a
 * clock, so a busy page cannot get here before that fit has run.
 */
export function holdCanvasCamera(canvas: object, delay: number): void {
    clearTimeout(pending.get(canvas));
    pending.set(canvas, setTimeout(() => pending.delete(canvas), delay));
}

/** Whether the camera is worth saving, as opposed to one the pending fit or restore will replace. */
export function isCanvasCameraSettled(canvas: object): boolean {
    return !pending.has(canvas);
}
