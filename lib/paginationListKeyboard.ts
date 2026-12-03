/**
 * Keyboard model for PaginationList's search box. Focus stays in the search while the
 * highlight walks the rows, so Tab / Shift+Tab move one row at a time and only leave
 * the search (to the next or previous real control) past the last or first row.
 */

/** The new highlighted row for a key pressed in the search, or `undefined` when the key is not handled. */
export function getSearchKeyHoverIndex(key: string, shiftKey: boolean, hoverIndex: number, itemCount: number): number | undefined {
    if (key === "ArrowUp") return hoverIndex > 0 ? hoverIndex - 1 : hoverIndex;
    if (key === "ArrowDown") return hoverIndex < itemCount - 1 ? hoverIndex + 1 : hoverIndex;
    if (key !== "Tab") return undefined;
    if (shiftKey) return hoverIndex > 0 ? hoverIndex - 1 : undefined;
    return hoverIndex < itemCount - 1 ? hoverIndex + 1 : undefined;
}

/** The row to highlight when the search gains focus: Shift+Tab back from a later control lands on the last row. */
export function getFocusHoverIndex(backward: boolean, itemCount: number): number {
    return backward ? Math.max(0, itemCount - 1) : 0;
}
