/**
 * Switching the active connection is a two-sided move: the client pins the new
 * id, and the JWT callback swaps the host/port/username that id resolves to.
 * The server refuses to move the id when it cannot resolve the record, so a
 * response must explicitly confirm that the update was accepted. Publishing an
 * unconfirmed update would leave the pinned id and the
 * storage prefix (built from host/port/username) describing different
 * connections, which is exactly the state every "prefix and id agree" check
 * downstream assumes cannot happen.
 *
 * So every caller goes through this helper and treats a rejection like any
 * other failure: roll the pin back.
 */

export type SessionUpdater = (data: {
  activeConnectionId?: string | null;
}) => Promise<unknown>;

export type ConnectionUpdateScope = {
  authCycle: number;
  switchTicket: number;
  epoch: number;
};

export function createConnectionSwitchGate() {
  let ticket = 0;
  const pending = new Set<number>();
  return {
    get ticket() { return ticket; },
    get pending() { return pending.size; },
    begin() {
      ticket += 1;
      pending.add(ticket);
      return ticket;
    },
    finish(owner: number) {
      pending.delete(owner);
    },
    isLatest(owner: number) {
      return owner === ticket;
    },
    reset() {
      pending.clear();
    },
    invalidate() {
      ticket += 1;
      pending.clear();
    },
  };
}

export function createConnectionMutationCoordinator() {
  let owner: symbol | null = null;
  return {
    get pending() { return owner !== null; },
    run<T>(mutate: (isCurrent: () => boolean) => Promise<T>): Promise<T> {
      if (owner !== null) return Promise.reject(new Error("A connection change is already in progress"));
      const current = Symbol("connection mutation");
      owner = current;
      const isCurrent = () => owner === current;
      const promise = (async () => mutate(isCurrent))();
      const release = () => {
        if (isCurrent()) owner = null;
      };
      void promise.then(release, release);
      return promise;
    },
    invalidate() {
      owner = null;
    },
  };
}

export function createConnectionList<T extends { id: string }>(publish: (items: T[], complete: boolean) => void) {
  let items: T[] = [];
  let complete = false;
  const update = (next: T[]) => {
    items = [...next];
    publish(items, complete);
  };
  return {
    isComplete() { return complete; },
    replace(next: T[]) {
      complete = true;
      update(next);
    },
    reset() {
      complete = false;
      update([]);
    },
    add(item: T) {
      update([...items, item]);
    },
    remove(id: string) {
      const remaining = items.filter(item => item.id !== id);
      update(remaining);
      return remaining;
    },
    removalMode(id: string): "last" | "connection" | null {
      if (!complete || !items.some(item => item.id === id)) return null;
      return items.length === 1 ? "last" : "connection";
    },
  };
}

type ConnectionSelectorEnvironment = {
  getActive: () => string | null;
  begin: () => number;
  finish: (ticket: number) => void;
  isLatest: (ticket: number) => boolean;
  pin: (id: string | null) => void;
  remember: (id: string | null) => void;
  publish: (id: string | null, removed?: boolean) => void;
  update: (id: string, ticket: number) => Promise<void>;
};

export function createConnectionSelector(env: ConnectionSelectorEnvironment) {
  let pending: { id: string; promise: Promise<boolean> } | null = null;
  return {
    remove(id: string, sessionId: string | null | undefined): boolean {
      const active = env.getActive();
      if (active !== id && (active !== null || sessionId !== id)) return false;
      env.publish(null, true);
      env.pin(null);
      env.remember(null);
      return true;
    },
    select(id: string, rollbackTo?: string | null): Promise<boolean> {
      if (pending?.id === id) return pending.promise;
      if (pending) return Promise.reject(new Error("A connection switch is already in progress"));
      if (env.getActive() === id) return Promise.resolve(false);
      const operation = { id, promise: Promise.resolve(false) };
      operation.promise = (async () => {
        const ticket = env.begin();
        env.pin(id);
        try {
          await env.update(id, ticket);
          if (!env.isLatest(ticket)) {
            env.finish(ticket);
            return false;
          }
          env.remember(id);
          if (env.getActive() === id) env.finish(ticket);
          else env.publish(id);
          return true;
        } catch (error) {
          if (env.isLatest(ticket)) {
            const rollback = rollbackTo === undefined ? env.getActive() : rollbackTo;
            env.pin(rollback);
            if (rollback === null) {
              env.remember(null);
              env.publish(null);
            }
          }
          env.finish(ticket);
          throw error;
        }
      })();
      pending = operation;
      const release = () => {
        if (pending === operation) pending = null;
      };
      void operation.promise.then(release, release);
      return operation.promise;
    },
    invalidate() {
      pending = null;
    },
  };
}

export function createConnectionUpdateCoordinator() {
  let pending: { id: string; scope: ConnectionUpdateScope; promise: Promise<void>; invalidated: boolean } | null = null;
  return {
    get pending() { return pending !== null; },
    async waitForIdle(): Promise<void> {
      if (pending) await Promise.allSettled([pending.promise]);
    },
    select(id: string, scope: ConnectionUpdateScope, update: SessionUpdater): Promise<void> {
      if (pending && !pending.invalidated && pending.id === id && pending.scope.authCycle === scope.authCycle
          && pending.scope.switchTicket === scope.switchTicket && pending.scope.epoch === scope.epoch) {
        return pending.promise;
      }
      if (pending) return Promise.reject(new Error("A connection update is already in progress"));
      const promise = switchSessionConnection(update, id);
      const operation = { id, scope: { ...scope }, promise, invalidated: false };
      pending = operation;
      const release = () => {
        if (pending === operation) pending = null;
      };
      void promise.then(release, release);
      return promise;
    },
    invalidate() {
      if (pending) pending.invalidated = true;
    },
  };
}

export class ConnectionSwitchRejectedError extends Error {
  readonly authoritative: boolean;
  readonly adopted: string | null;

  constructor(requested: string, adopted: string | null, authoritative = false) {
    super(
      adopted === requested
        ? `Session did not confirm connection ${requested}`
        : `Session did not adopt connection ${requested}` +
          (adopted ? ` (still on ${adopted})` : " (no active connection)")
    );
    this.name = "ConnectionSwitchRejectedError";
    this.authoritative = authoritative;
    this.adopted = adopted;
  }
}

/**
 * Asks the session to adopt `connId` and verifies that it did.
 *
 * @throws ConnectionSwitchRejectedError when the server does not confirm the
 * requested connection in this update response.
 */
export default async function switchSessionConnection(
  updateSession: SessionUpdater,
  connId: string
): Promise<void> {
  const next = await updateSession({ activeConnectionId: connId });
  const session = next as {
    activeConnectionId?: string | null;
    connectionUpdateAccepted?: boolean;
  } | null | undefined;
  const adopted = session?.activeConnectionId ?? null;
  if (adopted !== connId || session?.connectionUpdateAccepted !== true) {
    throw new ConnectionSwitchRejectedError(
      connId,
      adopted,
      typeof session?.connectionUpdateAccepted === "boolean",
    );
  }
}
