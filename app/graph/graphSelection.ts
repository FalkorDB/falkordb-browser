export type SelectableGraph = { name: string; checked?: boolean };

/**
 * The names in a new graph list that stay selected: those already selected that are still listed.
 * Otherwise a refresh would take the target from an open dialog. A connection switch empties the
 * list first, so no selection reaches another server.
 */
export default function keepSelectedGraphs(rows: SelectableGraph[], names: string[]): Set<string> {
    const selected = new Set(rows.filter(row => row.checked).map(row => row.name));

    return new Set(names.filter(name => selected.has(name)));
}
