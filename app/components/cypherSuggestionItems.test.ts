import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
    buildCompletionItems,
    buildUdfItems,
    getHistorySuggestions,
    isGraphMetadata,
    type BuildItemsArgs,
    type HistorySuggestionScope,
    type SuggestionItem,
    type SuggestionKinds,
} from "./cypherSuggestionItems.ts";

const kinds = { Function: 1, Property: 2, Variable: 3, Class: 4, Interface: 5 } as unknown as SuggestionKinds;
const SNIPPET = 4 as never;

const base = (over: Partial<BuildItemsArgs> = {}): BuildItemsArgs => ({
    kinds,
    graphInfo: { Labels: new Map(), Relationships: new Map() },
    queryText: "",
    udfSuggestions: [],
    staticSuggestions: [],
    includeGraphMetadata: true,
    ...over,
});

describe("isGraphMetadata", () => {
    it("matches only the selected graph's schema items", () => {
        const details = ["(label)", "(relationship type)", "(property key)", "(function)", "(variable)", undefined];
        assert.deepEqual(
            details.map(detail => isGraphMetadata({ label: "x", insertText: "x", kind: kinds.Class, detail })),
            [true, true, true, false, false, false],
        );
    });
});

describe("getHistorySuggestions", () => {
    const items: SuggestionItem[] = [
        { label: "Person", insertText: "Person", kind: kinds.Class, detail: "(label)" },
        { label: "KNOWS", insertText: "KNOWS", kind: kinds.Interface, detail: "(relationship type)" },
        { label: "name", insertText: "name", kind: kinds.Property, detail: "(property key)" },
        { label: "Person", insertText: "Person()", kind: kinds.Function, detail: "(function)" },
        { label: "lib.name()", insertText: "lib.name()", kind: kinds.Function, detail: "(udf function)" },
        { label: "MATCH", insertText: "MATCH", kind: kinds.Variable, detail: "(keyword)" },
        { label: "n", insertText: "n", kind: kinds.Variable },
    ];

    const scope = (over: Partial<HistorySuggestionScope> = {}): HistorySuggestionScope => ({
        query: { timestamp: 1, graphName: "a" }, selectedGraph: "a", connectionEpoch: 1, ...over,
    });
    const otherGraph = scope({ selectedGraph: "b" });

    it("keeps all suggestions for an entry of the selected graph and for the draft", async () => {
        assert.deepEqual(await getHistorySuggestions(async () => items, () => scope()), items);
        assert.deepEqual(await getHistorySuggestions(async () => items, () => scope({ query: undefined })), items);
    });

    it("keeps the selected graph's schema suggestions for an entry saved on another graph", async () => {
        assert.deepEqual(await getHistorySuggestions(async () => items, () => otherGraph), items);
    });

    it("preserves incomplete lists for an entry saved on another graph", async () => {
        assert.deepEqual(
            await getHistorySuggestions(async () => ({ suggestions: items, incomplete: true }), () => otherGraph),
            { suggestions: items, incomplete: true },
        );
    });

    for (const [what, changed] of [
        ["entry", scope({ query: { timestamp: 2, graphName: "a" } })],
        ["entry's graph", scope({ query: { timestamp: 1, graphName: "b" } })],
        ["selection", scope({ query: undefined })],
        ["selected graph", scope({ selectedGraph: "b" })],
        ["connection", scope({ connectionEpoch: 2 })],
    ] as const) {
        it(`discards suggestions when the ${what} changes while they load`, async () => {
            let current = scope();
            const load = Promise.withResolvers<SuggestionItem[]>();
            const pending = getHistorySuggestions(() => load.promise, () => current);
            current = changed;
            load.resolve(items);
            assert.deepEqual(await pending, []);
        });
    }

    it("keeps the shape of a discarded incomplete list", async () => {
        const scopes = [scope(), otherGraph];
        assert.deepEqual(
            await getHistorySuggestions(async () => ({ suggestions: items, incomplete: false }), () => scopes.shift()!),
            { suggestions: [], incomplete: false },
        );
    });
});

describe("buildUdfItems", () => {
    it("flattens every function of every library into snippet items", () => {
        const items = buildUdfItems(
            [
                ["id1", "mylib", "", ["foo", "bar"]],
                ["id2", "other", "", ["baz"]],
                ["id3", "empty", "", []],
            ],
            kinds,
            SNIPPET,
        );
        assert.deepEqual(items, [
            { insertTextRules: SNIPPET, insertText: "mylib.foo(${0})", label: "mylib.foo()", kind: 1, detail: "(udf function)" },
            { insertTextRules: SNIPPET, insertText: "mylib.bar(${0})", label: "mylib.bar()", kind: 1, detail: "(udf function)" },
            { insertTextRules: SNIPPET, insertText: "other.baz(${0})", label: "other.baz()", kind: 1, detail: "(udf function)" },
        ]);
    });

    it("returns an empty list for no libraries", () => {
        assert.deepEqual(buildUdfItems([], kinds, SNIPPET), []);
    });
});

describe("buildCompletionItems", () => {
    const graphInfo = {
        PropertyKeys: ["name", "age"],
        Labels: new Map<string, unknown>([["Person", 1], ["", 2], ["City", 3]]),
        Relationships: new Map<string, unknown>([["KNOWS", 1], ["", 2]]),
    };

    it("after a dot returns only property keys", () => {
        const items = buildCompletionItems(base({
            context: { triggerCharacter: "." },
            graphInfo,
            queryText: "MATCH (n) RETURN n.",
            udfSuggestions: [{ label: "u" } as SuggestionItem],
            staticSuggestions: [{ label: "MATCH" } as SuggestionItem],
        }));
        assert.deepEqual(items, [
            { insertText: "name", label: "name", kind: 2, detail: "(property key)" },
            { insertText: "age", label: "age", kind: 2, detail: "(property key)" },
        ]);
    });

    it("after a dot returns nothing without graph metadata", () => {
        assert.deepEqual(
            buildCompletionItems(base({ context: { triggerCharacter: "." }, graphInfo, includeGraphMetadata: false })),
            [],
        );
    });

    it("after a dot tolerates missing PropertyKeys", () => {
        assert.deepEqual(buildCompletionItems(base({ context: { triggerCharacter: "." } })), []);
    });

    it("ignores other trigger characters", () => {
        const items = buildCompletionItems(base({
            context: { triggerCharacter: "(" },
            staticSuggestions: [{ label: "MATCH" } as SuggestionItem],
        }));
        assert.deepEqual(items, [{ label: "MATCH" }]);
    });

    it("lists static, udf, variable, label, relationship and property items in order", () => {
        const udf = { label: "mylib.foo()", insertText: "mylib.foo(${0})" } as SuggestionItem;
        const items = buildCompletionItems(base({
            graphInfo,
            queryText: "MATCH (alpha) RETURN alpha",
            udfSuggestions: [udf],
            staticSuggestions: [
                { label: "MATCH", insertText: "MATCH", range: { startLineNumber: 1, startColumn: 1, endLineNumber: 1, endColumn: 1 } } as SuggestionItem,
                { label: "WHERE", insertText: "WHERE" } as SuggestionItem,
            ],
        }));
        assert.deepEqual(items, [
            { label: "MATCH", insertText: "MATCH" },
            { label: "WHERE", insertText: "WHERE" },
            udf,
            { insertText: "alpha", label: "alpha", kind: 3, detail: "(variable)" },
            { insertText: "Person", label: "Person", kind: 4, detail: "(label)" },
            { insertText: "City", label: "City", kind: 4, detail: "(label)" },
            { insertText: "KNOWS", label: "KNOWS", kind: 5, detail: "(relationship type)" },
            { insertText: "name", label: "name", kind: 2, detail: "(property key)" },
            { insertText: "age", label: "age", kind: 2, detail: "(property key)" },
        ]);
        assert.ok(!("range" in items[0]));
    });

    it("omits graph metadata when not included but keeps variables", () => {
        const items = buildCompletionItems(base({
            graphInfo,
            queryText: "MATCH (alpha) RETURN alpha",
            includeGraphMetadata: false,
        }));
        assert.deepEqual(items, [
            { insertText: "alpha", label: "alpha", kind: 3, detail: "(variable)" },
        ]);
    });

    it("tolerates missing PropertyKeys when including graph metadata", () => {
        const items = buildCompletionItems(base({
            graphInfo: { Labels: new Map([["Person", 1]]), Relationships: new Map() },
        }));
        assert.deepEqual(items, [
            { insertText: "Person", label: "Person", kind: 4, detail: "(label)" },
        ]);
    });
});
