import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { reducer, toast, useToast } from "./use-toast.ts";

type ToastState = Parameters<typeof reducer>[0];

function snapshot() {
  let state: ReturnType<typeof useToast> | undefined;
  function Reader() {
    state = useToast();
    return null;
  }
  renderToStaticMarkup(createElement(Reader));
  assert.ok(state);
  return state;
}

test("toast reducer keeps the latest toast, updates only the matching id, and removes by id", () => {
  const initial: ToastState = { toasts: [{ id: "first", title: "First", open: true }] };
  const added = reducer(initial, { type: "ADD_TOAST", toast: { id: "second", title: "Second", open: true } });
  assert.deepEqual(added.toasts, [{ id: "second", title: "Second", open: true }]);
  assert.deepEqual(initial.toasts, [{ id: "first", title: "First", open: true }]);

  const untouched = reducer(added, { type: "UPDATE_TOAST", toast: { id: "first", title: "Wrong" } });
  assert.deepEqual(untouched.toasts, added.toasts);
  const updated = reducer(untouched, { type: "UPDATE_TOAST", toast: { id: "second", title: "Updated" } });
  assert.deepEqual(updated.toasts, [{ id: "second", title: "Updated", open: true }]);
  assert.deepEqual(reducer(updated, { type: "REMOVE_TOAST", toastId: "first" }).toasts, updated.toasts);
  assert.deepEqual(reducer(updated, { type: "REMOVE_TOAST", toastId: "second" }).toasts, []);
  assert.deepEqual(reducer(updated, { type: "REMOVE_TOAST" }).toasts, []);
});

test("toast update and close affect its visible state and delayed removal", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  t.after(() => t.mock.timers.tick(1000000));
  const item = toast({ title: "Started" });
  assert.equal(snapshot().toasts[0].title, "Started");
  assert.equal(snapshot().toasts[0].open, true);

  item.update({ id: "not-the-toast-id", title: "Finished", description: "Complete" });
  assert.equal(snapshot().toasts[0].id, item.id);
  assert.equal(snapshot().toasts[0].title, "Finished");
  assert.equal(snapshot().toasts[0].description, "Complete");

  snapshot().toasts[0].onOpenChange?.(true);
  assert.equal(snapshot().toasts[0].open, true);
  snapshot().toasts[0].onOpenChange?.(false);
  assert.equal(snapshot().toasts[0].open, false);
  t.mock.timers.tick(999999);
  assert.equal(snapshot().toasts[0].id, item.id);
  t.mock.timers.tick(1);
  assert.deepEqual(snapshot().toasts, []);
});

test("repeated dismissals do not schedule duplicate removals", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  t.after(() => t.mock.timers.tick(1000000));
  const schedule = t.mock.method(globalThis, "setTimeout");
  const item = toast({ title: "Pending" });
  item.dismiss();
  t.mock.timers.tick(500000);
  item.dismiss();
  assert.equal(schedule.mock.callCount(), 1);
  t.mock.timers.tick(500000);
  assert.deepEqual(snapshot().toasts, []);
});

test("dismiss without an id closes and removes each toast", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  t.after(() => t.mock.timers.tick(1000000));
  const first = toast({ title: "First" });
  snapshot().dismiss();
  assert.equal(snapshot().toasts[0].open, false);
  t.mock.timers.tick(1000000);
  assert.deepEqual(snapshot().toasts, []);

  const state: ToastState = { toasts: [{ id: first.id, open: true }, { id: "other", open: true }] };
  assert.deepEqual(reducer(state, { type: "DISMISS_TOAST" }).toasts, [
    { id: first.id, open: false },
    { id: "other", open: false },
  ]);
});
