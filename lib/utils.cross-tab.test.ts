import { afterEach, describe, it } from "node:test";
import type { TestContext } from "node:test";
import assert from "node:assert/strict";
import {
  clearPendingPasswordChange,
  markPendingPasswordChange,
  PENDING_PASSWORD_CHANGE_KEY,
  PENDING_PASSWORD_CHANGE_TTL_MS,
} from "./pending-password-change.ts";
import { deferSessionInvalidationSignOut, securedFetch, setActiveConnectionIdGlobal, signOutInvalidSession, supersedeUnpinnedSessionInvalidations } from "./utils.ts";

// Its own file so its own process starts with this module's sign-out state
// clean; lib/utils.test.ts ends with a navigating sign-out that stays in flight.
const noopToast = () => {};
const noopIndicator = () => {};
const originalFetch = globalThis.fetch;
const originalWindow = Object.getOwnPropertyDescriptor(globalThis, "window");

afterEach(() => {
  globalThis.fetch = originalFetch;
  if (originalWindow) Object.defineProperty(globalThis, "window", originalWindow);
  else Reflect.deleteProperty(globalThis, "window");
});

describe("session invalidation sign-out across tabs", () => {
  const origin = "http://localhost";

  function controlClockAndMarkerIds(t: TestContext) {
    t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000 });
    let nextId = 0;
    t.mock.method(Math, "random", () => ++nextId / 1_000);
  }

  function installCrossTabWindow(storage?: Map<string, string>) {
    const listeners = new Set<(event: { key: string | null }) => void>();
    const localStorage = storage && {
      get length() { return storage.size; },
      key: (index: number) => [...storage.keys()][index] ?? null,
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => { storage.set(key, value); },
      removeItem: (key: string) => { storage.delete(key); },
    };
    Object.defineProperty(globalThis, "window", {
      configurable: true,
      value: {
        location: { origin, href: `${origin}/graph` },
        sessionStorage: { getItem: () => null },
        localStorage,
        addEventListener: (type: string, listener: (event: { key: string | null }) => void) => {
          if (type === "storage") listeners.add(listener);
        },
        removeEventListener: (type: string, listener: (event: { key: string | null }) => void) => {
          if (type === "storage") listeners.delete(listener);
        },
      },
    });
    return {
      listenerCount: () => listeners.size,
      dispatchStorage: (key: string | null) => [...listeners].forEach(listener => listener({ key })),
    };
  }

  function installInvalidSessionFetch() {
    const counter = { signOutAttempts: 0 };
    globalThis.fetch = async (input) => {
      const url = String(input);
      if (url.endsWith("/api/status")) {
        return new Response('{"message":"Expired","code":"SESSION_INVALID"}', {
          status: 401,
          headers: { "X-Session-Invalid": "1" },
        });
      }
      if (url.endsWith("/csrf")) return Response.json({ csrfToken: "csrf" });
      counter.signOutAttempts += 1;
      throw new Error("sign-out unavailable");
    };
    return counter;
  }

  async function settle(condition: () => boolean = () => false) {
    for (let i = 0; i < 100 && !condition(); i += 1) {
      await new Promise(resolve => setImmediate(resolve));
    }
  }

  it("holds sign-out while another tab changes the password and resumes when its marker clears", async (t) => {
    controlClockAndMarkerIds(t);
    t.mock.method(console, "error", () => {});
    const storage = new Map<string, string>();
    const tab = installCrossTabWindow(storage);
    const counter = installInvalidSessionFetch();
    markPendingPasswordChange(window.localStorage, "other-tab", Date.now());

    await securedFetch("/api/status", { method: "GET" }, noopToast, noopIndicator);
    await settle();
    assert.equal(counter.signOutAttempts, 0);
    assert.equal(tab.listenerCount(), 1);

    await securedFetch("/api/status", { method: "GET" }, noopToast, noopIndicator);
    tab.dispatchStorage("unrelated");
    await settle();
    assert.equal(counter.signOutAttempts, 0);
    assert.equal(tab.listenerCount(), 1);

    clearPendingPasswordChange(window.localStorage, "other-tab");
    tab.dispatchStorage(`${PENDING_PASSWORD_CHANGE_KEY}other-tab`);
    await settle(() => counter.signOutAttempts > 0);
    assert.equal(counter.signOutAttempts, 1);
    assert.equal(tab.listenerCount(), 0);
  });

  it("holds explicit automatic invalidation while another tab changes its password", async (t) => {
    controlClockAndMarkerIds(t);
    t.mock.method(console, "error", () => {});
    const storage = new Map<string, string>();
    const tab = installCrossTabWindow(storage);
    const counter = installInvalidSessionFetch();
    markPendingPasswordChange(window.localStorage, "other-tab", Date.now());
    signOutInvalidSession();
    await settle();
    assert.equal(counter.signOutAttempts, 0);
    clearPendingPasswordChange(window.localStorage, "other-tab");
    tab.dispatchStorage(`${PENDING_PASSWORD_CHANGE_KEY}other-tab`);
    await settle(() => counter.signOutAttempts > 0);
    assert.equal(counter.signOutAttempts, 1);
  });

  it("waits for every other tab's pending password change before signing out", async (t) => {
    controlClockAndMarkerIds(t);
    t.mock.method(console, "error", () => {});
    const storage = new Map<string, string>();
    const tab = installCrossTabWindow(storage);
    const counter = installInvalidSessionFetch();
    markPendingPasswordChange(window.localStorage, "first", Date.now());
    markPendingPasswordChange(window.localStorage, "second", Date.now());

    await securedFetch("/api/status", { method: "GET" }, noopToast, noopIndicator);
    clearPendingPasswordChange(window.localStorage, "first");
    tab.dispatchStorage(`${PENDING_PASSWORD_CHANGE_KEY}first`);
    await settle();
    assert.equal(counter.signOutAttempts, 0);
    assert.equal(tab.listenerCount(), 1);

    clearPendingPasswordChange(window.localStorage, "second");
    tab.dispatchStorage(`${PENDING_PASSWORD_CHANGE_KEY}second`);
    await settle(() => counter.signOutAttempts > 0);
    assert.equal(counter.signOutAttempts, 1);
    assert.equal(tab.listenerCount(), 0);
  });

  it("resumes sign-out when another tab's marker expires", async (t) => {
    controlClockAndMarkerIds(t);
    t.mock.method(console, "error", () => {});
    const storage = new Map<string, string>();
    const tab = installCrossTabWindow(storage);
    const counter = installInvalidSessionFetch();
    markPendingPasswordChange(window.localStorage, "crashed-tab", Date.now());

    await securedFetch("/api/status", { method: "GET" }, noopToast, noopIndicator);
    await settle();
    assert.equal(counter.signOutAttempts, 0);

    t.mock.timers.tick(PENDING_PASSWORD_CHANGE_TTL_MS);
    await settle(() => counter.signOutAttempts > 0);
    assert.equal(counter.signOutAttempts, 1);
    assert.equal(tab.listenerCount(), 0);
  });

  it("lets a local discard cancel sign-out queued behind another tab's change", async (t) => {
    controlClockAndMarkerIds(t);
    t.mock.method(console, "error", () => {});
    const storage = new Map<string, string>();
    const tab = installCrossTabWindow(storage);
    const counter = installInvalidSessionFetch();
    markPendingPasswordChange(window.localStorage, "other-tab", Date.now());

    await securedFetch("/api/status", { method: "GET" }, noopToast, noopIndicator);
    deferSessionInvalidationSignOut()(true);
    clearPendingPasswordChange(window.localStorage, "other-tab");
    tab.dispatchStorage(null);
    await settle();
    assert.equal(counter.signOutAttempts, 0);
    assert.equal(tab.listenerCount(), 0);
  });

  it("leaves sign-out to this tab's own pending change when another tab's change finishes first", async (t) => {
    controlClockAndMarkerIds(t);
    t.mock.method(console, "error", () => {});
    const storage = new Map<string, string>();
    const tab = installCrossTabWindow(storage);
    const counter = installInvalidSessionFetch();
    markPendingPasswordChange(window.localStorage, "other-tab", Date.now());

    await securedFetch("/api/status", { method: "GET" }, noopToast, noopIndicator);
    const release = deferSessionInvalidationSignOut();
    clearPendingPasswordChange(window.localStorage, "other-tab");
    tab.dispatchStorage(`${PENDING_PASSWORD_CHANGE_KEY}other-tab`);
    await settle();
    assert.equal(counter.signOutAttempts, 0);
    assert.equal(tab.listenerCount(), 0);

    release();
    await settle(() => counter.signOutAttempts > 0);
    assert.equal(counter.signOutAttempts, 1);
  });

  it("preserves the new connection's invalidation when an older password change discards its own", async (t) => {
    controlClockAndMarkerIds(t);
    t.mock.method(console, "error", () => {});
    installCrossTabWindow(new Map<string, string>());
    const counter = installInvalidSessionFetch();
    setActiveConnectionIdGlobal("connection-a");
    const releaseA = deferSessionInvalidationSignOut();
    setActiveConnectionIdGlobal("connection-b");
    const releaseB = deferSessionInvalidationSignOut();
    try {
      await securedFetch("/api/status", { method: "GET" }, noopToast, noopIndicator);
      releaseA(true);
      releaseB();
      await settle(() => counter.signOutAttempts > 0);
      assert.equal(counter.signOutAttempts, 1);
    } finally {
      releaseA(true);
      releaseB(true);
      setActiveConnectionIdGlobal(null);
    }
  });

  it("does not sign out a new connection when an old request fails after a switch", async (t) => {
    controlClockAndMarkerIds(t);
    t.mock.method(console, "error", () => {});
    installCrossTabWindow(new Map<string, string>());
    const counter = installInvalidSessionFetch();
    const fetchForSignOut = globalThis.fetch;
    let finishRequest!: (response: Response) => void;
    const response = new Promise<Response>(resolve => { finishRequest = resolve; });
    globalThis.fetch = (input, init) => String(input).endsWith("/api/status")
      ? response
      : fetchForSignOut(input, init);
    setActiveConnectionIdGlobal("connection-a");
    try {
      const request = securedFetch("/api/status", { method: "GET" }, noopToast, noopIndicator);
      setActiveConnectionIdGlobal("connection-b");
      finishRequest(new Response("", { status: 401, headers: { "X-Session-Invalid": "1" } }));
      assert.equal((await request).status, 401);
      await settle();
      assert.equal(counter.signOutAttempts, 0);
    } finally {
      setActiveConnectionIdGlobal(null);
    }
  });

  it("does not sign out for an unpinned request superseded during discovery", async (t) => {
    controlClockAndMarkerIds(t);
    t.mock.method(console, "error", () => {});
    installCrossTabWindow(new Map<string, string>());
    const counter = installInvalidSessionFetch();
    const fetchForSignOut = globalThis.fetch;
    let finishRequest!: (response: Response) => void;
    const response = new Promise<Response>(resolve => { finishRequest = resolve; });
    globalThis.fetch = (input, init) => String(input).endsWith("/api/status")
      ? response
      : fetchForSignOut(input, init);
    setActiveConnectionIdGlobal(null);
    const indicators: string[] = [];
    try {
      const request = securedFetch("/api/status", { method: "GET" }, noopToast, indicator => indicators.push(indicator));
      supersedeUnpinnedSessionInvalidations();
      setActiveConnectionIdGlobal("replacement-connection");
      finishRequest(new Response("", { status: 401, headers: { "X-Session-Invalid": "1" } }));
      assert.equal((await request).status, 401);
      await settle();
      assert.equal(counter.signOutAttempts, 0);
      assert.deepEqual(indicators, []);
    } finally {
      setActiveConnectionIdGlobal(null);
    }
  });

  it("does not discard a newer unpinned invalidation when an older deferral releases", async (t) => {
    controlClockAndMarkerIds(t);
    t.mock.method(console, "error", () => {});
    installCrossTabWindow(new Map<string, string>());
    const counter = installInvalidSessionFetch();
    setActiveConnectionIdGlobal(null);
    const releaseOld = deferSessionInvalidationSignOut();
    supersedeUnpinnedSessionInvalidations();
    const releaseNew = deferSessionInvalidationSignOut();
    try {
      await securedFetch("/api/status", { method: "GET" }, noopToast, noopIndicator);
      releaseOld(true);
      releaseNew();
      await settle(() => counter.signOutAttempts > 0);
      assert.equal(counter.signOutAttempts, 1);
    } finally {
      releaseOld(true);
      releaseNew(true);
    }
  });

  it("marks this tab's password change for other tabs until it is released", (t) => {
    controlClockAndMarkerIds(t);
    const storage = new Map<string, string>();
    installCrossTabWindow(storage);

    const first = deferSessionInvalidationSignOut();
    const second = deferSessionInvalidationSignOut();
    assert.equal(storage.size, 2);
    first(true);
    assert.equal(storage.size, 1);
    second(true);
    assert.equal(storage.size, 0);
  });

  it("signs out immediately when local storage is unavailable or blocked", async (t) => {
    controlClockAndMarkerIds(t);
    const errors = t.mock.method(console, "error", () => {});
    installCrossTabWindow();
    const counter = installInvalidSessionFetch();
    deferSessionInvalidationSignOut()(true);
    await securedFetch("/api/status", { method: "GET" }, noopToast, noopIndicator);
    await settle(() => counter.signOutAttempts > 0);
    assert.equal(counter.signOutAttempts, 1);

    Object.defineProperty(globalThis, "window", {
      configurable: true,
      value: {
        location: { origin, href: `${origin}/graph` },
        sessionStorage: { getItem: () => null },
        get localStorage() {
          throw new DOMException("Storage access is blocked", "SecurityError");
        },
      },
    });
    const release = deferSessionInvalidationSignOut();
    release(true);
    await securedFetch("/api/status", { method: "GET" }, noopToast, noopIndicator);
    await settle(() => counter.signOutAttempts > 1);
    assert.equal(counter.signOutAttempts, 2);
    assert.ok(errors.mock.calls.some(call => String(call.arguments[0]).includes("pending password change")));
  });
});
