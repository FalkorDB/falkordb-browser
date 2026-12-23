import type { createConnectionDispatchGate } from "./active-connection.ts";

/**
 * Switching the active connection is a two-sided move: the client pins the new
 * id, and the JWT callback swaps the host/port/username that id resolves to.
 * The server refuses to move the id when it cannot resolve the record, so a
 * resolved update without an explicit confirmation is a *rejected* switch,
 * not a completed one. Publishing it anyway would leave the pinned id and the
 * storage prefix (built from host/port/username) describing different
 * connections, which is exactly the state every "prefix and id agree" check
 * downstream assumes cannot happen.
 *
 * A rejection does not establish which connection the server currently owns.
 */

export type SessionUpdater = (data: {
  activeConnectionId?: string | null;
}) => Promise<unknown>;

export function createConnectionSwitchGate(dispatch: ReturnType<typeof createConnectionDispatchGate>) {
  let ticket = 0;
  const pending = new Set<number>();
  let dispatchOwner: symbol | null = null;
  let confirmed: number | null = null;
  return {
    get pending() { return pending.size; },
    begin() {
      if (confirmed !== null) pending.delete(confirmed);
      ticket += 1;
      pending.add(ticket);
      confirmed = null;
      if (dispatchOwner === null) dispatchOwner = dispatch.holdIndependent();
      return ticket;
    },
    finish(owner: number) {
      pending.delete(owner);
    },
    isLatest(owner: number) {
      return owner === ticket;
    },
    confirm(owner: number) {
      if (owner !== ticket || !pending.has(owner) || pending.size !== 1) return false;
      confirmed = owner;
      return true;
    },
    reset(owner: number) {
      if (confirmed !== owner || ticket !== owner) return;
      pending.clear();
      if (dispatchOwner !== null) {
        dispatch.release(dispatchOwner);
        dispatchOwner = null;
      }
      confirmed = null;
    },
    invalidate() {
      ticket += 1;
      pending.clear();
      confirmed = null;
      if (dispatchOwner !== null) dispatch.release(dispatchOwner);
      dispatchOwner = null;
    },
  };
}

export class ConnectionSwitchRejectedError extends Error {
  constructor(requested: string, adopted: string | null) {
    super(
      adopted === requested
        ? `Session did not confirm connection ${requested}`
        : `Session did not adopt connection ${requested}` +
          (adopted ? ` (still on ${adopted})` : " (no active connection)")
    );
    this.name = "ConnectionSwitchRejectedError";
  }
}

/**
 * Asks the session to adopt `connId` and verifies that it did.
 *
 * @throws ConnectionSwitchRejectedError when the response does not explicitly
 * confirm the requested connection.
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
    throw new ConnectionSwitchRejectedError(connId, adopted);
  }
}
