import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { getActiveConnectionIdGlobal, setActiveConnectionIdGlobal } from "./active-connection.ts";
import {
    clearLegacyEncryptionKey,
    isLegacyEncrypted,
    legacyDecrypt,
    looksServerEncrypted,
    ServerDecryptError,
    serverDecrypt,
    serverEncrypt,
} from "./server-encryption.ts";

// A 12-byte IV and a 16-byte GCM tag, as the server has always emitted them.
const IV = "0123456789abcdef01234567";
const TAG = "0123456789abcdef0123456789abcdef";
const SERVER_CIPHERTEXT = `v2:${IV}:${TAG}:deadbeef`;

afterEach(() => {
    setActiveConnectionIdGlobal(null);
});

function replaceGlobal(name: string, value: unknown): () => void {
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });

    return () => {
        if (descriptor) Object.defineProperty(globalThis, name, descriptor);
        else Reflect.deleteProperty(globalThis, name);
    };
}

test("looksServerEncrypted recognises an owner-bound v2 blob", () => {
    assert.equal(looksServerEncrypted(`v2:${IV}:${TAG}:deadbeef`), true);
});

test("looksServerEncrypted still recognises a pre-binding 3-part blob", () => {
    // Values written before owner binding must still be classified as
    // ciphertext so the app asks the server about them instead of treating
    // them as plaintext.
    assert.equal(looksServerEncrypted(`${IV}:${TAG}:deadbeef`), true);
});

test("looksServerEncrypted rejects plaintext and malformed shapes", () => {
    assert.equal(looksServerEncrypted("sk-a-plain-api-key"), false);
    assert.equal(looksServerEncrypted("enc:legacy-base64=="), false);
    assert.equal(looksServerEncrypted(`v2:${IV}:deadbeef`), false);
    assert.equal(looksServerEncrypted(`v2:${IV}::deadbeef`), false);
    assert.equal(looksServerEncrypted(`v2:zzzz:${TAG}:deadbeef`), false);
    assert.equal(looksServerEncrypted(""), false);
});

test("looksServerEncrypted does not claim hex-looking plaintext", () => {
    // Three hex runs of the wrong length are a credential the user typed, not
    // a GCM blob. Claiming them posts them to the decrypt API, which refuses
    // them as legacy ciphertext — and the caller then clears them.
    assert.equal(looksServerEncrypted("dead:beef:cafe"), false);
    assert.equal(looksServerEncrypted(`${IV}0:${TAG}:deadbeef`), false);
    assert.equal(looksServerEncrypted(`${IV}:${TAG}0:deadbeef`), false);
});

test("ServerDecryptError carries the status that tells the two refusals apart", () => {
    const predatesBinding = new ServerDecryptError(400);
    const notOurs = new ServerDecryptError(403);

    assert.equal(predatesBinding.status, 400);
    assert.equal(notOurs.status, 403);
    assert.equal(notOurs.name, "ServerDecryptError");
    assert.ok(notOurs instanceof Error);
});

test("serverEncrypt posts the value with its active connection and returns the ciphertext", async (t) => {
    setActiveConnectionIdGlobal("connection-7");
    let request: { url: string; method?: string; headers: Headers; body: unknown } | undefined;
    t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
        request = {
            url: String(input),
            method: init?.method,
            headers: new Headers(init?.headers),
            body: JSON.parse(String(init?.body)),
        };
        return Response.json({ value: SERVER_CIPHERTEXT });
    });

    assert.equal(await serverEncrypt("api-key"), SERVER_CIPHERTEXT);
    assert.ok(request);
    assert.equal(request.url, "/api/encrypt");
    assert.equal(request.method, "POST");
    assert.equal(request.headers.get("Content-Type"), "application/json");
    assert.equal(request.headers.get("X-Connection-Id"), "connection-7");
    assert.deepEqual(request.body, { value: "api-key", action: "encrypt" });
});

test("serverEncrypt skips empty values and reports server refusal", async (t) => {
    let calls = 0;
    t.mock.method(globalThis, "fetch", async () => {
        calls += 1;
        return new Response(null, { status: 503 });
    });

    assert.equal(await serverEncrypt(""), "");
    assert.equal(calls, 0);
    await assert.rejects(serverEncrypt("secret"), /Encryption failed: 503/);
    assert.equal(calls, 1);
});

test("serverDecrypt skips empty values, rejects plaintext, and returns decrypted data", async (t) => {
    const requests: { headers: Headers; body: unknown }[] = [];
    setActiveConnectionIdGlobal("connection-9");
    t.mock.method(globalThis, "fetch", async (_input: RequestInfo | URL, init?: RequestInit) => {
        requests.push({
            headers: new Headers(init?.headers),
            body: JSON.parse(String(init?.body)),
        });
        return Response.json({ value: "api-key" });
    });

    assert.equal(await serverDecrypt(""), "");
    await assert.rejects(serverDecrypt("plaintext"), /Value is not in server-encrypted format/);
    assert.equal(requests.length, 0);
    assert.equal(await serverDecrypt(SERVER_CIPHERTEXT), "api-key");
    assert.equal(requests.length, 1);
    const [request] = requests;
    assert.ok(request);
    assert.equal(request.headers.get("Content-Type"), "application/json");
    assert.equal(request.headers.get("X-Connection-Id"), "connection-9");
    assert.deepEqual(request.body, { value: SERVER_CIPHERTEXT, action: "decrypt" });
});

test("serverDecrypt exposes owner-binding refusal statuses", async (t) => {
    let status = 400;
    t.mock.method(globalThis, "fetch", async () => new Response(null, { status }));

    for (const expectedStatus of [400, 403]) {
        status = expectedStatus;
        await assert.rejects(
            serverDecrypt(SERVER_CIPHERTEXT),
            (error) => error instanceof ServerDecryptError && error.status === expectedStatus,
        );
    }
});

test("legacy encrypted classification recognizes only the migration prefix", () => {
    assert.equal(isLegacyEncrypted("enc:payload"), true);
    assert.equal(isLegacyEncrypted("payload"), false);
    assert.equal(isLegacyEncrypted(""), false);
});

test("legacyDecrypt prefers the local key and decrypts the IV-prefixed payload", async () => {
    const combined = Uint8Array.from([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 90, 91]);
    const accesses: string[] = [];
    const imports: number[][] = [];
    const decryptions: { iv: number[]; ciphertext: number[] }[] = [];
    const localKey = Buffer.from([1, 2, 3]).toString("base64");
    const sessionKey = Buffer.from([4, 5, 6]).toString("base64");
    const restoreLocal = replaceGlobal("localStorage", {
        getItem: (name: string) => {
            accesses.push(`local:${name}`);
            return localKey;
        },
        removeItem: () => {},
    });
    const restoreSession = replaceGlobal("sessionStorage", {
        getItem: (name: string) => {
            accesses.push(`session:${name}`);
            return sessionKey;
        },
        removeItem: () => {},
    });
    const restoreWindow = replaceGlobal("window", {
        crypto: {
            subtle: {
                importKey: async (_format: string, keyData: ArrayBuffer) => {
                    imports.push(Array.from(new Uint8Array(keyData)));
                    return { id: "legacy-key" };
                },
                decrypt: async (algorithm: { name: string; iv: Uint8Array }, key: unknown, ciphertext: Uint8Array) => {
                    assert.equal(algorithm.name, "AES-GCM");
                    assert.deepEqual(algorithm.iv, combined.slice(0, 12));
                    assert.deepEqual(ciphertext, combined.slice(12));
                    assert.deepEqual(key, { id: "legacy-key" });
                    decryptions.push({ iv: Array.from(algorithm.iv), ciphertext: Array.from(ciphertext) });
                    return new TextEncoder().encode("decrypted legacy value").buffer;
                },
            },
        },
    });

    try {
        const payload = Buffer.from(combined).toString("base64");
        assert.equal(await legacyDecrypt(`enc:${payload}`), "decrypted legacy value");
        assert.deepEqual(accesses, ["local:falkordb-key"]);
        assert.deepEqual(imports, [[1, 2, 3]]);
        assert.deepEqual(decryptions, [{
            iv: Array.from(combined.slice(0, 12)),
            ciphertext: Array.from(combined.slice(12)),
        }]);
    } finally {
        restoreWindow();
        restoreSession();
        restoreLocal();
    }
});

test("legacyDecrypt falls back to the session key and returns empty for missing or bad data", async () => {
    const accesses: string[] = [];
    let sessionKey: string | null = Buffer.from([7, 8, 9]).toString("base64");
    const restoreLocal = replaceGlobal("localStorage", {
        getItem: (name: string) => {
            accesses.push(`local:${name}`);
            return null;
        },
        removeItem: () => {},
    });
    const restoreSession = replaceGlobal("sessionStorage", {
        getItem: (name: string) => {
            accesses.push(`session:${name}`);
            return sessionKey;
        },
        removeItem: () => {},
    });
    const restoreWindow = replaceGlobal("window", {
        crypto: {
            subtle: {
                importKey: async () => ({ id: "session-key" }),
                decrypt: async () => new TextEncoder().encode("session value").buffer,
            },
        },
    });

    try {
        assert.equal(await legacyDecrypt("enc:AAECAwQFBgcICQoLDA=="), "session value");
        assert.deepEqual(accesses, ["local:falkordb-key", "session:falkordb-key"]);
        assert.equal(await legacyDecrypt(""), "");
        assert.equal(await legacyDecrypt("not-encrypted"), "");
        assert.equal(await legacyDecrypt("enc:%%%"), "");
        sessionKey = null;
        assert.equal(await legacyDecrypt("enc:AAECAwQFBgcICQoLDA=="), "");
        assert.deepEqual(accesses, [
            "local:falkordb-key",
            "session:falkordb-key",
            "local:falkordb-key",
            "session:falkordb-key",
            "local:falkordb-key",
            "session:falkordb-key",
        ]);
    } finally {
        restoreWindow();
        restoreSession();
        restoreLocal();
    }
});

test("clearLegacyEncryptionKey removes the key from both browser stores", () => {
    const removed: string[] = [];
    const restoreLocal = replaceGlobal("localStorage", {
        removeItem: (name: string) => removed.push(`local:${name}`),
    });
    const restoreSession = replaceGlobal("sessionStorage", {
        removeItem: (name: string) => removed.push(`session:${name}`),
    });

    try {
        clearLegacyEncryptionKey();
        assert.deepEqual(removed, ["local:falkordb-key", "session:falkordb-key"]);
    } finally {
        restoreSession();
        restoreLocal();
    }
});
