import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { hasAttributeKey, normalizeAttributeKey } from "./attributeKey.ts";

describe("normalizeAttributeKey", () => {
    const cases = [
        { input: "name", expected: "name" },
        { input: " name ", expected: "name" },
        { input: "display name", expected: "display name" },
        { input: "   ", expected: "" },
        { input: "", expected: "" },
    ];

    for (const { input, expected } of cases) {
        it(`normalizes ${JSON.stringify(input)}`, () => {
            assert.equal(normalizeAttributeKey(input), expected);
        });
    }
});

describe("hasAttributeKey", () => {
    it("returns false when no existing key matches", () => {
        assert.equal(hasAttributeKey(["name", "display name"], "age"), false);
    });

    it("matches an existing key after trimming the submitted key", () => {
        assert.equal(hasAttributeKey(["name"], " name "), true);
    });

    it("blocks an unpadded key when a padded legacy key exists", () => {
        assert.equal(hasAttributeKey([" name "], "name"), true);
    });
});
