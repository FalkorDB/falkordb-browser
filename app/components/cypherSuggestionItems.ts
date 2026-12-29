import type * as monaco from "monaco-editor";
import type { UDFEntry } from "../../lib/utils.ts";
import { extractVariableCandidates } from "../../lib/cypherSuggestions.ts";

export type GraphInfoLike = {
    PropertyKeys?: string[];
    Labels: Map<string, unknown>;
    Relationships: Map<string, unknown>;
};

export type SuggestionItem = Omit<monaco.languages.CompletionItem, "range"> & {
    range?: monaco.languages.CompletionItem["range"];
};

type SuggestionResult = SuggestionItem[] | { suggestions: SuggestionItem[]; incomplete?: boolean };

/** What a history suggestion request depends on. No `query` means the draft, which belongs to the selected graph. */
export type HistorySuggestionScope = {
    query?: { timestamp: number; graphName: string };
    selectedGraph: string;
    connectionEpoch: number;
};

/** Whether the item comes from the selected graph's schema rather than the language or the server. */
export const isGraphMetadata = (item: SuggestionItem) =>
    ["(label)", "(relationship type)", "(property key)"].includes(item.detail ?? "");

/**
 * Suggestions for a history entry: without the selected graph's schema when the entry belongs to
 * another graph, and empty when the entry, graph or connection changed while they were loading.
 */
export async function getHistorySuggestions(
    suggest: () => Promise<SuggestionResult>,
    readScope: () => HistorySuggestionScope,
): Promise<SuggestionResult> {
    const { query, selectedGraph, connectionEpoch } = readScope();
    const result = await suggest();
    const now = readScope();
    const isCurrent = now.query?.timestamp === query?.timestamp
        && now.query?.graphName === query?.graphName
        && now.selectedGraph === selectedGraph
        && now.connectionEpoch === connectionEpoch;
    const items = Array.isArray(result) ? result : result.suggestions;
    const scoped = !query || query.graphName === selectedGraph ? items : items.filter(item => !isGraphMetadata(item));
    const suggestions = isCurrent ? scoped : [];
    return Array.isArray(result) ? suggestions : { ...result, suggestions };
}

// Monaco enum values are injected so this module never imports the editor runtime.
export type SuggestionKinds = {
    Function: monaco.languages.CompletionItemKind;
    Property: monaco.languages.CompletionItemKind;
    Variable: monaco.languages.CompletionItemKind;
    Class: monaco.languages.CompletionItemKind;
    Interface: monaco.languages.CompletionItemKind;
};

export type BuildItemsArgs = {
    kinds: SuggestionKinds;
    context?: Pick<monaco.languages.CompletionContext, "triggerCharacter">;
    graphInfo: GraphInfoLike;
    queryText: string;
    udfSuggestions: SuggestionItem[];
    staticSuggestions: SuggestionItem[];
    includeGraphMetadata: boolean;
};

export function buildUdfItems(
    udfList: UDFEntry[],
    kinds: SuggestionKinds,
    snippetRule: monaco.languages.CompletionItemInsertTextRule,
): SuggestionItem[] {
    return udfList.flatMap(([, libName, , functions]) =>
        functions.map((fn: string) => ({
            insertTextRules: snippetRule,
            insertText: `${libName}.${fn}(\${0})`,
            label: `${libName}.${fn}()`,
            kind: kinds.Function,
            detail: "(udf function)",
        }))
    );
}

export function buildCompletionItems({
    kinds,
    context,
    graphInfo,
    queryText,
    udfSuggestions,
    staticSuggestions,
    includeGraphMetadata,
}: BuildItemsArgs): SuggestionItem[] {
    if (context?.triggerCharacter === ".") {
        if (!includeGraphMetadata) return [];
        return (graphInfo.PropertyKeys ?? []).map((key) => ({
            insertText: key,
            label: key,
            kind: kinds.Property,
            detail: "(property key)",
        }));
    }

    // Strip the placeholder (1,1)-(1,1) range that STATIC_SUGGESTIONS carry so
    // EditorComponent applies its word-based cursor range instead of inserting
    // the completion at the start of the document. Mirrors CypherEditor's own
    // provider, which strips the same placeholder range.
    const items: SuggestionItem[] = [
        ...staticSuggestions.map(({ range: _range, ...rest }) => rest),
        ...udfSuggestions,
    ];

    extractVariableCandidates(queryText).forEach((v) => {
        items.push({
            insertText: v,
            label: v,
            kind: kinds.Variable,
            detail: "(variable)",
        });
    });

    if (includeGraphMetadata) {
        graphInfo.Labels.forEach((_, name) => {
            if (!name) return;
            items.push({
                insertText: name,
                label: name,
                kind: kinds.Class,
                detail: "(label)",
            });
        });

        graphInfo.Relationships.forEach((_, name) => {
            if (!name) return;
            items.push({
                insertText: name,
                label: name,
                kind: kinds.Interface,
                detail: "(relationship type)",
            });
        });

        (graphInfo.PropertyKeys ?? []).forEach((key) => {
            items.push({
                insertText: key,
                label: key,
                kind: kinds.Property,
                detail: "(property key)",
            });
        });
    }

    return items;
}
