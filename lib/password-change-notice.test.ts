import assert from "node:assert/strict";
import test from "node:test";
import {
    consumePasswordChangeLogoutTarget,
    consumePasswordChangeNotice,
    getPasswordChangeLogoutTarget,
    getPasswordChangePersistenceWarning,
    getPasswordChangeSignOutTarget,
    PASSWORD_CHANGE_NOTICE_KEY,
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
    const target = "/login?host=db.example.test&port=6380&username=alice&tls=true&signedOut=true";

    writePasswordChangeLogoutTarget(target);
    assert.equal(consumePasswordChangeLogoutTarget("https://browser.example.test"), target);
    assert.equal(consumePasswordChangeLogoutTarget("https://browser.example.test"), undefined);

    writePasswordChangeLogoutTarget("https://attacker.example.test/login?host=db.example.test");
    assert.equal(consumePasswordChangeLogoutTarget("https://browser.example.test"), undefined);
    writePasswordChangeLogoutTarget("/settings");
    assert.equal(consumePasswordChangeLogoutTarget("https://browser.example.test"), undefined);
    writePasswordChangeLogoutTarget("/login");
    assert.equal(consumePasswordChangeLogoutTarget("invalid origin"), undefined);
});

test("reads a valid manual logout target without consuming it", () => {
  const target = "/login?host=db.example.test&port=6380&username=alice&tls=true&signedOut=true";
  writePasswordChangeLogoutTarget(target);

  assert.equal(getPasswordChangeLogoutTarget("https://browser.example.test"), target);
  assert.equal(getPasswordChangeLogoutTarget("https://browser.example.test"), target);
  consumePasswordChangeLogoutTarget("https://browser.example.test");
});

test("does not put the pending reauthentication target in copyable session storage", () => {
    const storage = new MemoryStorage();
    const target = "/login?host=db.example.test&port=6380&username=alice&tls=true&signedOut=true";
    const originalWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
    Object.defineProperty(globalThis, "window", { configurable: true, value: { sessionStorage: storage } });
    try {
        writePasswordChangeLogoutTarget(target);
        assert.equal(storage.getItem("passwordChangeLogoutTarget"), null);
        assert.equal(getPasswordChangeLogoutTarget("https://browser.example.test"), target);
    } finally {
        consumePasswordChangeLogoutTarget("https://browser.example.test");
        if (originalWindow) Object.defineProperty(globalThis, "window", originalWindow);
        else Reflect.deleteProperty(globalThis, "window");
    }
});
