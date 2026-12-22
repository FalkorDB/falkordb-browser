import assert from "node:assert/strict";
import test from "node:test";
import {
    consumePasswordChangeLogoutTarget,
    consumePasswordChangeNotice,
    getPasswordChangeLogoutTarget,
    getPasswordChangePersistenceWarning,
    getPasswordChangeSignOutTarget,
    PASSWORD_CHANGE_LOGOUT_TARGET_KEY,
    PASSWORD_CHANGE_NOTICE_KEY,
    writePasswordChangeLogoutTarget,
    writePasswordChangeNotice,
} from "./password-change-notice.ts";
import type { AclSaveStatus } from "../app/api/user/model.ts";
import * as notice from "./password-change-notice.ts";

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

test("uses a one-time cookie notice when session storage is unavailable", () => {
    assert.equal(typeof notice.writePasswordChangeNoticeCookie, "function");
    assert.equal(typeof notice.consumePasswordChangeNoticeCookie, "function");
    const cookies = new Map<string, string>();
    const document = {
        get cookie() {
            return [...cookies].map(([key, value]) => `${key}=${value}`).join("; ");
        },
        set cookie(value: string) {
            const [pair, ...attributes] = value.split("; ");
            const [key, cookieValue] = pair.split("=");
            if (attributes.includes("Max-Age=0")) cookies.delete(key);
            else cookies.set(key, cookieValue);
        },
    };

    notice.writePasswordChangeNoticeCookie(document, "unknown");
    assert.equal(notice.consumePasswordChangeNoticeCookie(document), "unknown");
    assert.equal(notice.consumePasswordChangeNoticeCookie(document), undefined);
    notice.writePasswordChangeNoticeCookie(document, "password-unknown");
    assert.equal(notice.consumePasswordChangeNoticeCookie(document), "password-unknown");
    cookies.set("passwordChangeNotice", "invalid");
    assert.equal(notice.consumePasswordChangeNoticeCookie(document), undefined);
    assert.equal(cookies.size, 0);
});

test("reports when a browser refuses to retain the notice cookie", () => {
    const blockedDocument = {
        get cookie() { return ""; },
        set cookie(_value: string) {},
    };
    assert.throws(() => notice.writePasswordChangeNoticeCookie(blockedDocument, "failed"), /notice cookie/);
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

test("preserves an unknown password-change outcome independently of ACL save status", () => {
    const storage = new MemoryStorage();
    storage.setItem(PASSWORD_CHANGE_NOTICE_KEY, "password-unknown");
    assert.equal(consumePasswordChangeNotice(storage), "password-unknown");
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

test("distinguishes a failed ACL SAVE from an unconfirmed outcome", () => {
    const failed = getPasswordChangePersistenceWarning("failed");
    const unknown = getPasswordChangePersistenceWarning("unknown");
    assert.match(failed, /failed/i);
    assert.match(unknown, /could not confirm/i);
    assert.doesNotMatch(failed, /only in memory/i);
    assert.doesNotMatch(unknown, /only in memory/i);
    assert.equal(getPasswordChangePersistenceWarning("saved"), "");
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

test("does not put the pending reauthentication target in session storage", () => {
    const target = "/login?host=db.example.test&port=6380&username=alice&tls=true&signedOut=true";
    const storage = new MemoryStorage();
    storage.setItem(PASSWORD_CHANGE_LOGOUT_TARGET_KEY, "/login?host=stale.example.test");
    const originalWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
    Object.defineProperty(globalThis, "window", { configurable: true, value: { sessionStorage: storage } });
    try {
        writePasswordChangeLogoutTarget(target);
        assert.equal(storage.getItem(PASSWORD_CHANGE_LOGOUT_TARGET_KEY), null);
        assert.equal(getPasswordChangeLogoutTarget("https://browser.example.test"), target);
    } finally {
        consumePasswordChangeLogoutTarget("https://browser.example.test");
        if (originalWindow) Object.defineProperty(globalThis, "window", originalWindow);
        else Reflect.deleteProperty(globalThis, "window");
    }
});

test("reports blocked legacy target cleanup while retaining the in-memory target", (t) => {
    const target = "/login?host=db.example.test";
    const originalWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
    const error = new Error("storage blocked");
    const log = t.mock.method(console, "error", () => {});
    Object.defineProperty(globalThis, "window", {
        configurable: true,
        value: { get sessionStorage() { throw error; } },
    });
    try {
        writePasswordChangeLogoutTarget(target);
        assert.equal(getPasswordChangeLogoutTarget("https://browser.example.test"), target);
        assert.equal(log.mock.calls.length, 1);
        assert.equal(log.mock.calls[0].arguments[1], error);
    } finally {
        consumePasswordChangeLogoutTarget("https://browser.example.test");
        if (originalWindow) Object.defineProperty(globalThis, "window", originalWindow);
        else Reflect.deleteProperty(globalThis, "window");
    }
});
