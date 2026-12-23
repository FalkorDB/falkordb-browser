import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { isRedirectResponse } from "./local-llm-utils.ts";

describe("isRedirectResponse", () => {
    it("is true for an opaque redirect (what redirect: manual yields for a 3xx)", () => {
        assert.equal(isRedirectResponse({ type: "opaqueredirect", status: 0 }), true);
    });

    it("is true for any 3xx status", () => {
        for (const status of [300, 301, 302, 307, 308, 399]) {
            assert.equal(isRedirectResponse({ status }), true, String(status));
        }
    });

    it("is false for a normal response", () => {
        for (const status of [200, 204, 400, 404, 500]) {
            assert.equal(isRedirectResponse({ type: "default", status }), false, String(status));
        }
    });
});
