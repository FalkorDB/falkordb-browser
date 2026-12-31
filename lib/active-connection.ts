/**
 * The connection the UI currently considers active, injected into outgoing
 * requests as `X-Connection-Id`.
 *
 * Kept in a module of its own so that anything needing to pin
 * a request to a connection can read it — including helpers that must stay
 * loadable outside the Next runtime.
 */

import { ConnectionSwitchRejectedError } from "./connection-switch.ts";

// Not initialised from localStorage to avoid overriding restricted-user sessions.
// providers.tsx keeps it in sync after every render.
let activeConnectionId: string | null = null;

// Monotonic counter bumped whenever the active connection id actually changes.
// Async callers can capture it before a request and re-check it before applying
// results, so a switch (including A→B→A, where the id repeats) is still detected.
let connectionEpoch = 0;

export type DiscoveryPinOwner = { id: string; epoch: number; switchTicket: number; lineage: symbol };
export type DiscoveryPinRecovery = {
  failed: DiscoveryPinOwner;
  pending: readonly DiscoveryPinOwner[];
  epoch: number;
};
type DiscoveryStatus = "authenticated" | "loading" | "unauthenticated";
type DiscoveryPinState = { id: string | null; epoch: number; switchTicket: number; status: DiscoveryStatus; owner: DiscoveryPinOwner | null };
type Ref<T> = { current: T };

export function isCurrentConnectionSession(identity: string, current: string | null | undefined, status: DiscoveryStatus): boolean {
  return identity === current && status !== "unauthenticated";
}

export function captureGraphSessionOwner(getSession: () => { identity: string | null | undefined; status: DiscoveryStatus }): () => boolean {
  const { identity, status } = getSession();
  return () => {
    const current = getSession();
    return identity != null && status !== "unauthenticated"
      && isCurrentConnectionSession(identity, current.identity, current.status);
  };
}

export function shouldShowConnectionUpdateWait(
  status: DiscoveryStatus,
  pending: boolean,
  waiting: boolean,
  owner: string | null,
  current: string | null | undefined,
): boolean {
  return status !== "unauthenticated" && current != null && owner === current
    && (pending || waiting);
}

export async function waitForCurrentConnectionUpdate(
  wait: () => Promise<void>,
  isCurrent: () => boolean,
  setWaiting: (waiting: boolean) => void,
): Promise<boolean> {
  if (!isCurrent()) return false;
  setWaiting(true);
  try {
    await wait();
  } finally {
    if (isCurrent()) setWaiting(false);
  }
  return isCurrent();
}

export function shouldStartDiscovery(synchronized: boolean, running: boolean, attempted: boolean, busy: boolean): boolean {
  return !synchronized && !busy && (!attempted || running);
}

export function requestDiscoveryRetry(attempted: Ref<boolean>, synchronized: boolean, running: boolean, busy: boolean): boolean {
  if (synchronized || running || busy || !attempted.current) return false;
  attempted.current = false;
  return true;
}

export function shouldResetConnectionGraph(owner: string | null, current: string | null, forceReset: boolean): boolean {
  return owner !== null && (forceReset || (current !== null && owner !== current));
}

export function shouldReleaseConnectionSwitchAfterGraphReset(active: string | null, pending: number): boolean {
  return active !== null || pending === 0;
}

export function areGraphTabsReady(input: {
  tutorialOpen: boolean;
  graphNamesLoaded: boolean;
  timeoutLoaded: boolean;
  tutorialRecoveryReady: boolean;
  graphRead: number | null;
}): boolean {
  return input.graphRead !== null && (input.tutorialOpen || input.graphNamesLoaded)
    && input.timeoutLoaded && input.tutorialRecoveryReady;
}

export function displayedActiveConnection<T extends { id: string }>(
  connections: readonly T[],
  activeId: string | null,
  sessionId: string | null | undefined,
  graphRead: number | null,
): T | null {
  if (graphRead === null) return null;
  const effectiveId = activeId ?? sessionId;
  return connections.find(connection => connection.id === effectiveId) ?? connections[0] ?? null;
}

export function shouldReuseBootstrapGraphList(
  bootstrap: { id: string; epoch: number; isCurrent: () => boolean } | null,
  activeId: string | null,
  epoch: number,
  pending: (() => boolean) | null,
  ready: boolean,
): boolean {
  return bootstrap !== null && bootstrap.id === activeId && bootstrap.epoch === epoch
    && pending === bootstrap.isCurrent && bootstrap.isCurrent() && ready;
}

export function createConnectionGraphReadGate() {
  let blocked = false;
  let revision = 0;
  return {
    capture() { return blocked ? null : revision; },
    isCurrent(token: number | null) { return token !== null && !blocked && token === revision; },
    block() { blocked = true; revision += 1; },
    invalidate() { revision += 1; },
    reset() { blocked = false; revision += 1; },
    release() {
      if (blocked) {
        blocked = false;
        revision += 1;
      }
    },
  };
}

export const connectionWorkGate = createConnectionGraphReadGate();

export function createConnectionGraphOwner() {
  let owner: string | null = null;
  return {
    get current() { return owner; },
    bootstrap(active: string | null, session: string | null | undefined) {
      if (owner === null && active === null && session != null) owner = session;
    },
    transition(id: string | null, forceReset: boolean) {
      const reset = shouldResetConnectionGraph(owner, id, forceReset);
      if (id !== null || forceReset) owner = id;
      return reset;
    },
  };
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

export type DiscoveryPinEnvironment = {
  owner: Ref<DiscoveryPinOwner | null>;
  pending: Ref<Set<DiscoveryPinOwner>>;
  recovery: Ref<DiscoveryPinRecovery | null>;
  bootstrap: Ref<{ id: string; epoch: number } | null>;
  getSessionId: () => string | null | undefined;
  getSwitchTicket: () => number;
  getStatus: () => DiscoveryStatus;
  setActive: (id: string | null) => void;
  invalidate: () => void;
  update: (id: string) => Promise<void>;
};

export function classifyConnectionPin(
  currentId: string | null,
  sessionId: string | null | undefined,
  targetId: string,
): "already-pinned" | "same-session-bootstrap" | "changed" {
  if (currentId === targetId) return "already-pinned";
  if (currentId === null && sessionId === targetId) return "same-session-bootstrap";
  return "changed";
}

export function decideDiscoveryPin(input: {
  currentId: string | null;
  sessionId: string | null | undefined;
  targetId: string;
  epoch: number;
  switchTicket: number;
  owner: DiscoveryPinOwner | null;
}): { invalidate: boolean; bootstrap: "set" | "clear" | "preserve" } {
  const pin = classifyConnectionPin(input.currentId, input.sessionId, input.targetId);
  const bootstrap = pin === "same-session-bootstrap";
  const repeat = pin === "already-pinned"
    && input.owner?.id === input.targetId
    && input.owner.epoch === input.epoch
    && input.owner.switchTicket === input.switchTicket;
  if (repeat) return { invalidate: false, bootstrap: "preserve" };
  return { invalidate: !bootstrap, bootstrap: bootstrap ? "set" : "clear" };
}

export function releaseDiscoveryPinOwner(
  current: DiscoveryPinOwner | null,
  failed: DiscoveryPinOwner,
  active: { id: string | null; epoch: number; switchTicket: number },
): { owner: DiscoveryPinOwner | null; rollback: boolean } {
  if (current !== failed) return { owner: current, rollback: false };
  if (active.id !== failed.id || active.epoch !== failed.epoch || active.switchTicket !== failed.switchTicket) {
    return { owner: null, rollback: false };
  }
  return { owner: null, rollback: true };
}

export function canRestoreDiscoveryPin(
  recovery: DiscoveryPinRecovery,
  owner: DiscoveryPinOwner,
  active: DiscoveryPinState,
): boolean {
  return active.status !== "unauthenticated"
    && active.id === null
    && active.owner === null
    && active.epoch === recovery.epoch
    && active.switchTicket === recovery.failed.switchTicket
    && owner.id === recovery.failed.id
    && owner.lineage === recovery.failed.lineage
    && owner.switchTicket === recovery.failed.switchTicket
    && recovery.pending.includes(owner);
}

export function selectDiscoveryPinLineage(
  targetId: string,
  active: DiscoveryPinState,
  recovery: DiscoveryPinRecovery | null,
): symbol {
  const owner = active.owner;
  if (active.status !== "unauthenticated" && owner && active.id === targetId && owner.id === targetId
    && owner.epoch === active.epoch && owner.switchTicket === active.switchTicket) {
    return owner.lineage;
  }
  if (recovery && recovery.failed.id === targetId
    && recovery.pending.some(pending => canRestoreDiscoveryPin(recovery, pending, active))) {
    return recovery.failed.lineage;
  }
  return Symbol("discovery pin");
}

export function isCurrentDiscoveryCycle(start: number, current: number, status: DiscoveryStatus, ticket: number, currentTicket: number): boolean {
  return start === current && status !== "unauthenticated" && ticket === currentTicket;
}

export async function pinDiscoveryConnection(id: string, env: DiscoveryPinEnvironment): Promise<boolean> {
  const active = {
    id: getActiveConnectionIdGlobal(),
    epoch: getConnectionEpoch(),
    switchTicket: env.getSwitchTicket(),
    status: env.getStatus(),
    owner: env.owner.current,
  };
  const decision = decideDiscoveryPin({
    currentId: active.id,
    sessionId: env.getSessionId(),
    targetId: id,
    epoch: active.epoch,
    switchTicket: active.switchTicket,
    owner: active.owner,
  });
  const lineage = selectDiscoveryPinLineage(id, active, env.recovery.current);
  // null → a different connection does not advance the global epoch.
  if (decision.invalidate) env.invalidate();
  env.setActive(id);
  setActiveConnectionIdGlobal(id);
  const pinnedEpoch = getConnectionEpoch();
  const owner = { id, epoch: pinnedEpoch, switchTicket: env.getSwitchTicket(), lineage };
  env.owner.current = owner;
  env.recovery.current = null;
  env.pending.current.add(owner);
  if (decision.bootstrap !== "preserve") {
    env.bootstrap.current = decision.bootstrap === "set" ? { id, epoch: pinnedEpoch } : null;
  }
  let synchronized = false;
  try {
    await env.update(id);
    const recovery = env.recovery.current;
    if (recovery && canRestoreDiscoveryPin(recovery, owner, {
      id: getActiveConnectionIdGlobal(),
      epoch: getConnectionEpoch(),
      switchTicket: env.getSwitchTicket(),
      status: env.getStatus(),
      owner: env.owner.current,
    })) {
      env.recovery.current = null;
      env.invalidate();
      invalidateConnectionEpoch();
      env.setActive(id);
      setActiveConnectionIdGlobal(id);
      env.owner.current = { ...owner, epoch: getConnectionEpoch() };
      env.bootstrap.current = null;
      synchronized = true;
    } else {
      synchronized = env.getStatus() !== "unauthenticated"
        && env.owner.current === owner
        && getActiveConnectionIdGlobal() === id
        && getConnectionEpoch() === owner.epoch
        && env.getSwitchTicket() === owner.switchTicket;
    }
  } catch (error) {
    env.pending.current.delete(owner);
    const result = releaseDiscoveryPinOwner(env.owner.current, owner, {
      id: env.getStatus() === "unauthenticated" ? null : getActiveConnectionIdGlobal(),
      epoch: getConnectionEpoch(),
      switchTicket: env.getSwitchTicket(),
    });
    env.owner.current = result.owner;
    // A superseding switch owns its own reset and must not be unpinned here.
    if (result.rollback) {
      env.setActive(null);
      setActiveConnectionIdGlobal(null);
      const pending = [...env.pending.current].filter(candidate =>
        candidate.id === owner.id && candidate.lineage === owner.lineage && candidate.switchTicket === owner.switchTicket
      );
      const authoritativeRejection = error instanceof ConnectionSwitchRejectedError && error.authoritative;
      env.recovery.current = !authoritativeRejection && pending.length > 0
        ? { failed: owner, pending, epoch: getConnectionEpoch() }
        : null;
    }
    throw error;
  } finally {
    env.pending.current.delete(owner);
    const recovery = env.recovery.current;
    if (recovery && !recovery.pending.some(candidate => env.pending.current.has(candidate))) {
      env.recovery.current = null;
    }
  }
  return synchronized;
}

export function invalidateConnectionEpoch(): void {
  connectionEpoch += 1;
}

/** A connection pinned by discovery, and the epoch right after it was pinned. */
export type ConnectionPin = { id: string; epoch: number };

/**
 * Whether `pin` is still in force but React has not committed it: `committedId`
 * comes from an older render, whose effects must not write it back over the pin.
 */
export function isPinAwaitingCommit(pin: ConnectionPin | null, committedId: string | null): boolean {
  return pin !== null && committedId !== pin.id && pin.id === activeConnectionId && pin.epoch === connectionEpoch;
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
