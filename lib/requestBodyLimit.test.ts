import assert from "node:assert/strict";
import test from "node:test";
import {
    CHAT_HELPER_BODY_LIMIT, DEFAULT_BODY_LIMIT, QUERY_BODY_LIMIT, bodyTooLargeMessage, isBodyOverLimit, requestBodyLimit } from "./requestBodyLimit.ts";

test("queries may be larger than other requests, and uploads have their own limits", () => {
    for (const path of ["/api/graph/social", "/api/graph/a%2Fb", "/api/graph/social/", "/api/graph/social/profile"]) {
        assert.equal(requestBodyLimit("POST", path), QUERY_BODY_LIMIT, path);
    }
    for (const path of ["/api/chat", "/api/auth/tokens/credentials", "/api/graph/social/node", "/api/graph/config/TIMEOUT", "/api/csv-temp/direct", "/api/uploads"]) {
        assert.equal(requestBodyLimit("POST", path), DEFAULT_BODY_LIMIT, path);
    }
    for (const path of ["/api/upload", "/api/csv-temp", "/api/csv-temp/"]) {
        assert.equal(requestBodyLimit("POST", path), null, path);
    }
});

test("the server configuration is not a graph, although its path looks like one", () => {
    assert.equal(requestBodyLimit("POST", "/api/graph/config/profile"), DEFAULT_BODY_LIMIT);
    assert.equal(requestBodyLimit("POST", "/api/graph/config"), QUERY_BODY_LIMIT);
});

test("Fix with AI and Optimize name their own limit", () => {
    for (const path of ["/api/chat/fix", "/api/chat/optimize"]) {
        assert.equal(requestBodyLimit("POST", path), CHAT_HELPER_BODY_LIMIT);
    }
    assert.equal(bodyTooLargeMessage(CHAT_HELPER_BODY_LIMIT), "The request is too large. The limit is 64 KB.");
});

test("renaming a graph is not a query, although it has the same path", () => {
    assert.equal(requestBodyLimit("PATCH", "/api/graph/social"), DEFAULT_BODY_LIMIT);
});

test("Content-Length decides without reading the body", async () => {
    const withLength = (length: number) => ({
        headers: new Headers({ "content-length": String(length) }),
        get body(): never { throw new Error("the body was read"); },
    });
    assert.equal(await isBodyOverLimit(withLength(4), 4), false);
    assert.equal(await isBodyOverLimit(withLength(5), 4), true);
});

test("a chunked body is counted, and abandoned once it is over the limit", async () => {
    let cancelled = false;
    const chunked = (...sizes: number[]) => ({
        headers: new Headers(),
        body: new ReadableStream<Uint8Array<ArrayBuffer>>({
            pull(controller) {
                const size = sizes.shift();
                if (size === undefined) controller.close();
                else controller.enqueue(new Uint8Array(size));
            },
            cancel() { cancelled = true; },
        }, { highWaterMark: 0 }),
    });
    assert.equal(await isBodyOverLimit(chunked(2, 2), 4), false);
    assert.equal(cancelled, false);
    assert.equal(await isBodyOverLimit(chunked(2, 3, 100), 4), true);
    assert.equal(cancelled, true);
    assert.equal(await isBodyOverLimit({ headers: new Headers(), body: null }, 4), false);
});

test("the message names the limit", () => {
    assert.equal(bodyTooLargeMessage(QUERY_BODY_LIMIT), "The request is too large. The limit is 10 MB.");
});
