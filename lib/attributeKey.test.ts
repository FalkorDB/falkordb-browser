import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { normalizeAttributeKey } from "./attributeKey.ts";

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
