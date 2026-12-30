import { getActiveConnectionIdGlobal, getConnectionEpoch } from "./active-connection.ts";

/**
 * Captures the active connection and returns a predicate that stays true only
 * while it is still the active one, so an async operation can re-check
 * ownership before acting on its result. A switch away and back (A→B→A) counts
 * as a change, like every other epoch check.
 */
export default function captureActiveConnection(): () => boolean {
  const id = getActiveConnectionIdGlobal();
  const epoch = getConnectionEpoch();
  return () => getActiveConnectionIdGlobal() === id && getConnectionEpoch() === epoch;
}

export function captureClearedConnection(): () => boolean {
  const id = getActiveConnectionIdGlobal();
  const epoch = getConnectionEpoch();
  return () => id !== null && getActiveConnectionIdGlobal() === null && getConnectionEpoch() === epoch + 1;
}
