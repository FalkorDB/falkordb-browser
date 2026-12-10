import { getActiveConnectionIdGlobal, getConnectionEpoch } from "./active-connection.ts";

/**
 * Captures the active connection and returns a predicate that stays true only
 * while it is still the active one, so an async operation can re-check
 * ownership before acting on its result. A switch away and back (A→B→A) counts
 * as a change, like every other epoch check.
 *
 * Until discovery establishes the active connection, the session's connection
 * is the one requests run on; pass it so establishing that same connection is
 * not mistaken for a switch.
 */
export default function captureActiveConnection(sessionConnectionId?: string | null): () => boolean {
  const id = getActiveConnectionIdGlobal() ?? sessionConnectionId ?? null;
  const epoch = getConnectionEpoch();
  // Clearing an established connection bumps the epoch, so an unchanged epoch
  // with no active id means it is still being established.
  return () => {
    const current = getActiveConnectionIdGlobal();
    return getConnectionEpoch() === epoch && (current === id || current === null);
  };
}
