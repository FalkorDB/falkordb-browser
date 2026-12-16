import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { ErrorReply } from "@redis/client";
import { expireTutorialDemoGraph, renewTutorialDemoGraph, tutorialDemoGraphExpiry } from "./tutorial-ttl.ts";

type Call = [string, ...unknown[]];

const fakeClient = (options: { pttl?: unknown; expire?: (...args: unknown[]) => unknown; roQuery?: () => unknown } = {}, calls: Call[] = []) => ({
  connection: Promise.resolve({
    pTTL: async (key: string) => { calls.push(["pttl", key]); return options.pttl ?? -1; },
    pExpire: async (key: string, ms: number, mode?: string) => {
      calls.push(["pexpire", key, ms, mode]);
      return options.expire ? options.expire(key, ms, mode) : 1;
    },
  }),
  selectGraph: (name: string) => ({
    roQuery: async () => { calls.push(["roquery", name]); return options.roQuery ? options.roQuery() : { data: [] }; },
  }),
});

describe("expireTutorialDemoGraph (#2387)", () => {
  it("sets the expiry in milliseconds on a demo graph and reports that the key exists", async () => {
    const calls: Call[] = [];
    assert.equal(await expireTutorialDemoGraph(fakeClient({}, calls), "tutorial-social-demo-a1", 1800), true);
    assert.deepEqual(calls, [["pexpire", "tutorial-social-demo-a1", 1_800_000, undefined]]);
  });

  it("reports a missing graph without throwing", async () => {
    assert.equal(await expireTutorialDemoGraph(fakeClient({ expire: () => 0 }), "tutorial-social-test-a1", 60), false);
  });

  it("never touches a graph that is not a tutorial demo graph", async () => {
    const calls: Call[] = [];
    for (const name of ["my-graph", "tutorial-social-demo", "social-demo-a1", "tutorial-social-demo-a/b"]) {
      assert.equal(await expireTutorialDemoGraph(fakeClient({}, calls), name, 600), false);
    }
    assert.deepEqual(calls, []);
  });
});

describe("tutorialDemoGraphExpiry (#2387)", () => {
  it("tells a missing graph, a persistent one and one still counting down apart", async () => {
    assert.equal(await tutorialDemoGraphExpiry(fakeClient({ pttl: -2 }), "tutorial-social-demo-a1"), "missing");
    assert.equal(await tutorialDemoGraphExpiry(fakeClient({ pttl: -1 }), "tutorial-social-demo-a1"), "persistent");
    assert.equal(await tutorialDemoGraphExpiry(fakeClient({ pttl: 1_500_000 }), "tutorial-social-demo-a1"), "expiring");
  });

  it("counts a graph with no time left as still expiring, because only -1 means persistent", async () => {
    assert.equal(await tutorialDemoGraphExpiry(fakeClient({ pttl: 0 }), "tutorial-social-demo-a1"), "expiring");
  });

  it("only ever calls a key a graph after the server accepted a graph query on it", async () => {
    const calls: Call[] = [];
    assert.equal(await tutorialDemoGraphExpiry(fakeClient({ pttl: 1_500_000 }, calls), "tutorial-social-demo-a1"), "expiring");
    assert.deepEqual(calls, [["pttl", "tutorial-social-demo-a1"], ["roquery", "tutorial-social-demo-a1"]]);

    const missing: Call[] = [];
    await tutorialDemoGraphExpiry(fakeClient({ pttl: -2 }, missing), "tutorial-social-demo-a1");
    assert.deepEqual(missing, [["pttl", "tutorial-social-demo-a1"]]);
  });

  it("leaves a key that is not a graph alone, even when it has an expiry", async () => {
    for (const message of [
      "WRONGTYPE Operation against a key holding the wrong kind of value",
      "Existing key has wrong Redis type",
    ]) {
      const wrongType = () => { throw new ErrorReply(message); };
      assert.equal(await tutorialDemoGraphExpiry(fakeClient({ pttl: 1_500_000, roQuery: wrongType }), "tutorial-social-demo-a1"), "not-graph");
    }
  });

  it("detects a persistent key that is not a graph even when PTTL is -1", async () => {
    for (const message of [
      "WRONGTYPE Operation against a key holding the wrong kind of value",
      "Existing key has wrong Redis type",
    ]) {
      const wrongType = () => { throw new ErrorReply(message); };
      assert.equal(await tutorialDemoGraphExpiry(fakeClient({ pttl: -1, roQuery: wrongType }), "tutorial-social-demo-a1"), "not-graph");
    }
  });

  it("reports a graph that expired between the two reads as missing", async () => {
    const emptyKey = () => { throw new ErrorReply("ERR Invalid graph operation on empty key"); };
    assert.equal(await tutorialDemoGraphExpiry(fakeClient({ pttl: 1_500_000, roQuery: emptyKey }), "tutorial-social-demo-a1"), "missing");
  });

  it("does not mistake a failing server for a foreign key", async () => {
    const busy = () => { throw new ErrorReply("ERR Max pending queries exceeded"); };
    const down = () => { throw new Error("connect ECONNREFUSED"); };
    await assert.rejects(tutorialDemoGraphExpiry(fakeClient({ pttl: 1_500_000, roQuery: busy }), "tutorial-social-demo-a1"), /Max pending/);
    await assert.rejects(tutorialDemoGraphExpiry(fakeClient({ pttl: 1_500_000, roQuery: down }), "tutorial-social-demo-a1"), /ECONNREFUSED/);
    const similar = () => { throw new ErrorReply("Existing key has wrong Redis type: unexpected detail"); };
    await assert.rejects(tutorialDemoGraphExpiry(fakeClient({ pttl: 1_500_000, roQuery: similar }), "tutorial-social-demo-a1"), /unexpected detail/);
  });

  it("treats every other graph name as persistent without asking the server", async () => {
    const calls: Call[] = [];
    assert.equal(await tutorialDemoGraphExpiry(fakeClient({ pttl: 1_500_000 }, calls), "my-graph"), "persistent");
    assert.equal(await tutorialDemoGraphExpiry(fakeClient({ pttl: -2 }, calls), "tutorial-social-demo"), "persistent");
    assert.deepEqual(calls, []);
  });
});

describe("renewTutorialDemoGraph (#2387)", () => {
  it("renews only an expiry that is still set, so a key that turned persistent is not given one", async () => {
    const calls: Call[] = [];
    assert.equal(await renewTutorialDemoGraph(fakeClient({}, calls), "tutorial-social-demo-a1", 600), true);
    assert.deepEqual(calls, [["pexpire", "tutorial-social-demo-a1", 600_000, "XX"]]);
    assert.equal(await renewTutorialDemoGraph(fakeClient({ expire: () => 0 }), "tutorial-social-demo-a1", 600), false);
  });

  it("falls back to a plain renewal on a server older than Redis 7.0, which has no XX", async () => {
    const calls: Call[] = [];
    const old = (_key: unknown, _ms: unknown, mode: unknown) => {
      if (mode) throw new ErrorReply("ERR syntax error");
      return 1;
    };
    assert.equal(await renewTutorialDemoGraph(fakeClient({ expire: old }, calls), "tutorial-social-demo-a1", 600), true);
    assert.deepEqual(calls, [
      ["pexpire", "tutorial-social-demo-a1", 600_000, "XX"],
      ["pexpire", "tutorial-social-demo-a1", 600_000, undefined],
    ]);
  });

  it("does not hide a refused command or a lost connection behind the fallback", async () => {
    const denied = () => { throw new ErrorReply("NOPERM this user has no permissions to run the 'pexpire' command"); };
    const down = () => { throw new Error("connect ECONNREFUSED"); };
    await assert.rejects(renewTutorialDemoGraph(fakeClient({ expire: denied }), "tutorial-social-demo-a1", 600), /NOPERM/);
    await assert.rejects(renewTutorialDemoGraph(fakeClient({ expire: down }), "tutorial-social-demo-a1", 600), /ECONNREFUSED/);
  });

  it("never touches a graph that is not a tutorial demo graph", async () => {
    const calls: Call[] = [];
    assert.equal(await renewTutorialDemoGraph(fakeClient({}, calls), "my-graph", 600), false);
    assert.deepEqual(calls, []);
  });
});
