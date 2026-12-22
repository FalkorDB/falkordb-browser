import assert from "node:assert/strict";
import test from "node:test";
import {
  acquireTutorialDemoGraphLocks,
  TutorialDemoGraphLockConflictError,
  TutorialDemoGraphLockUnavailableError,
  type TutorialDemoGraphLockClient,
} from "./tutorial-demo-graph-lock.ts";

type CommandHandler = (args: string[]) => unknown;

function fakeClient(handle: CommandHandler) {
  const commands: string[][] = [];
  const client: TutorialDemoGraphLockClient = {
    connection: Promise.resolve({
      async sendCommand(args) {
        commands.push([...args]);
        return handle(args);
      },
    }),
  };
  return { client, commands };
}

const demoOne = "tutorial-social-demo-a1";
const demoTwo = "tutorial-social-test-b2";
const lockOne = `falkordb-browser:tutorial-demo-graph-lock:${demoOne}`;
const lockTwo = `falkordb-browser:tutorial-demo-graph-lock:${demoTwo}`;
const successfulCommand: CommandHandler = (args) => args[0] === "SET" ? "OK" : 1;

test("acquires a demo graph lock with a token and a 30-second lease", async () => {
  const { client, commands } = fakeClient(successfulCommand);

  const lease = await acquireTutorialDemoGraphLocks(client, [demoOne]);
  const [set, renew] = commands;

  try {
    assert.equal(set[0], "SET");
    assert.equal(set[1], lockOne);
    assert.match(set[2], /^[0-9a-f-]{36}$/);
    assert.deepEqual(set.slice(3), ["NX", "PX", "30000"]);
    assert.equal(renew[0], "EVAL");
    assert.equal(renew[3], lockOne);
    assert.equal(renew[4], set[2]);
  } finally {
    await lease.release();
  }

  const release = commands.at(-1);
  assert.equal(release?.[0], "EVAL");
  assert.equal(release?.[3], lockOne);
  assert.equal(release?.[4], set[2]);
});

test("sorts and deduplicates multiple demo graph locks", async () => {
  const { client, commands } = fakeClient(successfulCommand);

  const lease = await acquireTutorialDemoGraphLocks(client, [demoTwo, demoOne, demoOne, "my-graph"]);

  try {
    assert.deepEqual(
      commands.filter(([command]) => command === "SET").map(([, key]) => key),
      [lockOne, lockTwo],
    );
  } finally {
    await lease.release();
  }

  const untouched = fakeClient(successfulCommand);
  const emptyLease = await acquireTutorialDemoGraphLocks(untouched.client, ["my-graph"]);
  try {
    assert.deepEqual(untouched.commands, []);
  } finally {
    await emptyLease.release();
  }
  assert.deepEqual(untouched.commands, []);
});

test("reports contention after five seconds", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  t.mock.method(performance, "now", () => Date.now());
  const { client } = fakeClient(() => null);

  const acquisition = acquireTutorialDemoGraphLocks(client, [demoOne]);
  await new Promise<void>(resolve => setImmediate(resolve));
  t.mock.timers.tick(5_000);

  await assert.rejects(acquisition, TutorialDemoGraphLockConflictError);
});

test("reports contention without issuing another command after the deadline", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  t.mock.method(performance, "now", () => Date.now());
  let attempts = 0;
  const { client, commands } = fakeClient(() => {
    attempts += 1;
    return attempts === 1 ? null : new Promise(resolve => setTimeout(() => resolve(null), 2));
  });

  const acquisition = acquireTutorialDemoGraphLocks(client, [demoOne]);
  const rejected = assert.rejects(acquisition, (error: unknown) =>
    error instanceof TutorialDemoGraphLockConflictError && error.reason === "contended");
  await new Promise<void>(resolve => setImmediate(resolve));
  t.mock.timers.tick(5_000);
  await new Promise<void>(resolve => setImmediate(resolve));
  t.mock.timers.tick(2);
  await rejected;
  assert.equal(commands.length, 1);
});

test("fails when the lock connection never becomes available", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  t.mock.method(performance, "now", () => Date.now());
  const acquisition = acquireTutorialDemoGraphLocks({ connection: new Promise(() => {}) }, [demoOne]);
  let settled = false;
  void acquisition.then(() => { settled = true; }, () => { settled = true; });
  t.mock.timers.tick(5_000);
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(settled, true);
  await assert.rejects(acquisition, TutorialDemoGraphLockUnavailableError);
});

test("fails a stalled acquisition without waiting indefinitely for the Redis reply", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  t.mock.method(performance, "now", () => Date.now());
  let resolveCommand!: (result: string) => void;
  const command = new Promise<string>(resolve => { resolveCommand = resolve; });
  const { client, commands } = fakeClient(() => command);
  let aborted = false;
  const acquisition = acquireTutorialDemoGraphLocks({ ...client, abort() { aborted = true; } }, [demoOne]);
  let settled = false;
  void acquisition.then(() => { settled = true; }, () => { settled = true; });
  await new Promise<void>(resolve => setImmediate(resolve));
  t.mock.timers.tick(5_000);
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(settled, true);
  await assert.rejects(acquisition, TutorialDemoGraphLockUnavailableError);
  assert.equal(aborted, true);
  resolveCommand("OK");
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.deepEqual(commands.map(([name]) => name), ["SET"]);
});

test("reports a stalled acquisition whose connection cannot be aborted", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  t.mock.method(performance, "now", () => Date.now());
  const abortError = new Error("destroy failed");
  const { client } = fakeClient(() => new Promise(() => {}));
  const acquisition = acquireTutorialDemoGraphLocks({ ...client, abort() { throw abortError; } }, [demoOne]);
  const rejected = assert.rejects(acquisition, (error: unknown) =>
    error instanceof TutorialDemoGraphLockUnavailableError
    && /Failed to abort/.test(error.message)
    && error.cause === abortError);
  await new Promise<void>(resolve => setImmediate(resolve));
  t.mock.timers.tick(5_000);
  await rejected;
});

test("release finishes when a periodic renewal never replies", async (t) => {
  const logged = t.mock.method(console, "error", () => {});
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"] });
  t.mock.method(performance, "now", () => Date.now());
  let renewals = 0;
  const { client, commands } = fakeClient(args => {
    if (args[0] === "SET") return "OK";
    if (args[1].includes("PEXPIRE")) return ++renewals === 1 ? 1 : new Promise(() => {});
    return 1;
  });
  const lease = await acquireTutorialDemoGraphLocks(client, [demoOne]);
  t.mock.timers.tick(10_000);
  await new Promise<void>(resolve => setImmediate(resolve));
  const release = lease.release();
  let settled = false;
  void release.then(() => { settled = true; }, () => { settled = true; });
  t.mock.timers.tick(5_000);
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(settled, true);
  await release;
  assert.equal(logged.mock.callCount(), 1);
  assert.ok(commands.some(([command, script]) => command === "EVAL" && script.includes("DEL")));
});

test("logs a stalled release without waiting indefinitely for the Redis reply", async (t) => {
  const logged = t.mock.method(console, "error", () => {});
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"] });
  t.mock.method(performance, "now", () => Date.now());
  const { client } = fakeClient(args =>
    args[0] === "SET" ? "OK" : args[1].includes("PEXPIRE") ? 1 : new Promise(() => {}),
  );
  const lease = await acquireTutorialDemoGraphLocks(client, [demoOne]);
  const release = lease.release();
  let settled = false;
  void release.then(() => { settled = true; }, () => { settled = true; });
  await new Promise<void>(resolve => setImmediate(resolve));
  t.mock.timers.tick(5_000);
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(settled, true);
  await release;
  assert.equal(logged.mock.callCount(), 1);
});

test("does not release a lock after another token takes ownership", async () => {
  let owner = "";
  let replaceOwner = false;
  const { client, commands } = fakeClient((args) => {
    if (args[0] === "SET") {
      owner = args[2];
      return "OK";
    }
    if (args[0] === "EVAL" && args[1].includes("PEXPIRE")) {
      if (replaceOwner) return 0;
      return owner === args[4] ? 1 : 0;
    }
    if (args[0] === "EVAL" && args[1].includes("DEL")) {
      if (owner !== args[4]) return 0;
      owner = "";
      return 1;
    }
    throw new Error(`Unexpected command: ${args[0]}`);
  });

  const lease = await acquireTutorialDemoGraphLocks(client, [demoOne]);
  replaceOwner = true;
  owner = "new-owner";

  await assert.rejects(lease.release(), TutorialDemoGraphLockConflictError);
  assert.equal(owner, "new-owner");
  assert.equal(commands.at(-1)?.[4], commands[0][2]);
});

test("renews the lease every ten seconds and reports lost ownership", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval", "Date"] });
  t.mock.method(performance, "now", () => Date.now());
  let owner = "";
  const { client, commands } = fakeClient((args) => {
    if (args[0] === "SET") {
      owner = args[2];
      return "OK";
    }
    if (args[0] === "EVAL" && args[1].includes("PEXPIRE")) {
      return owner === args[4] ? 1 : 0;
    }
    if (args[0] === "EVAL" && args[1].includes("DEL")) {
      if (owner !== args[4]) return 0;
      owner = "";
      return 1;
    }
    throw new Error(`Unexpected command: ${args[0]}`);
  });

  const lease = await acquireTutorialDemoGraphLocks(client, [demoOne]);
  t.mock.timers.tick(10_000);
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(commands.filter(([, script]) => script?.includes("PEXPIRE")).length, 2);

  owner = "replacement-owner";
  t.mock.timers.tick(10_000);
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.throws(() => lease.assertOwned(), TutorialDemoGraphLockConflictError);
  await assert.rejects(lease.release(), TutorialDemoGraphLockConflictError);
  assert.equal(owner, "replacement-owner");
});

test("rejects a lease when the initial renewal response arrives after its deadline", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval", "Date"] });
  t.mock.method(performance, "now", () => Date.now());
  let resolveRenewal!: (result: number) => void;
  const renewal = new Promise<number>(resolve => { resolveRenewal = resolve; });
  const { client, commands } = fakeClient(args =>
    args[0] === "SET" ? "OK" : args[1].includes("PEXPIRE") ? renewal : 1,
  );
  const acquisition = acquireTutorialDemoGraphLocks(client, [demoOne]);
  await new Promise<void>(resolve => setImmediate(resolve));
  t.mock.timers.tick(30_000);
  resolveRenewal(1);
  const outcome = await acquisition.then(
    lease => ({ lease, error: undefined }),
    error => ({ lease: undefined, error }),
  );
  if (outcome.lease) await outcome.lease.release();
  assert.ok(outcome.error instanceof TutorialDemoGraphLockConflictError);
  assert.equal(outcome.error.reason, "lease-expired");
  assert.ok(commands.some(([command, script]) => command === "EVAL" && script.includes("DEL")));
});

test("a failed renewal is retried while the lease still holds", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval", "Date"] });
  t.mock.method(performance, "now", () => Date.now());
  const logged = t.mock.method(console, "error", () => {});
  let renewals = 0;
  const { client } = fakeClient(args => {
    if (args[0] === "SET") return "OK";
    if (args[1].includes("PEXPIRE") && ++renewals === 2) throw new Error("Socket closed unexpectedly");
    return 1;
  });
  const lease = await acquireTutorialDemoGraphLocks(client, [demoOne]);
  for (let tick = 0; tick < 4; tick += 1) {
    t.mock.timers.tick(10_000);
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.doesNotThrow(() => lease.assertOwned());
  }
  assert.equal(logged.mock.callCount(), 1);
  await lease.release();
});

test("a lock won just before the deadline still gets a full renewal", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"] });
  t.mock.method(performance, "now", () => Date.now());
  let finishRenewal!: (result: number) => void;
  const { client } = fakeClient(args => {
    if (args[0] === "SET") return Date.now() >= 4_900 ? "OK" : null;
    return args[1].includes("PEXPIRE") ? new Promise<number>(resolve => { finishRenewal = resolve; }) : 1;
  });
  const acquisition = acquireTutorialDemoGraphLocks(client, [demoOne]);
  for (let elapsed = 0; elapsed < 4_900; elapsed += 100) {
    await new Promise<void>(resolve => setImmediate(resolve));
    t.mock.timers.tick(100);
  }
  await new Promise<void>(resolve => setImmediate(resolve));
  t.mock.timers.tick(300);
  finishRenewal(1);
  await (await acquisition).release();
});

test("rejects a periodic renewal that completes after its original lease deadline", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval", "Date"] });
  t.mock.method(performance, "now", () => Date.now());
  let renewals = 0;
  let resolveRenewal!: (result: number) => void;
  const renewal = new Promise<number>(resolve => { resolveRenewal = resolve; });
  const { client } = fakeClient(args => {
    if (args[0] === "SET") return "OK";
    if (args[1].includes("PEXPIRE")) return ++renewals === 1 ? 1 : renewal;
    return 1;
  });
  const lease = await acquireTutorialDemoGraphLocks(client, [demoOne]);
  t.after(async () => { await lease.release().catch(() => {}); });
  t.mock.timers.tick(10_000);
  await new Promise<void>(resolve => setImmediate(resolve));
  t.mock.timers.tick(30_000);
  resolveRenewal(1);
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.throws(() => lease.assertOwned(), (error: unknown) =>
    error instanceof TutorialDemoGraphLockConflictError && error.reason === "lease-expired",
  );
});

test("expires the lease when the monotonic deadline passes despite a backward wall-clock adjustment", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval", "Date"], now: 100_000 });
  let elapsed = 0;
  const { client } = fakeClient(successfulCommand);
  const lease = await acquireTutorialDemoGraphLocks(client, [demoOne], () => elapsed);
  try {
    t.mock.timers.setTime(Date.now() - 60_000);
    elapsed = 30_000;
    assert.throws(() => lease.assertOwned(), (error: unknown) =>
      error instanceof TutorialDemoGraphLockConflictError && error.reason === "lease-expired",
    );
  } finally {
    await lease.release();
  }
});

test("expires the lease when wall time advances while the monotonic clock is paused", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval", "Date"] });
  const { client } = fakeClient(successfulCommand);
  const lease = await acquireTutorialDemoGraphLocks(client, [demoOne], () => 0);
  try {
    t.mock.timers.setTime(30_000);
    assert.throws(() => lease.assertOwned(), (error: unknown) =>
      error instanceof TutorialDemoGraphLockConflictError && error.reason === "lease-expired",
    );
  } finally {
    await lease.release();
  }
});

test("fails acquisition before returning a lease when Lua is unavailable", async () => {
  const { client, commands } = fakeClient((args) => {
    if (args[0] === "SET") return "OK";
    throw new Error("NOPERM EVAL");
  });

  await assert.rejects(
    acquireTutorialDemoGraphLocks(client, [demoOne]),
    TutorialDemoGraphLockUnavailableError,
  );
  assert.equal(commands.filter(([command]) => command === "SET").length, 1);
  assert.equal(commands.filter(([command, script]) => command === "EVAL" && script.includes("PEXPIRE")).length, 1);
  assert.equal(commands.filter(([command, script]) => command === "EVAL" && script.includes("DEL")).length, 1);
});

test("releases earlier locks when a later lock command fails", async () => {
  const released: string[] = [];
  const { client } = fakeClient((args) => {
    if (args[0] === "SET") {
      if (args[1] === lockTwo) throw new Error("connection lost");
      return "OK";
    }
    if (args[0] === "EVAL" && args[1].includes("PEXPIRE")) return 1;
    if (args[0] === "EVAL" && args[1].includes("DEL")) {
      released.push(args[3]);
      return 1;
    }
    throw new Error(`Unexpected command: ${args[0]}`);
  });

  await assert.rejects(
    acquireTutorialDemoGraphLocks(client, [demoOne, demoTwo]),
    TutorialDemoGraphLockUnavailableError,
  );
  assert.deepEqual(released, [lockOne]);
});

test("reports a rejected connection and unexpected acquisition or renewal replies", async () => {
  const disconnected: TutorialDemoGraphLockClient = { connection: Promise.reject(new Error("offline")) };
  await assert.rejects(acquireTutorialDemoGraphLocks(disconnected, [demoOne]), TutorialDemoGraphLockUnavailableError);

  for (const failAt of ["SET", "renew"] as const) {
    const { client, commands } = fakeClient(args => {
      if (args[0] === "SET") return failAt === "SET" ? "invalid" : "OK";
      if (args[1].includes("PEXPIRE")) return "invalid";
      return 1;
    });
    await assert.rejects(acquireTutorialDemoGraphLocks(client, [demoOne]), TutorialDemoGraphLockUnavailableError);
    assert.equal(commands.some(([command, script]) => command === "EVAL" && script.includes("DEL")), failAt === "renew");
  }
});

test("logs a failed release and still attempts cleanup of every lock", async (t) => {
  const logged = t.mock.method(console, "error", () => {});
  const { client, commands } = fakeClient(args => {
    if (args[0] === "SET") return "OK";
    if (args[1].includes("PEXPIRE")) return 1;
    return args[3] === lockTwo ? "invalid" : 1;
  });
  const lease = await acquireTutorialDemoGraphLocks(client, [demoOne, demoTwo]);
  await lease.release();
  assert.equal(logged.mock.callCount(), 1);
  assert.deepEqual(
    commands.filter(([command, script]) => command === "EVAL" && script.includes("DEL")).map(args => args[3]),
    [lockTwo, lockOne],
  );
});

test("reports cleanup failure when a later acquisition is contended", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  t.mock.method(performance, "now", () => Date.now());
  const { client, commands } = fakeClient(args => {
    if (args[0] === "SET") return args[1] === lockOne ? "OK" : null;
    if (args[1].includes("DEL")) return "invalid";
    return 1;
  });
  const acquisition = acquireTutorialDemoGraphLocks(client, [demoOne, demoTwo]);
  await new Promise<void>(resolve => setImmediate(resolve));
  t.mock.timers.tick(5_000);
  await assert.rejects(acquisition, TutorialDemoGraphLockUnavailableError);
  assert.ok(commands.some(([command, script]) => command === "EVAL" && script.includes("DEL")));
});

test("rejects a lease while renewal is still stalled past expiry", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval", "Date"] });
  t.mock.method(performance, "now", () => Date.now());
  let renewals = 0;
  let resolveRenewal!: (result: number) => void;
  const renewal = new Promise<number>(resolve => { resolveRenewal = resolve; });
  const { client } = fakeClient(args => {
    if (args[0] === "SET") return "OK";
    if (args[1].includes("PEXPIRE")) return ++renewals === 1 ? 1 : renewal;
    return 1;
  });
  const lease = await acquireTutorialDemoGraphLocks(client, [demoOne]);
  try {
    t.mock.timers.tick(10_000);
    await new Promise<void>(resolve => setImmediate(resolve));
    t.mock.timers.tick(20_000);
    assert.throws(() => lease.assertOwned(), (error: unknown) =>
      error instanceof TutorialDemoGraphLockConflictError && error.reason === "lease-expired",
    );
  } finally {
    resolveRenewal(1);
    await lease.release().catch(error => {
      assert.ok(error instanceof TutorialDemoGraphLockConflictError);
    });
  }
});
