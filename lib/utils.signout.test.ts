import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";

type SignOutOptions = { callbackUrl?: string };
type SignOutAttempt = {
  options: SignOutOptions | undefined;
  completion: Promise<void>;
  reject: (error: Error) => void;
};

declare global {
  var __utilsSignOutTest: ((options?: SignOutOptions) => Promise<void>) | undefined;
}

const utilsUrl = new URL("./utils.ts", import.meta.url).href;
const realSignOutUrl = import.meta.resolve("next-auth/react");
const testSignOutModule = `data:text/javascript,${encodeURIComponent(
  `import { signOut as realSignOut } from ${JSON.stringify(realSignOutUrl)};
export function signOut(options) { return (globalThis.__utilsSignOutTest ?? realSignOut)(options); }`,
)}`;

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === utilsUrl && specifier === "next-auth/react") {
      return { url: testSignOutModule, shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
});

const { getSSEGraphResult, resetSessionInvalidationAfterLogout, securedFetch, setActiveConnectionIdGlobal } = await import("./utils.ts");

function installDeferredSignOut() {
  const original = globalThis.__utilsSignOutTest;
  let attempt: SignOutAttempt | undefined;
  let attempts = 0;
  globalThis.__utilsSignOutTest = options => {
    attempts += 1;
    let reject!: (error: Error) => void;
    const completion = new Promise<void>((_resolve, rejectPromise) => { reject = rejectPromise; });
    attempt = { options, completion, reject };
    return completion;
  };
  return {
    get attempt() { return attempt; },
    get attempts() { return attempts; },
    restore() { globalThis.__utilsSignOutTest = original; },
  };
}

describe("session invalidation sign-out", () => {
  it("does not let an old sign-out release a later session's in-flight sign-out", async t => {
    const originalFetch = globalThis.fetch;
    const originalWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
    const signOut = installDeferredSignOut();
    t.mock.method(console, "error", () => {});
    Object.defineProperty(globalThis, "window", {
      configurable: true, value: { location: { href: "http://localhost/graph" } },
    });
    globalThis.fetch = async () => new Response('{"message":"Expired"}', {
      status: 401, headers: { "X-Session-Invalid": "1" },
    });
    const invalidate = () => securedFetch("/api/graph/demo", {}, () => {}, () => {});
    try {
      await invalidate();
      const oldAttempt = signOut.attempt;
      assert.ok(oldAttempt);
      resetSessionInvalidationAfterLogout();
      await invalidate();
      const newAttempt = signOut.attempt;
      assert.ok(newAttempt);
      assert.equal(signOut.attempts, 2);
      oldAttempt.reject(new Error("old sign-out failed"));
      await assert.rejects(oldAttempt.completion, /old sign-out failed/);
      await invalidate();
      assert.equal(signOut.attempts, 2);
      newAttempt.reject(new Error("new sign-out failed"));
      await assert.rejects(newAttempt.completion, /new sign-out failed/);
    } finally {
      if (signOut.attempt) {
        signOut.attempt.reject(new Error("test cleanup"));
        await signOut.attempt.completion.catch(() => {});
      }
      resetSessionInvalidationAfterLogout();
      signOut.restore();
      globalThis.fetch = originalFetch;
      if (originalWindow) Object.defineProperty(globalThis, "window", originalWindow);
      else Reflect.deleteProperty(globalThis, "window");
    }
  });

  for (const [method, connectionId] of [
    ["GET", "connection-a"],
    ["POST", "connection-a"],
    ["GET", null],
    ["POST", null],
  ] as const) {
    it(`does not sign out the current connection for a ${method} stream pinned to ${connectionId ?? "no connection"}`, async t => {
      const originalSource = globalThis.EventSource;
      const originalFetch = globalThis.fetch;
      const originalWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
      const signOut = installDeferredSignOut();
      const listeners = new Map<string, EventListener>();
      const indicators: string[] = [];
      t.mock.method(console, "error", () => {});
      class MockEventSource {
        addEventListener(type: string, listener: EventListener) { listeners.set(type, listener); }
        close() {}
      }
      Object.defineProperty(globalThis, "EventSource", { configurable: true, writable: true, value: MockEventSource });
      Object.defineProperty(globalThis, "window", {
        configurable: true, value: { location: { href: "http://localhost/graph" } },
      });
      globalThis.fetch = async () => new Response('event: error\ndata: {"message":"Expired","status":401,"code":"SESSION_INVALID"}\n\n');
      setActiveConnectionIdGlobal("connection-b");
      try {
        const result = getSSEGraphResult("/api/graph/g?query=RETURN%201", () => {},
          indicator => { indicators.push(indicator); },
          { connectionId, ...(method === "POST" ? { method: "POST" } : {}) });
        if (method === "GET") {
          const listener = listeners.get("error");
          assert.ok(listener);
          listener(new MessageEvent("error", {
            data: JSON.stringify({ message: "Expired", status: 401, code: "SESSION_INVALID" }),
          }));
        }
        await assert.rejects(result, /Expired/);
        assert.equal(signOut.attempts, 0);
        assert.deepEqual(indicators, []);
      } finally {
        if (signOut.attempt) {
          signOut.attempt.reject(new Error("test cleanup"));
          await signOut.attempt.completion.catch(() => {});
        }
        setActiveConnectionIdGlobal(null);
        signOut.restore();
        globalThis.fetch = originalFetch;
        if (originalWindow) Object.defineProperty(globalThis, "window", originalWindow);
        else Reflect.deleteProperty(globalThis, "window");
        if (originalSource === undefined) Reflect.deleteProperty(globalThis, "EventSource");
        else globalThis.EventSource = originalSource;
      }
    });
  }

  it("starts one sign-out while it is in flight and retries after it fails", async t => {
    const originalFetch = globalThis.fetch;
    const originalWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
    const signOut = installDeferredSignOut();
    t.mock.method(console, "error", () => {});
    const toasts: string[] = [];
    const indicators: string[] = [];
    Object.defineProperty(globalThis, "window", {
      configurable: true,
      value: { location: { href: "http://localhost/graph" } },
    });
    globalThis.fetch = async input => {
      assert.equal(String(input), "/api/graph/demo");
      return new Response('{"message":"Expired"}', {
        status: 401,
        headers: { "X-Session-Invalid": "1" },
      });
    };
    const fetchInvalidSession = () => securedFetch(
      "/api/graph/demo", {}, toast => { toasts.push(toast.title); },
      state => { indicators.push(state); },
    );
    try {
      assert.equal((await fetchInvalidSession()).status, 401);
      assert.deepEqual(toasts, []);
      assert.deepEqual(indicators, ["offline"]);
      assert.equal(signOut.attempts, 1);
      const attempt = signOut.attempt;
      assert.ok(attempt);
      assert.deepEqual(attempt.options, { callbackUrl: "/login" });
      await fetchInvalidSession();
      assert.equal(signOut.attempts, 1);
      attempt.reject(new Error("sign-out unavailable"));
      await assert.rejects(attempt.completion, /sign-out unavailable/);
      await fetchInvalidSession();
      assert.equal(signOut.attempts, 2);
      assert.deepEqual(toasts, []);
      assert.deepEqual(indicators, ["offline", "offline", "offline"]);
    } finally {
      if (signOut.attempt) {
        signOut.attempt.reject(new Error("test cleanup"));
        await signOut.attempt.completion.catch(() => {});
      }
      signOut.restore();
      globalThis.fetch = originalFetch;
      if (originalWindow) Object.defineProperty(globalThis, "window", originalWindow);
      else Reflect.deleteProperty(globalThis, "window");
    }
  });

  it("does not sign out for an ordinary unauthorized response", async () => {
    const originalFetch = globalThis.fetch;
    const originalWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
    const signOut = installDeferredSignOut();
    const toasts: string[] = [];
    const indicators: string[] = [];
    Object.defineProperty(globalThis, "window", {
      configurable: true,
      value: { location: { href: "http://localhost/graph" } },
    });
    globalThis.fetch = async () => new Response('{"message":"Unauthorized"}', { status: 401 });
    try {
      const response = await securedFetch(
        "/api/graph/demo", {}, toast => { toasts.push(toast.title); },
        state => { indicators.push(state); },
      );
      assert.equal(response.status, 401);
      assert.equal(signOut.attempts, 0);
      assert.equal(toasts.length, 1);
      assert.deepEqual(indicators, ["offline"]);
    } finally {
      globalThis.fetch = originalFetch;
      if (originalWindow) Object.defineProperty(globalThis, "window", originalWindow);
      else Reflect.deleteProperty(globalThis, "window");
      signOut.restore();
    }
  });

  it("starts sign-out when an EventSource reports an invalid session", async t => {
    const originalEventSource = globalThis.EventSource;
    const originalWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
    const signOut = installDeferredSignOut();
    t.mock.method(console, "error", () => {});
    const listeners = new Map<string, EventListener>();
    class MockEventSource {
      addEventListener(type: string, listener: EventListener) { listeners.set(type, listener); }
      close() {}
    }
    Object.defineProperty(globalThis, "EventSource", { configurable: true, writable: true, value: MockEventSource });
    Object.defineProperty(globalThis, "window", {
      configurable: true,
      value: { location: { href: "http://localhost/graph" } },
    });
    const toasts: string[] = [];
    const indicators: string[] = [];
    try {
      const promise = getSSEGraphResult(
        "api/graph/demo?query=RETURN 1",
        toast => { toasts.push(toast.title); },
        indicator => { indicators.push(indicator); },
      );
      const errorListener = listeners.get("error");
      assert.ok(errorListener);
      errorListener(new MessageEvent("error", {
        data: JSON.stringify({ message: "Expired", status: 401, code: "SESSION_INVALID" }),
      }));
      await assert.rejects(promise, /Expired/);
      assert.deepEqual(toasts, []);
      assert.deepEqual(indicators, ["offline"]);
      assert.equal(signOut.attempts, 1);
      const attempt = signOut.attempt;
      assert.ok(attempt);
      assert.deepEqual(attempt.options, { callbackUrl: "/login" });
      attempt.reject(new Error("sign-out unavailable"));
      await assert.rejects(attempt.completion, /sign-out unavailable/);
    } finally {
      if (signOut.attempt) {
        signOut.attempt.reject(new Error("test cleanup"));
        await signOut.attempt.completion.catch(() => {});
      }
      signOut.restore();
      if (originalWindow) Object.defineProperty(globalThis, "window", originalWindow);
      else Reflect.deleteProperty(globalThis, "window");
      if (originalEventSource === undefined) Reflect.deleteProperty(globalThis, "EventSource");
      else globalThis.EventSource = originalEventSource;
    }
  });
});
