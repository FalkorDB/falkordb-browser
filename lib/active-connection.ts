/**
 * The connection the UI currently considers active, injected into outgoing
 * requests as `X-Connection-Id`.
 *
 * Kept in a module of its own, with no imports, so that anything needing to pin
 * a request to a connection can read it — including helpers that must stay
 * loadable outside the Next runtime.
 */

// Not initialised from localStorage to avoid overriding restricted-user sessions.
// providers.tsx keeps it in sync after every render.
let activeConnectionId: string | null = null;

// Monotonic counter bumped whenever the active connection id actually changes.
// Async callers can capture it before a request and re-check it before applying
// results, so a switch (including A→B→A, where the id repeats) is still detected.
let connectionEpoch = 0;

export function createConnectionDispatchGate() {
  let owner: symbol | null = null;
  const independentOwners = new Set<symbol>();
  let generation = 0;
  const isBlocked = () => owner !== null || independentOwners.size > 0;
  return {
    get blocked() { return isBlocked(); },
    hold() {
      generation += 1;
      owner = Symbol("connection dispatch hold");
      return owner;
    },
    holdIndependent() {
      generation += 1;
      const token = Symbol("independent connection dispatch hold");
      independentOwners.add(token);
      return token;
    },
    capture() {
      if (isBlocked()) return null;
      const captured = generation;
      return () => !isBlocked() && captured === generation;
    },
    release(token: symbol) {
      if (independentOwners.delete(token)) return true;
      if (token !== owner) return false;
      owner = null;
      return true;
    },
  };
}

export const connectionDispatchGate = createConnectionDispatchGate();

export function selectDiscoveryConnection(
  connections: ReadonlyArray<{ id: string }>,
  savedId: string | null,
  sessionId: string | null,
  sessionChanged: boolean,
): string | null {
  if (sessionId && !connections.some(connection => connection.id === sessionId)) return null;
  if (sessionChanged) {
    return sessionId;
  }
  return connections.find(connection => connection.id === savedId)?.id ?? connections[0]?.id ?? null;
}

export function createDiscoveryCoordinator() {
  let pending: { identity: string; promise: Promise<void> } | null = null;
  return {
    run(identity: string, discover: (isCurrent: () => boolean) => Promise<void>): Promise<void> {
      if (pending?.identity === identity) return pending.promise;
      const operation = { identity, promise: Promise.resolve() };
      const isCurrent = () => pending === operation;
      operation.promise = Promise.resolve().then(() => isCurrent() ? discover(isCurrent) : undefined);
      pending = operation;
      const release = () => {
        if (isCurrent()) pending = null;
      };
      void operation.promise.then(release, release);
      return operation.promise;
    },
    invalidate() {
      pending = null;
    },
  };
}

export function classifyConnectionPin(
  currentId: string | null,
  sessionId: string | null | undefined,
  targetId: string,
): "already-pinned" | "same-session-bootstrap" | "changed" {
  if (currentId === targetId) return "already-pinned";
  if (currentId === null && sessionId === targetId) return "same-session-bootstrap";
  return "changed";
}

export function setActiveConnectionIdGlobal(id: string | null) {
  // Bump only when switching AWAY from an already-established connection (the old
  // id is non-null). The initial null→id establishment on every page load is not
  // a "switch" and must not discard the first graph-list load / query, which
  // capture the epoch before the connection id settles.
  if (activeConnectionId !== null && id !== activeConnectionId) connectionEpoch += 1;
  activeConnectionId = id;
}

export function getActiveConnectionIdGlobal(): string | null {
  return activeConnectionId;
}

export function getConnectionEpoch(): number {
  return connectionEpoch;
}
