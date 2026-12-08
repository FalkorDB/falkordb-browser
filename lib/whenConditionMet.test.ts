import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { whenConditionMet } from "./whenConditionMet.ts";

class FakeObserver {
  static last: FakeObserver | undefined;

  observed: { target: Node; options: MutationObserverInit } | undefined;

  disconnected = false;

  readonly callback: () => void;

  constructor(callback: () => void) {
    this.callback = callback;
    FakeObserver.last = this;
  }

  observe(target: Node, options: MutationObserverInit) {
    this.observed = { target, options };
  }

  disconnect() {
    this.disconnected = true;
  }
}

const root = {} as Node;
const fakeObserver = (callback: () => void) => new FakeObserver(callback);

describe("whenConditionMet", () => {
  it("fires at once without observing when the condition already holds", () => {
    FakeObserver.last = undefined;
    let met = 0;
    const stop = whenConditionMet(root, () => true, () => { met += 1; }, fakeObserver);
    assert.equal(met, 1);
    assert.equal(FakeObserver.last, undefined);
    stop();
  });

  it("waits for a mutation that makes the condition true, then stops observing", () => {
    let ready = false;
    let met = 0;
    whenConditionMet(root, () => ready, () => { met += 1; }, fakeObserver);
    const observer = FakeObserver.last!;
    assert.deepEqual(observer.observed, { target: root, options: { childList: true, subtree: true } });
    observer.callback();
    assert.equal(met, 0);
    assert.equal(observer.disconnected, false);
    ready = true;
    observer.callback();
    assert.equal(met, 1);
    assert.equal(observer.disconnected, true);
  });

  it("stops waiting when disposed", () => {
    let met = 0;
    const stop = whenConditionMet(root, () => false, () => { met += 1; }, fakeObserver);
    stop();
    assert.equal(FakeObserver.last!.disconnected, true);
    assert.equal(met, 0);
  });

  it("observes with a MutationObserver by default", () => {
    const original = globalThis.MutationObserver;
    let created = 0;
    globalThis.MutationObserver = class extends FakeObserver {
      constructor(callback: () => void) {
        super(callback);
        created += 1;
      }
    } as unknown as typeof MutationObserver;
    try {
      whenConditionMet(root, () => false, () => { })();
      assert.equal(created, 1);
      assert.equal(FakeObserver.last!.disconnected, true);
    } finally {
      globalThis.MutationObserver = original;
    }
  });
});
