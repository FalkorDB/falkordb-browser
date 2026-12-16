import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { Monaco } from "@monaco-editor/react";
import type * as monaco from "monaco-editor";
import type { FalkorCypherEngine } from "./engine.ts";
import type { FalkorCandidate } from "./falkordbSpec.ts";
import {
  attachRealtimeLinting,
  FALKOR_MARKER_OWNER,
  makeGetSuggestions,
  toCompletionItems,
} from "./monacoGlue.ts";

const kinds = {
  Keyword: 1,
  Function: 2,
  Class: 3,
  Interface: 4,
  Property: 5,
  Variable: 6,
  TypeParameter: 7,
  Module: 8,
};
const completionMonaco = {
  languages: {
    CompletionItemKind: kinds,
    CompletionItemInsertTextRule: { InsertAsSnippet: 4 },
  },
} as Monaco;

describe("Monaco completion glue", () => {
  it("maps each candidate kind and preserves text, detail, and snippet behavior", () => {
    const cases: [FalkorCandidate["kind"], number][] = [
      ["keyword", kinds.Keyword],
      ["function", kinds.Function],
      ["procedure", kinds.Function],
      ["algorithm", kinds.Function],
      ["label", kinds.Class],
      ["relationshipType", kinds.Interface],
      ["propertyKey", kinds.Property],
      ["variable", kinds.Variable],
      ["parameter", kinds.TypeParameter],
      ["namespace", kinds.Module],
    ];
    const candidates: FalkorCandidate[] = cases.map(([kind], index) => ({
      kind,
      label: `label-${index}`,
      insertText: index === 1 ? "func(${0})" : `text-${index}`,
      detail: `(${kind})`,
      isSnippet: index === 1,
    }));

    assert.deepEqual(toCompletionItems(completionMonaco, candidates), candidates.map((candidate, index) => ({
      label: candidate.label,
      insertText: candidate.insertText,
      detail: candidate.detail,
      kind: cases[index][1],
      insertTextRules: index === 1 ? 4 : undefined,
    })));
    assert.deepEqual(toCompletionItems(completionMonaco, []), []);
  });

  it("passes the current text and 0-based column to the engine on each request", async () => {
    const calls: [string, number, number][] = [];
    const engine: FalkorCypherEngine = {
      getCompletions(text, line, column) {
        calls.push([text, line, column]);
        return [{ kind: "keyword", label: "RETURN", insertText: "RETURN", detail: "(keyword)" }];
      },
      lint: () => [],
    };
    const suggest = makeGetSuggestions(engine);
    const model = { getValue: () => "MATCH (n)\nRET" } as monaco.editor.ITextModel;
    const position = { lineNumber: 2, column: 4 } as monaco.Position;

    assert.deepEqual(await suggest(completionMonaco), { suggestions: [], incomplete: true });
    assert.deepEqual(await suggest(completionMonaco, undefined, model), { suggestions: [], incomplete: true });
    assert.deepEqual(await suggest(completionMonaco, undefined, undefined, position), { suggestions: [], incomplete: true });
    assert.deepEqual(await suggest(completionMonaco, undefined, model, position), {
      suggestions: [{
        label: "RETURN",
        insertText: "RETURN",
        detail: "(keyword)",
        kind: kinds.Keyword,
        insertTextRules: undefined,
      }],
      incomplete: true,
    });
    assert.deepEqual(calls, [["MATCH (n)\nRET", 2, 3]]);
  });
});

describe("Monaco realtime linting glue", () => {
  it("publishes markers and only reports validity transitions, then cleans up", () => {
    let text = "valid";
    let disposed = false;
    let onChange = () => {};
    const validity: boolean[] = [];
    const markerCalls: { model: monaco.editor.ITextModel; owner: string; markers: monaco.editor.IMarkerData[] }[] = [];
    const error = {
      message: "Invalid query",
      startLineNumber: 2,
      startColumn: 3,
      endLineNumber: 2,
      endColumn: 5,
    };
    const model = {
      getValue: () => text,
      isDisposed: () => false,
    } as monaco.editor.ITextModel;
    const editor = {
      getModel: () => model,
      onDidChangeModelContent: (callback: () => void) => {
        onChange = callback;
        return { dispose: () => { disposed = true; } };
      },
    } as monaco.editor.IStandaloneCodeEditor;
    const monacoInstance = {
      MarkerSeverity: { Error: 8 },
      editor: {
        setModelMarkers: (actual: monaco.editor.ITextModel, owner: string, markers: monaco.editor.IMarkerData[]) => {
          markerCalls.push({ model: actual, owner, markers });
        },
      },
    } as Monaco;
    const engine: FalkorCypherEngine = {
      getCompletions: () => [],
      lint: (value) => value === "invalid" ? [error] : [],
    };

    const subscription = attachRealtimeLinting(monacoInstance, editor, engine, (valid) => validity.push(valid));
    assert.deepEqual(validity, [true]);
    assert.deepEqual(markerCalls[0], { model, owner: FALKOR_MARKER_OWNER, markers: [] });

    text = "invalid";
    onChange();
    assert.deepEqual(markerCalls[1], {
      model,
      owner: FALKOR_MARKER_OWNER,
      markers: [{ ...error, severity: 8, source: FALKOR_MARKER_OWNER }],
    });
    onChange();
    assert.deepEqual(validity, [true, false]);
    text = "valid again";
    onChange();
    assert.deepEqual(validity, [true, false, true]);
    assert.deepEqual(markerCalls.at(-1)?.markers, []);

    subscription.dispose();
    assert.equal(disposed, true);
    assert.deepEqual(markerCalls.at(-1), { model, owner: FALKOR_MARKER_OWNER, markers: [] });
  });

  it("does not publish markers for a missing model or clear a disposed model", () => {
    let model: monaco.editor.ITextModel | null = null;
    let onChange = () => {};
    let markerCalls = 0;
    let disposed = false;
    const editor = {
      getModel: () => model,
      onDidChangeModelContent: (callback: () => void) => {
        onChange = callback;
        return { dispose: () => { disposed = true; } };
      },
    } as monaco.editor.IStandaloneCodeEditor;
    const monacoInstance = {
      MarkerSeverity: { Error: 8 },
      editor: { setModelMarkers: () => { markerCalls += 1; } },
    } as Monaco;
    const engine: FalkorCypherEngine = { getCompletions: () => [], lint: () => [] };
    const validity: boolean[] = [];

    const subscription = attachRealtimeLinting(monacoInstance, editor, engine, (valid) => validity.push(valid));
    onChange();
    assert.deepEqual(validity, []);
    assert.equal(markerCalls, 0);

    model = { isDisposed: () => true } as monaco.editor.ITextModel;
    subscription.dispose();
    assert.equal(disposed, true);
    assert.equal(markerCalls, 0);
  });
});
