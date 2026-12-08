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

export function classifyConnectionPin(
  currentId: string | null,
  sessionId: string | null | undefined,
  targetId: string,
): "already-pinned" | "same-session-bootstrap" | "changed" {
  if (currentId === targetId) return "already-pinned";
  if (currentId === null && sessionId === targetId) return "same-session-bootstrap";
  return "changed";
}

export type DiscoveryPin = { id: string; epoch: number; switchTicket: number };

// Discovery pins in flight together. Every settled update can move the JWT, so
// the active ID is reconciled only once none is pending, and then to the
// connection the last update to report a session named: not to whichever pin
// happened to succeed or fail last.
export type DiscoveryPins = {
  // The latest pin (or reconciled id): what a repeat pin must match.
  owner: DiscoveryPin | null;
  pending: number;
  // Last session connection an update reported; null when none did.
  session: string | null;
};

export function decideDiscoveryPin(input: {
  currentId: string | null;
  sessionId: string | null | undefined;
  targetId: string;
  epoch: number;
  switchTicket: number;
  owner: DiscoveryPin | null;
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

export function startDiscoveryPin(pins: DiscoveryPins, pin: DiscoveryPin): void {
  if (pins.pending === 0) pins.session = null;
  pins.pending += 1;
  pins.owner = pin;
}

/**
 * Records that one of `pins` settled, `reported` being the session connection
 * its update returned (the target on success, the unchanged connection when
 * the server declined, null when no session came back). Returns the id to pin
 * once no update is pending, or undefined to leave the id alone: while another
 * update may still move the JWT, after a reset replaced `pins`, after any
 * other switch moved the id, or when the id already matches the session.
 * With no reported session it returns null: unpin and let the JWT answer.
 */
export function settleDiscoveryPin(
  current: DiscoveryPins,
  pins: DiscoveryPins,
  reported: string | null,
  now: { id: string | null; epoch: number; switchTicket: number },
): string | null | undefined {
  if (current !== pins) return undefined;
  pins.pending -= 1;
  if (reported !== null) pins.session = reported;
  // Set by this pin's start; it is cleared only when nothing is pending.
  const owner = pins.owner!;
  if (pins.pending > 0 || owner.epoch !== now.epoch || owner.switchTicket !== now.switchTicket
    || pins.session === now.id) return undefined;
  const target = pins.session;
  // The epoch still matches the latest pin, so the id is that pin's: moving it
  // to the target is a switch, which bumps the epoch once.
  pins.owner = target === null ? null : { id: target, epoch: now.epoch + 1, switchTicket: now.switchTicket };
  return target;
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
