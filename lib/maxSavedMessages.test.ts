import { test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_MAX_SAVED_MESSAGES, isValidMaxSavedMessages, parseMaxSavedMessages } from "./maxSavedMessages.ts";

test("isValidMaxSavedMessages accepts whole numbers from 5 to 10", () => {
    for (const value of [5, 7, 10]) assert.equal(isValidMaxSavedMessages(value), true);
});

test("isValidMaxSavedMessages rejects values outside the range, fractions and NaN", () => {
    for (const value of [4, 11, 0, -5, 5.5, Number.NaN, Number.POSITIVE_INFINITY]) {
        assert.equal(isValidMaxSavedMessages(value), false, String(value));
    }
});

test("parseMaxSavedMessages keeps a valid stored value", () => {
    for (const [stored, expected] of [["5", 5], ["8", 8], ["10", 10]] as const) {
        assert.equal(parseMaxSavedMessages(stored), expected);
    }
});

test("parseMaxSavedMessages falls back to the default for a missing or invalid value", () => {
    for (const stored of [null, "", "3", "11", "7.5", "abc", "7abc"]) {
        assert.equal(parseMaxSavedMessages(stored), DEFAULT_MAX_SAVED_MESSAGES, String(stored));
    }
});
