/**
 * Keyboard model for PaginationList's search box. Focus stays in the search while the
 * highlight walks the rows, so Tab / Shift+Tab move one row at a time and only leave
 * the search (to the next or previous real control) past the last or first row.
 */

/** The new highlighted row for a key pressed in the search, or `undefined` when the key is not handled. */
export function getSearchKeyHoverIndex(key: string, shiftKey: boolean, hoverIndex: number, itemCount: number): number | undefined {
    // A highlight left past the end by a list that has since shrunk (e.g. the delayed
    // search filter) steps from the last row instead.
    const current = Math.min(hoverIndex, itemCount - 1);
    if (key === "ArrowUp") return current > 0 ? current - 1 : current;
    if (key === "ArrowDown") return current < itemCount - 1 ? current + 1 : current;
    if (key !== "Tab") return undefined;
    if (shiftKey) return current > 0 ? current - 1 : undefined;
    return current < itemCount - 1 ? current + 1 : undefined;
}

/** The row to highlight when the search gains focus: Shift+Tab back from a later control lands on the last row. */
export function getFocusHoverIndex(backward: boolean, itemCount: number): number {
    return backward ? Math.max(0, itemCount - 1) : 0;
}
