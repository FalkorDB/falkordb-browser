import assert from "node:assert/strict";
import test from "node:test";
import {
    clearSettledAutoConnectAttempt,
    consumePasswordChangeLogoutTarget,
    consumePasswordChangeNotice,
    consumePasswordChangeRecovery,
    getPasswordChangeLogoutTarget,
    getPasswordChangePersistenceWarning,
    getPasswordChangeSignOutTarget,
    PASSWORD_CHANGE_LOGOUT_TARGET_KEY,
    PASSWORD_CHANGE_NOTICE_KEY,
    queuePasswordChangeRecovery,
    shouldApplyPasswordChangeRecovery,
    writePasswordChangeLogoutTarget,
    writePasswordChangeNotice,
} from "./password-change-notice.ts";
import type { AclSaveStatus } from "../app/api/user/model.ts";

class MemoryStorage {
    #values = new Map<string, string>();

    getItem(key: string): string | null {
        return this.#values.get(key) ?? null;
    }

    setItem(key: string, value: string): void {
        this.#values.set(key, value);
    }

    removeItem(key: string): void {
        this.#values.delete(key);
    }
}

const recovery = {
    connection: { host: "db.example.test", port: 6380, username: "alice", tls: true },
    aclSaveStatus: "failed" as const,
};

test("delivers a confirmed password-change recovery once while its connection is still cleared", () => {
    queuePasswordChangeRecovery(recovery, "session-a", () => true);
    assert.deepEqual(consumePasswordChangeRecovery("unauthenticated", undefined), recovery);
    assert.equal(consumePasswordChangeRecovery("unauthenticated", undefined), undefined);
    queuePasswordChangeRecovery(recovery, "session-a", () => false);
    assert.equal(consumePasswordChangeRecovery("unauthenticated", undefined), undefined);
});

test("keeps the recovery while the client still reports the ending session", () => {
    queuePasswordChangeRecovery(recovery, "session-a", () => true);
    assert.equal(consumePasswordChangeRecovery("loading", undefined), undefined);
    assert.equal(consumePasswordChangeRecovery("authenticated", "session-a"), undefined);
    assert.deepEqual(consumePasswordChangeRecovery("unauthenticated", undefined), recovery);
});

test("discards the recovery once a different session is signed in", () => {
    queuePasswordChangeRecovery(recovery, "session-a", () => true);
    assert.equal(consumePasswordChangeRecovery("authenticated", "session-b"), undefined);
    assert.equal(consumePasswordChangeRecovery("unauthenticated", undefined), undefined);
});

test("does not apply a recovery over a login attempt, explicit target, or edited form", () => {
    const eligible = { explicitTarget: false, interacted: false, signingIn: false };
    assert.equal(shouldApplyPasswordChangeRecovery(eligible), true);
    for (const change of [{ explicitTarget: true }, { interacted: true }, { signingIn: true }]) {
        assert.equal(shouldApplyPasswordChangeRecovery({ ...eligible, ...change }), false);
    }
});

test("clears only the matching settled automatic sign-in attempt", () => {
    const firstAttempt = Promise.resolve({ ok: true });
    const secondAttempt = Promise.resolve({ ok: true });
    const ref: { current: Promise<{ ok: boolean }> | null } = { current: firstAttempt };

    clearSettledAutoConnectAttempt(ref, firstAttempt);
    assert.equal(ref.current, null);

    ref.current = secondAttempt;
    clearSettledAutoConnectAttempt(ref, firstAttempt);
    assert.equal(ref.current, secondAttempt);
});

test("writes each supported ACL save status to the one-time notice key", () => {
    const storage = new MemoryStorage();

    for (const status of ["saved", "failed", "unknown"] satisfies AclSaveStatus[]) {
        writePasswordChangeNotice(storage, status);
        assert.equal(storage.getItem(PASSWORD_CHANGE_NOTICE_KEY), status);
    }
});

test("consumes a supported notice once and removes it from storage", () => {
    const storage = new MemoryStorage();
    storage.setItem(PASSWORD_CHANGE_NOTICE_KEY, "saved");

    assert.equal(consumePasswordChangeNotice(storage), "saved");
    assert.equal(storage.getItem(PASSWORD_CHANGE_NOTICE_KEY), null);
    assert.equal(consumePasswordChangeNotice(storage), undefined);
});

test("returns undefined for a missing notice", () => {
    assert.equal(consumePasswordChangeNotice(new MemoryStorage()), undefined);
});

test("removes and rejects an unsupported notice", () => {
    const storage = new MemoryStorage();
    storage.setItem(PASSWORD_CHANGE_NOTICE_KEY, "invalid");

    assert.equal(consumePasswordChangeNotice(storage), undefined);
    assert.equal(storage.getItem(PASSWORD_CHANGE_NOTICE_KEY), null);
});

test("accepts a sign-out callback on the configured auth origin and uses the local target", () => {
    const target = "/login?host=db.example.test&port=6380&username=alice&tls=true&signedOut=true";

    assert.equal(
        getPasswordChangeSignOutTarget(`http://localhost:3000${target}`, target, "http://127.0.0.1:3000"),
        target
    );
    assert.equal(getPasswordChangeSignOutTarget("/api/auth/error", target, "http://127.0.0.1:3000"), undefined);
    assert.equal(getPasswordChangeSignOutTarget(undefined, target, "http://127.0.0.1:3000"), undefined);
});

test("rejects an external callback target even when the response has the same path and query", () => {
    const target = "https://attacker.example.test/login?host=db.example.test&port=6380&username=alice";

    assert.equal(getPasswordChangeSignOutTarget(target, target, "https://browser.example.test"), undefined);
});

test("distinguishes a rejected ACL save from an unknown outcome", () => {
    const failed = getPasswordChangePersistenceWarning("failed");
    const unknown = getPasswordChangePersistenceWarning("unknown");
    assert.match(failed, /ACL SAVE failed/);
    assert.doesNotMatch(failed, /only in memory/);
    assert.match(unknown, /could not confirm/);
    assert.doesNotMatch(unknown, /only in memory/);
    assert.equal(getPasswordChangePersistenceWarning("saved"), "");
});

test("warns and preserves an unknown notice for malformed API statuses", (t) => {
    const errors = t.mock.method(console, "error", () => {});
    for (const json of ["{}", '{"aclSaveStatus":"future-status"}']) {
        const response: { aclSaveStatus: AclSaveStatus } = JSON.parse(json);
        const storage = new MemoryStorage();
        assert.match(getPasswordChangePersistenceWarning(response.aclSaveStatus), /could not confirm/);
        writePasswordChangeNotice(storage, response.aclSaveStatus);
        assert.equal(consumePasswordChangeNotice(storage), "unknown");
    }
    assert.equal(errors.mock.callCount(), 2);
});

test("keeps the password reauthentication target for manual logout without allowing external redirects", () => {
    const storage = new MemoryStorage();
    const target = "/login?host=db.example.test&port=6380&username=alice&tls=true&signedOut=true";

    writePasswordChangeLogoutTarget(storage, target);
    assert.equal(storage.getItem(PASSWORD_CHANGE_LOGOUT_TARGET_KEY), target);
    assert.equal(consumePasswordChangeLogoutTarget(storage, "https://browser.example.test"), target);
    assert.equal(consumePasswordChangeLogoutTarget(storage, "https://browser.example.test"), undefined);

    writePasswordChangeLogoutTarget(storage, "https://attacker.example.test/login?host=db.example.test");
    assert.equal(consumePasswordChangeLogoutTarget(storage, "https://browser.example.test"), undefined);
    writePasswordChangeLogoutTarget(storage, "/settings");
    assert.equal(consumePasswordChangeLogoutTarget(storage, "https://browser.example.test"), undefined);
    writePasswordChangeLogoutTarget(storage, "/login");
    assert.equal(consumePasswordChangeLogoutTarget(storage, "invalid origin"), undefined);
});

test("reads a valid manual logout target without consuming it", () => {
  const storage = new MemoryStorage();
  const target = "/login?host=db.example.test&port=6380&username=alice&tls=true&signedOut=true";
  writePasswordChangeLogoutTarget(storage, target);

  assert.equal(getPasswordChangeLogoutTarget(storage, "https://browser.example.test"), target);
  assert.equal(storage.getItem(PASSWORD_CHANGE_LOGOUT_TARGET_KEY), target);
  consumePasswordChangeLogoutTarget(storage, "https://browser.example.test");
});

test("retains a failed storage write in memory until the target is consumed", () => {
    const target = "/login?host=db.example.test&port=6380&username=alice&tls=true&signedOut=true";
    const blockedStorage = {
        setItem() { throw new Error("storage blocked"); },
    };
    const emptyStorage = new MemoryStorage();

    assert.throws(() => writePasswordChangeLogoutTarget(blockedStorage, target), /storage blocked/);
    assert.equal(getPasswordChangeLogoutTarget(emptyStorage, "https://browser.example.test"), target);
    assert.equal(consumePasswordChangeLogoutTarget(emptyStorage, "https://browser.example.test"), target);
    assert.equal(getPasswordChangeLogoutTarget(emptyStorage, "https://browser.example.test"), undefined);
});
