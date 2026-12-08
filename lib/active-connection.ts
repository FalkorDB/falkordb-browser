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

// Repeat pins join the owner they repeat, so a rollback waits for every pin in
// the group: any of them succeeding means the session adopted `id`.
export type DiscoveryPinOwner = {
  id: string;
  epoch: number;
  switchTicket: number;
  pending: number;
  adopted: boolean;
};

export function decideDiscoveryPin(input: {
  currentId: string | null;
  sessionId: string | null | undefined;
  targetId: string;
  epoch: number;
  switchTicket: number;
  owner: Pick<DiscoveryPinOwner, "id" | "epoch" | "switchTicket"> | null;
}): { invalidate: boolean; bootstrap: "set" | "clear" | "preserve" } {
  const bootstrap = input.currentId === null && input.sessionId === input.targetId;
  const repeat = input.currentId === input.targetId
    && input.owner?.id === input.targetId
    && input.owner.epoch === input.epoch
    && input.owner.switchTicket === input.switchTicket;
  if (repeat) return { invalidate: false, bootstrap: "preserve" };
  return { invalidate: !bootstrap, bootstrap: bootstrap ? "set" : "clear" };
}

/** A repeat pin joins `current`; any other pin starts a new owner group. */
export function claimDiscoveryPin(
  current: DiscoveryPinOwner | null,
  repeat: boolean,
  pin: Pick<DiscoveryPinOwner, "id" | "epoch" | "switchTicket">,
): DiscoveryPinOwner {
  if (repeat && current) {
    current.pending += 1;
    return current;
  }
  return { ...pin, pending: 1, adopted: false };
}

/**
 * Records that one pin of `pin`'s group settled. Rolls back only when the
 * group still owns the pin and its last pending pin failed without any pin of
 * the group having been adopted; the owner is then released so a retry
 * invalidates as a fresh pin.
 */
export function settleDiscoveryPin(
  current: DiscoveryPinOwner | null,
  pin: DiscoveryPinOwner,
  adopted: boolean,
): { owner: DiscoveryPinOwner | null; rollback: boolean } {
  pin.pending -= 1;
  if (adopted) pin.adopted = true;
  if (current !== pin || pin.adopted || pin.pending > 0) return { owner: current, rollback: false };
  return { owner: null, rollback: true };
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
