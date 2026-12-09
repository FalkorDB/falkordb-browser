import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { getFocusHoverIndex, getSearchKeyHoverIndex } from "./paginationListKeyboard.ts";

describe("getSearchKeyHoverIndex", () => {
    const cases: [string, string, boolean, number, number, number | undefined][] = [
        ["Tab moves to the next row", "Tab", false, 0, 3, 1],
        ["Tab leaves the list from the last row", "Tab", false, 2, 3, undefined],
        ["Tab leaves an empty list", "Tab", false, 0, 0, undefined],
        ["Shift+Tab moves to the previous row", "Tab", true, 2, 3, 1],
        ["Shift+Tab leaves the list from the first row", "Tab", true, 0, 3, undefined],
        ["ArrowDown moves to the next row", "ArrowDown", false, 1, 3, 2],
        ["ArrowDown stays on the last row", "ArrowDown", false, 2, 3, 2],
        ["ArrowUp moves to the previous row", "ArrowUp", false, 1, 3, 0],
        ["ArrowUp stays on the first row", "ArrowUp", false, 0, 3, 0],
        ["ArrowUp keeps no highlight", "ArrowUp", false, -1, 3, -1],
        ["other keys are not handled", "Enter", false, 1, 3, undefined],
        ["ArrowUp steps back from the last row when the list shrank under the highlight", "ArrowUp", false, 5, 2, 0],
        ["ArrowDown settles on the last row when the list shrank under the highlight", "ArrowDown", false, 5, 2, 1],
        ["Tab leaves a list that shrank under the highlight", "Tab", false, 5, 2, undefined],
        ["Shift+Tab steps back from the last row when the list shrank under the highlight", "Tab", true, 5, 2, 0],
        ["ArrowDown keeps no highlight in an empty list", "ArrowDown", false, 0, 0, -1],
    ];

    for (const [name, key, shiftKey, hoverIndex, itemCount, expected] of cases) {
        it(name, () => {
            assert.equal(getSearchKeyHoverIndex(key, shiftKey, hoverIndex, itemCount), expected);
        });
    }
});

describe("getFocusHoverIndex", () => {
    it("highlights the first row when focus arrives going forward", () => {
        assert.equal(getFocusHoverIndex(false, 3), 0);
    });

    it("highlights the last row when Shift+Tab returns from a later control", () => {
        assert.equal(getFocusHoverIndex(true, 3), 2);
    });

    it("highlights the first slot of an empty list going backward", () => {
        assert.equal(getFocusHoverIndex(true, 0), 0);
    });
});
