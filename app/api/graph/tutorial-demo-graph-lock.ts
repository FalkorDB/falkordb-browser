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
  abort?(): void;
};

type LockCommand = (
  args: string[],
  operation: "acquire" | "renew" | "release",
  timeout?: number,
) => Promise<unknown>;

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

export function tutorialDemoGraphLockConflictMessage(error: TutorialDemoGraphLockConflictError): string {
  return error.reason === "contended"
    ? "Another tutorial request is modifying this graph; retry shortly"
    : "Tutorial graph lock was lost; changes may have been applied. Verify graph state before retrying.";
}

export function tutorialDemoGraphLockKey(graphName: string): string {
  return `${LOCK_PREFIX}${graphName}`;
}

export async function acquireTutorialDemoGraphLocks(
  client: TutorialDemoGraphLockClient,
  graphNames: readonly string[],
  now: () => number = () => performance.now(),
): Promise<TutorialDemoGraphLockLease> {
  const deadline = now() + ACQUIRE_TIMEOUT_MS;
  let connection: Awaited<TutorialDemoGraphLockClient["connection"]>;
  try {
    connection = await waitForLockResponse(
      () => client.connection, "connect", ACQUIRE_TIMEOUT_MS, () => client.abort?.(),
    );
  } catch (error) {
    throw new TutorialDemoGraphLockUnavailableError("Failed to connect to the tutorial demo graph lock service", { cause: error });
  }

  const graphNamesToLock = [...new Set(graphNames.filter(isTutorialDemoGraphName))].sort();
  const locks: Array<{ key: string; token: string }> = [];
  const command: LockCommand = (args, operation, timeout = ACQUIRE_TIMEOUT_MS) =>
    runLockCommand(connection, args, operation, timeout, () => client.abort?.());
  let lastRenewedAt = 0;
  let lastRenewedWallAt = 0;
  const leaseExpired = () => now() - lastRenewedAt >= LEASE_MS
    || Date.now() - lastRenewedWallAt >= LEASE_MS;

  try {
    for (const graphName of graphNamesToLock) {
      const key = tutorialDemoGraphLockKey(graphName);
      const token = randomUUID();

      for (;;) {
        const remaining = deadline - now();
        if (remaining <= 0) {
          throw new TutorialDemoGraphLockConflictError(
            "Timed out waiting for a tutorial demo graph lock",
            "contended",
          );
        }
        const result = await command(
          ["SET", key, token, "NX", "PX", String(LEASE_MS)], "acquire",
          remaining,
        );
        if (result === "OK") {
          locks.push({ key, token });
          break;
        }
        if (result !== null && result !== undefined) {
          throw new TutorialDemoGraphLockUnavailableError("Unexpected response while acquiring a tutorial demo graph lock");
        }
        const timeLeft = deadline - now();
        if (timeLeft <= 0) continue;
        await new Promise<void>(resolve => setTimeout(resolve, Math.min(ACQUIRE_RETRY_MS, timeLeft)));
      }
    }

    lastRenewedAt = now();
    lastRenewedWallAt = Date.now();
    await renewLocks(command, locks);
    if (leaseExpired()) {
      throw new TutorialDemoGraphLockConflictError(
        "Tutorial demo graph lock lease expired before it could be renewed",
        "lease-expired",
      );
    }
  } catch (error) {
    const cleanupError = await releaseLocks(command, locks);
    if (error instanceof TutorialDemoGraphLockUnavailableError) throw error;
    if (cleanupError) throw cleanupError;
    throw error;
  }

  let failure: TutorialDemoGraphLockConflictError | undefined;
  let renewalTask: Promise<void> | undefined;
  const timer = setInterval(() => {
    if (failure || renewalTask) return;
    const renewalStartedAt = now();
    const renewalStartedWallAt = Date.now();
    renewalTask = renewLocks(command, locks)
      .then(() => {
        lastRenewedAt = renewalStartedAt;
        lastRenewedWallAt = renewalStartedWallAt;
        if (leaseExpired()) {
          throw new TutorialDemoGraphLockConflictError(
            "Tutorial demo graph lock lease expired before it could be renewed",
            "lease-expired",
          );
        }
      })
      .catch(error => {
        if (error instanceof TutorialDemoGraphLockConflictError) {
          failure = error;
          clearInterval(timer);
          return;
        }
        // The lease still holds until it expires, so a failed command is retried on the next tick.
        console.error("Could not renew a tutorial demo graph lock", error);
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
      const releaseError = await releaseLocks(command, locks);
      if (failure) throw failure;
      if (releaseError instanceof TutorialDemoGraphLockConflictError) throw releaseError;
      // The operation already ran under a valid lease: failing it now would invite a duplicate retry.
      if (releaseError) console.error("Could not release a tutorial demo graph lock; it expires on its own", releaseError);
    },
  };
}

async function renewLocks(
  command: LockCommand,
  locks: Array<{ key: string; token: string }>,
): Promise<void> {
  for (const lock of locks) await renewLock(command, lock);
}

async function renewLock(
  command: LockCommand,
  lock: { key: string; token: string },
): Promise<void> {
  const result = await command(
    ["EVAL", RENEW_SCRIPT, "1", lock.key, lock.token, String(LEASE_MS)],
    "renew",
  );
  if (String(result) === "0") throw new TutorialDemoGraphLockConflictError();
  if (String(result) !== "1") {
    throw new TutorialDemoGraphLockUnavailableError("Unexpected response while renewing a tutorial demo graph lock");
  }
}

async function releaseLocks(
  command: LockCommand,
  locks: Array<{ key: string; token: string }>,
): Promise<Error | undefined> {
  let firstError: Error | undefined;
  for (const lock of [...locks].reverse()) {
    try {
      const result = await command(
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
  timeout: number,
  abort: () => void,
): Promise<unknown> {
  return waitForLockResponse(() => connection.sendCommand(args), operation, timeout, abort);
}

async function waitForLockResponse<T>(
  execute: () => Promise<T>,
  operation: "connect" | "acquire" | "renew" | "release",
  timeout: number,
  abort: () => void,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const deadline = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        try {
          abort();
          reject(new TutorialDemoGraphLockUnavailableError(`Timed out while attempting to ${operation} a tutorial demo graph lock`));
        } catch (error) {
          reject(new TutorialDemoGraphLockUnavailableError("Failed to abort a stalled tutorial demo graph lock command", { cause: error }));
        }
      }, timeout);
    });
    return await Promise.race([execute(), deadline]);
  } catch (error) {
    if (error instanceof TutorialDemoGraphLockUnavailableError) throw error;
    throw new TutorialDemoGraphLockUnavailableError(
      `Failed to ${operation} a tutorial demo graph lock`,
      { cause: error },
    );
  } finally {
    if (timer) clearTimeout(timer);
  }
}
