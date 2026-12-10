// Each operation has its own key so concurrent tabs cannot overwrite one another.
export const PENDING_PASSWORD_CHANGE_KEY = "pendingPasswordChange:";
export const PENDING_PASSWORD_CHANGE_TTL_MS = 120_000;

type PendingStorage = Pick<Storage, "length" | "key" | "getItem" | "removeItem">;

export function markPendingPasswordChange(
    storage: Pick<Storage, "setItem">,
    id: string,
    now: number,
): void {
    storage.setItem(`${PENDING_PASSWORD_CHANGE_KEY}${id}`, String(now + PENDING_PASSWORD_CHANGE_TTL_MS));
}

export function clearPendingPasswordChange(
    storage: Pick<Storage, "removeItem">,
    id: string,
): void {
    storage.removeItem(`${PENDING_PASSWORD_CHANGE_KEY}${id}`);
}

/** Milliseconds until every pending password change has finished or expired; 0 when none is pending. */
export function getPendingPasswordChangeDelay(storage: PendingStorage | undefined, now: number): number {
    if (!storage) return 0;
    let latest = now;
    for (let i = storage.length - 1; i >= 0; i -= 1) {
        const key = storage.key(i);
        if (!key?.startsWith(PENDING_PASSWORD_CHANGE_KEY)) continue;
        const expiry = Number(storage.getItem(key));
        if (!Number.isFinite(expiry) || expiry <= now) storage.removeItem(key);
        else latest = Math.max(latest, expiry);
    }
    return latest - now;
}
