import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
    clearPendingPasswordChange,
    getPendingPasswordChangeDelay,
    markPendingPasswordChange,
    PENDING_PASSWORD_CHANGE_KEY,
    PENDING_PASSWORD_CHANGE_TTL_MS,
} from "./pending-password-change.ts";

function memoryStorage(initial?: string): Pick<Storage, "length" | "key" | "getItem" | "setItem" | "removeItem"> {
    const values = new Map<string, string>();
    if (initial !== undefined) values.set(`${PENDING_PASSWORD_CHANGE_KEY}initial`, initial);
    return {
        get length() { return values.size; },
        key: (index: number) => [...values.keys()][index] ?? null,
        getItem: (key: string) => values.get(key) ?? null,
        setItem: (key: string, value: string) => { values.set(key, value); },
        removeItem: (key: string) => { values.delete(key); },
    };
}

describe("pending password change marker", () => {
    it("reports the time left on a pending change", () => {
        const storage = memoryStorage();
        markPendingPasswordChange(storage, "a", 1_000);
        assert.equal(getPendingPasswordChangeDelay(storage, 1_500), PENDING_PASSWORD_CHANGE_TTL_MS - 500);
    });

    it("keeps concurrent changes until each one clears", () => {
        const storage = memoryStorage();
        markPendingPasswordChange(storage, "a", 1_000);
        markPendingPasswordChange(storage, "b", 2_000);
        clearPendingPasswordChange(storage, "a");
        assert.equal(getPendingPasswordChangeDelay(storage, 2_000), PENDING_PASSWORD_CHANGE_TTL_MS);
        clearPendingPasswordChange(storage, "b");
        assert.equal(storage.length, 0);
        assert.equal(getPendingPasswordChangeDelay(storage, 2_000), 0);
    });

    it("does not erase a change started while another change clears", () => {
        const values = new Map<string, string>();
        let startOtherChange = false;
        const storage = {
            get length() { return values.size; },
            key: (index: number) => [...values.keys()][index] ?? null,
            getItem: (key: string) => values.get(key) ?? null,
            setItem: (key: string, value: string) => { values.set(key, value); },
            removeItem: (key: string) => {
                if (startOtherChange) {
                    startOtherChange = false;
                    markPendingPasswordChange(storage, "b", 2_000);
                }
                values.delete(key);
            },
        };
        markPendingPasswordChange(storage, "a", 1_000);
        startOtherChange = true;
        clearPendingPasswordChange(storage, "a");
        assert.equal(getPendingPasswordChangeDelay(storage, 2_000), PENDING_PASSWORD_CHANGE_TTL_MS);
    });

    it("drops expired changes so a closed tab cannot hold sign-out forever", () => {
        const storage = memoryStorage();
        markPendingPasswordChange(storage, "stale", 0);
        markPendingPasswordChange(storage, "live", PENDING_PASSWORD_CHANGE_TTL_MS);
        assert.equal(getPendingPasswordChangeDelay(storage, PENDING_PASSWORD_CHANGE_TTL_MS), PENDING_PASSWORD_CHANGE_TTL_MS);
        assert.equal(storage.length, 1);
        assert.equal(getPendingPasswordChangeDelay(storage, 2 * PENDING_PASSWORD_CHANGE_TTL_MS), 0);
    });

    it("treats missing or malformed markers as no pending change", () => {
        const cases: (string | undefined)[] = [undefined, "not a timestamp", "NaN", "Infinity"];
        for (const value of cases) {
            assert.equal(getPendingPasswordChangeDelay(memoryStorage(value), 0), 0, String(value));
        }
        assert.equal(getPendingPasswordChangeDelay(undefined, 0), 0);
    });

    it("ignores malformed and unrelated markers when a change starts", () => {
        const storage = memoryStorage("invalid");
        storage.setItem("unrelated", "12345");
        markPendingPasswordChange(storage, "a", 0);
        assert.equal(getPendingPasswordChangeDelay(storage, 0), PENDING_PASSWORD_CHANGE_TTL_MS);
        assert.equal(storage.getItem("unrelated"), "12345");
    });
});
