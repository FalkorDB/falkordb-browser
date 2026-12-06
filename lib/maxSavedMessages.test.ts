import { test } from "node:test";
import assert from "node:assert/strict";
import { isValidMaxSavedMessages } from "./maxSavedMessages.ts";

test("isValidMaxSavedMessages accepts whole numbers from 5 to 10", () => {
    for (const value of [5, 7, 10]) assert.equal(isValidMaxSavedMessages(value), true);
});

test("isValidMaxSavedMessages rejects values outside the range, fractions and NaN", () => {
    for (const value of [4, 11, 0, -5, 5.5, Number.NaN, Number.POSITIVE_INFINITY]) {
        assert.equal(isValidMaxSavedMessages(value), false, String(value));
    }
});
