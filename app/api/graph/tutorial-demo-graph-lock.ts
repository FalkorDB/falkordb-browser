import { randomUUID } from "node:crypto";
import { isTutorialDemoGraphName } from "../../../lib/tutorialDemoGraphs.ts";

const LOCK_PREFIX = "falkordb-browser:tutorial-demo-graph-lock:";
const LEASE_MS = 30_000;
const RENEW_INTERVAL_MS = 10_000;
const ACQUIRE_TIMEOUT_MS = 5_000;
const ACQUIRE_RETRY_MS = 100;

const RENEW_SCRIPT = `
if redis.call("GET", KEYS[1]) == ARGV[1] then
  return redis.call("PEXPIRE", KEYS[1], ARGV[2])
end
return 0
`;
const RELEASE_SCRIPT = `
if redis.call("GET", KEYS[1]) == ARGV[1] then
  return redis.call("DEL", KEYS[1])
end
return 0
`;

export type TutorialDemoGraphLockClient = {
  connection: Promise<{ sendCommand(args: string[]): Promise<unknown> }>;
};

export type TutorialDemoGraphLockLease = {
  assertOwned(): void;
  release(): Promise<void>;
};

export type TutorialDemoGraphLockConflictReason = "contended" | "ownership-lost" | "lease-expired";

export class TutorialDemoGraphLockConflictError extends Error {
  readonly reason: TutorialDemoGraphLockConflictReason;

  constructor(
    message = "Tutorial demo graph lock is no longer owned",
    reason: TutorialDemoGraphLockConflictReason = "ownership-lost",
  ) {
    super(message);
    this.name = "TutorialDemoGraphLockConflictError";
    this.reason = reason;
  }
}

export class TutorialDemoGraphLockUnavailableError extends Error {
  constructor(message = "Tutorial demo graph lock service is unavailable", options?: ErrorOptions) {
    super(message, options);
    this.name = "TutorialDemoGraphLockUnavailableError";
  }
}

export function tutorialDemoGraphLockKey(graphName: string): string {
  return `${LOCK_PREFIX}${graphName}`;
}

export async function acquireTutorialDemoGraphLocks(
  client: TutorialDemoGraphLockClient,
  graphNames: readonly string[],
  now: () => number = () => performance.now(),
): Promise<TutorialDemoGraphLockLease> {
  let connection: Awaited<TutorialDemoGraphLockClient["connection"]>;
  try {
    connection = await client.connection;
  } catch (error) {
    throw new TutorialDemoGraphLockUnavailableError("Failed to connect to the tutorial demo graph lock service", { cause: error });
  }

  const graphNamesToLock = [...new Set(graphNames.filter(isTutorialDemoGraphName))].sort();
  const locks: Array<{ key: string; token: string }> = [];
  const deadline = now() + ACQUIRE_TIMEOUT_MS;
  let lastRenewedAt = 0;
  let lastRenewedWallAt = 0;
  const leaseExpired = () => now() - lastRenewedAt >= LEASE_MS
    || Date.now() - lastRenewedWallAt >= LEASE_MS;

  try {
    for (const graphName of graphNamesToLock) {
      const key = tutorialDemoGraphLockKey(graphName);
      const token = randomUUID();

      for (;;) {
        const result = await runLockCommand(connection, ["SET", key, token, "NX", "PX", String(LEASE_MS)], "acquire");
        if (result === "OK") {
          locks.push({ key, token });
          break;
        }
        if (result !== null && result !== undefined) {
          throw new TutorialDemoGraphLockUnavailableError("Unexpected response while acquiring a tutorial demo graph lock");
        }
        const remaining = deadline - now();
        if (remaining <= 0) {
          throw new TutorialDemoGraphLockConflictError(
            "Timed out waiting for a tutorial demo graph lock",
            "contended",
          );
        }
        await new Promise<void>(resolve => setTimeout(resolve, Math.min(ACQUIRE_RETRY_MS, remaining)));
      }
    }

    lastRenewedAt = now();
    lastRenewedWallAt = Date.now();
    for (const lock of locks) await renewLock(connection, lock);
    if (leaseExpired()) {
      throw new TutorialDemoGraphLockConflictError(
        "Tutorial demo graph lock lease expired before it could be renewed",
        "lease-expired",
      );
    }
  } catch (error) {
    const cleanupError = await releaseLocks(connection, locks);
    if (error instanceof TutorialDemoGraphLockUnavailableError) throw error;
    if (cleanupError) throw cleanupError;
    throw error;
  }

  let failure: Error | undefined;
  let renewalTask: Promise<void> | undefined;
  const timer = setInterval(() => {
    if (failure || renewalTask) return;
    const renewalStartedAt = now();
    const renewalStartedWallAt = Date.now();
    renewalTask = renewLocks(connection, locks)
      .then(() => {
        if (leaseExpired()) {
          throw new TutorialDemoGraphLockConflictError(
            "Tutorial demo graph lock lease expired before it could be renewed",
            "lease-expired",
          );
        }
        lastRenewedAt = renewalStartedAt;
        lastRenewedWallAt = renewalStartedWallAt;
      })
      .catch(error => {
        failure = error instanceof Error ? error : new TutorialDemoGraphLockUnavailableError();
        clearInterval(timer);
      })
      .finally(() => { renewalTask = undefined; });
  }, RENEW_INTERVAL_MS);

  return {
    assertOwned() {
      if (failure) throw failure;
      if (leaseExpired()) {
        throw new TutorialDemoGraphLockConflictError(
          "Tutorial demo graph lock lease expired before it could be renewed",
          "lease-expired",
        );
      }
    },
    async release() {
      clearInterval(timer);
      await renewalTask;
      const releaseError = await releaseLocks(connection, locks);
      if (releaseError) throw releaseError;
      if (failure) throw failure;
    },
  };
}

async function renewLocks(
  connection: Awaited<TutorialDemoGraphLockClient["connection"]>,
  locks: Array<{ key: string; token: string }>,
): Promise<void> {
  for (const lock of locks) await renewLock(connection, lock);
}

async function renewLock(
  connection: Awaited<TutorialDemoGraphLockClient["connection"]>,
  lock: { key: string; token: string },
): Promise<void> {
  const result = await runLockCommand(
    connection,
    ["EVAL", RENEW_SCRIPT, "1", lock.key, lock.token, String(LEASE_MS)],
    "renew",
  );
  if (String(result) === "0") throw new TutorialDemoGraphLockConflictError();
  if (String(result) !== "1") {
    throw new TutorialDemoGraphLockUnavailableError("Unexpected response while renewing a tutorial demo graph lock");
  }
}

async function releaseLocks(
  connection: Awaited<TutorialDemoGraphLockClient["connection"]>,
  locks: Array<{ key: string; token: string }>,
): Promise<Error | undefined> {
  let firstError: Error | undefined;
  for (const lock of [...locks].reverse()) {
    try {
      const result = await runLockCommand(
        connection,
        ["EVAL", RELEASE_SCRIPT, "1", lock.key, lock.token],
        "release",
      );
      if (String(result) === "0" && !firstError) firstError = new TutorialDemoGraphLockConflictError();
      if (String(result) !== "0" && String(result) !== "1" && !firstError) {
        firstError = new TutorialDemoGraphLockUnavailableError("Unexpected response while releasing a tutorial demo graph lock");
      }
    } catch (error) {
      if (!(firstError instanceof TutorialDemoGraphLockUnavailableError)) {
        firstError = error instanceof Error ? error : new TutorialDemoGraphLockUnavailableError();
      }
    }
  }
  return firstError;
}

async function runLockCommand(
  connection: Awaited<TutorialDemoGraphLockClient["connection"]>,
  args: string[],
  operation: "acquire" | "renew" | "release",
): Promise<unknown> {
  try {
    return await connection.sendCommand(args);
  } catch (error) {
    throw new TutorialDemoGraphLockUnavailableError(
      `Failed to ${operation} a tutorial demo graph lock`,
      { cause: error },
    );
  }
}
