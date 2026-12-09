import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { expireTutorialDemoGraph, isExpiringTutorialDemoGraph } from "./tutorial-ttl.ts";

const fakeClient = (reply: unknown, calls: [string, number][] = []) => ({
  connection: Promise.resolve({
    pExpire: async (key: string, ms: number) => { calls.push([key, ms]); return reply; },
  }),
});

describe("expireTutorialDemoGraph (#2387)", () => {
  it("sets the expiry in milliseconds on a demo graph and reports that the key exists", async () => {
    const calls: [string, number][] = [];
    assert.equal(await expireTutorialDemoGraph(fakeClient(1, calls), "tutorial-social-demo-a1", 1800), true);
    assert.deepEqual(calls, [["tutorial-social-demo-a1", 1_800_000]]);
  });

  it("reports a missing graph without throwing", async () => {
    assert.equal(await expireTutorialDemoGraph(fakeClient(0), "tutorial-social-test-a1", 60), false);
  });

  it("never touches a graph that is not a tutorial demo graph", async () => {
    const calls: [string, number][] = [];
    for (const name of ["my-graph", "tutorial-social-demo", "social-demo-a1", "tutorial-social-demo-a/b"]) {
      assert.equal(await expireTutorialDemoGraph(fakeClient(1, calls), name, 600), false);
    }
    assert.deepEqual(calls, []);
  });
});

describe("isExpiringTutorialDemoGraph (#2387)", () => {
  const ttlClient = (reply: unknown, calls: string[] = []) => ({
    connection: Promise.resolve({
      pTTL: async (key: string) => { calls.push(key); return reply; },
    }),
  });

  it("is true only for a demo graph whose expiry is still counting down", async () => {
    assert.equal(await isExpiringTutorialDemoGraph(ttlClient(1_500_000), "tutorial-social-demo-a1"), true);
    assert.equal(await isExpiringTutorialDemoGraph(ttlClient(-1), "tutorial-social-demo-a1"), false);
    assert.equal(await isExpiringTutorialDemoGraph(ttlClient(-2), "tutorial-social-demo-a1"), false);
  });

  it("answers without asking the server for any other graph name", async () => {
    const calls: string[] = [];
    assert.equal(await isExpiringTutorialDemoGraph(ttlClient(1_500_000, calls), "my-graph"), false);
    assert.deepEqual(calls, []);
  });
});
