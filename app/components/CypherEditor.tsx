/* eslint-disable consistent-return */
/* eslint-disable react-hooks/exhaustive-deps */

"use client";

import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { withQuery } from "@/lib/editorEchoes";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { Monaco } from "@monaco-editor/react";
import { SetStateAction, Dispatch, useEffect, useLayoutEffect, useRef, useState, useContext, useMemo, useCallback, useReducer } from "react";
import { flushSync } from "react-dom";
import * as monaco from "monaco-editor";
import { History, Info, Maximize2, Minimize2, MoreHorizontal, Play, Sparkles, X } from "lucide-react";
import useRouter from "@/lib/useAppRouter";
import { useToast } from "@/components/ui/use-toast";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import useIsMobile from "@/lib/useIsMobile";
import { cn, getActiveConnectionIdGlobal, getConnectionEpoch, HistoryQuery, prepareArg, securedFetch } from "@/lib/utils";
import { BUILTIN_FUNCTIONS, CYPHER_KEYWORDS, FALLBACK_PROCEDURE_NAMES, udfFunctionNames } from "@/lib/cypherLang";
import { codeActionEditsForMarkers, analyzeSchemaWarnings, type EditorDiagnostic } from "@/lib/cypherDiagnostics";
import { extractVariableCandidates } from "@/lib/cypherSuggestions";
import { isGraphMetadata } from "./cypherSuggestionItems";
import { createFalkorCypherEngine, attachGrammarLinting, registerGrammarCodeActions, getGrammarDiagnostics, toCompletionItems, type FalkorSchema } from "@/lib/falkordb-cypher";
import { VisuallyHidden } from "@radix-ui/react-visually-hidden";
import { detectProviderFromModel, getProviderDisplayName } from "@/lib/ai-provider-utils";
import { isAiFixSupported } from "@/lib/aiFix";
import { isGraphUnconfirmed } from "@/lib/graphTabs";
import { isQueryOptimization, removeLegacyOptimizeConsent } from "@/lib/aiOptimize";
import Button from "./ui/Button";
import CloseDialog from "./CloseDialog";
import EditorComponent, { LINE_HEIGHT, LanguageConfig } from "./EditorComponent";
import { BrowserSettingsContext, IndicatorContext, UDFContext, ConnectionContext, GraphContext, GraphTabsContext, DiagnosticsContext, AiFixContext, type ChatModelSource, type LocalLlmProvider } from "./provider";
import useQueryPreflight from "./useQueryPreflight";
import { Graph } from "../api/graph/model";
import ToastButton from "./ToastButton";
import AiOptimizeDialog, { type AiOptimizeRequest, type AiOptimizeResultState } from "./AiOptimizeDialog";

interface Props {
    graph: Graph
    graphName: string
    historyQuery: HistoryQuery
    maximize: boolean
    setMaximize: Dispatch<SetStateAction<boolean>>
    runQuery: (query: string) => Promise<void>
    setHistoryQuery: Dispatch<SetStateAction<HistoryQuery>>
    editorKey: string
    isQueryLoading: boolean
    /** Called whenever the Cypher language config (suggestions) is created or updated. */
    onLanguageConfig?: (config: LanguageConfig) => void
}

const MAX_HEIGHT = 20;
const PLACEHOLDER = "Type your query here to start";
export const CYPHER_LANGUAGE_NAME = "cypher-custom-language";
const LANGUAGE_NAME = CYPHER_LANGUAGE_NAME;

type PendingOptimizationRequest = AiOptimizeRequest & {
    connectionId: string | null;
    model: string;
    modelSource: ChatModelSource;
    localProvider: LocalLlmProvider;
    localEndpoint: string;
};

const KEYWORDS = CYPHER_KEYWORDS;

const FUNCTIONS = BUILTIN_FUNCTIONS;

export const STATIC_SUGGESTIONS: monaco.languages.CompletionItem[] = [
    ...KEYWORDS.map(key => ({
        insertText: key,
        label: key,
        kind: monaco.languages.CompletionItemKind.Keyword,
        range: new monaco.Range(1, 1, 1, 1),
        detail: "(keyword)"
    })),
    ...FUNCTIONS.map(f => ({
        insertTextRules: monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet,
        insertText: `${f}(\${0})`,
        label: `${f}()`,
        kind: monaco.languages.CompletionItemKind.Function,
        range: new monaco.Range(1, 1, 1, 1),
        detail: "(function)"
    }))
];

const escapeRegExp = (str: string): string => str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Converts a word into a regex pattern that matches it case-insensitively by replacing
// each letter with a [Ll] character class. Used so we can be selective: Cypher keywords
// and built-in function names are case-insensitive in FalkorDB, but labels, relationship
// types, property keys and variable names are case-sensitive. Monarch only supports a
// single language-wide `ignoreCase` flag, so we build the patterns explicitly instead.
const toIgnoreCasePattern = (word: string): string =>
    word.replace(/[a-zA-Z]/g, c => `[${c.toUpperCase()}${c.toLowerCase()}]`);

export const DEFAULT_MONARCH_TOKENIZER: monaco.languages.IMonarchLanguage = {
    tokenizer: {
        root: [
            // Keywords: explicit case-insensitive pattern (CREATE = create = Create)
            [new RegExp(`\\b(${KEYWORDS.map(toIgnoreCasePattern).join('|')})\\b`), "keyword"],
            [/"([^"\\]|\\.)*"/, 'string'],
            [/'([^'\\]|\\.)*'/, 'string'],
            [/\d+/, 'number'],
            [/:(\w+)/, 'type'],
            [/\{/, { token: 'delimiter.curly', next: '@bracketCounting' }],
            [/\[/, { token: 'delimiter.square', next: '@bracketCounting' }],
            [/\(/, { token: 'delimiter.parenthesis', next: '@bracketCounting' }],
        ],
        bracketCounting: [
            [/\{/, 'delimiter.curly', '@bracketCounting'],
            [/\}/, 'delimiter.curly', '@pop'],
            [/\[/, 'delimiter.square', '@bracketCounting'],
            [/\]/, 'delimiter.square', '@pop'],
            [/\(/, 'delimiter.parenthesis', '@bracketCounting'],
            [/\)/, 'delimiter.parenthesis', '@pop'],
            { include: 'root' }
        ],
    },
};

export const CYPHER_LANGUAGE_CONFIGURATION: monaco.languages.LanguageConfiguration = {
    brackets: [
        ['{', '}'],
        ['[', ']'],
        ['(', ')']
    ],
    autoClosingPairs: [
        { open: '{', close: '}' },
        { open: '[', close: ']' },
        { open: '(', close: ')' },
        { open: '"', close: '"', notIn: ['string'] },
        { open: "'", close: "'", notIn: ['string', 'comment'] }
    ],
    surroundingPairs: [
        { open: '{', close: '}' },
        { open: '[', close: ']' },
        { open: '(', close: ')' },
        { open: '"', close: '"' },
        { open: "'", close: "'" }
    ]
};

// Disables Monaco's built-in power-user shortcuts for the compact query input bar.
// The full-page (maximized) editor keeps them.
function disableCompactEditorShortcuts(e: monaco.editor.IStandaloneCodeEditor) {
    /* eslint-disable no-bitwise */
    e.addCommand(monaco.KeyCode.F1, () => { });
    e.addCommand(monaco.KeyCode.F12, () => { });
    e.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyF, () => { });
    e.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyH, () => { });
    e.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyG, () => { });
    e.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyD, () => { });
    e.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.Slash, () => { });
    e.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.Period, () => { });
    e.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyMod.Shift | monaco.KeyCode.KeyK, () => { });
    e.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyMod.Shift | monaco.KeyCode.KeyL, () => { });
    e.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyMod.Shift | monaco.KeyCode.KeyP, () => { });
    e.addCommand(monaco.KeyMod.Shift | monaco.KeyMod.Alt | monaco.KeyCode.KeyF, () => { });
    e.addCommand(monaco.KeyMod.Alt | monaco.KeyCode.UpArrow, () => { });
    e.addCommand(monaco.KeyMod.Alt | monaco.KeyCode.DownArrow, () => { });
    e.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyMod.Shift | monaco.KeyCode.UpArrow, () => { });
    e.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyMod.Shift | monaco.KeyCode.DownArrow, () => { });
    // Pass browser reload shortcuts through rather than silently swallowing them.
    e.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyR, () => { window.location.reload(); });
    e.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyMod.Shift | monaco.KeyCode.KeyR, () => { window.location.reload(); });
    /* eslint-enable no-bitwise */
}

// Registers Shift+Enter for all CypherEditor instances.
// Escape is registered separately per editor context (see handleEditorDidMount).
function registerUniversalEditorBindings(e: monaco.editor.IStandaloneCodeEditor) {
    // Shift+Enter: always insert a raw newline regardless of suggest widget state.
    // An action, not a command: commands apply to every editor on the page and outlive this one.
    const newlineShortcut = e.addAction({
        id: 'insert-newline',
        label: 'Insert newline',
        // eslint-disable-next-line no-bitwise
        keybindings: [monaco.KeyMod.Shift | monaco.KeyCode.Enter],
        run: () => { e.trigger('keyboard', 'type', { text: '\n' }); },
    });
    e.onDidDispose(() => newlineShortcut.dispose());
}

export default function CypherEditor({ graph, graphName, historyQuery, maximize, setMaximize, runQuery, setHistoryQuery, editorKey, isQueryLoading, onLanguageConfig }: Props) {
    const { indicator, setIndicator } = useContext(IndicatorContext);
    const isMobile = useIsMobile();
    const router = useRouter();
    const [actionsOpen, setActionsOpen] = useState(false);
    const {
        tutorialOpen,
        settings: {
            chatSettings: {
                secretKey,
                chatApiKeys,
                selectedChatApiKeyId,
                chatModelSource,
                localLlmProvider,
                localLlmEndpoint,
                model,
            },
        },
    } = useContext(BrowserSettingsContext);
    const { udfList } = useContext(UDFContext);
    const { isReadOnly, activeConnectionId } = useContext(ConnectionContext);
    const { activeTabId, tabsReady, graphNamesReady } = useContext(GraphTabsContext);
    const { graphNames, graphNamesUnknown } = useContext(GraphContext);
    // The procedure lookup goes through GRAPH.QUERY on writable connections,
    // which would re-create a dropped graph — same hold as the page's polls.
    const graphUnconfirmed = isGraphUnconfirmed(graph.Id, graphNames, graphNamesUnknown, graphNamesReady);
    useEffect(() => {
        if (!tabsReady) {
            setMaximize(false);
            setActionsOpen(false);
        }
    }, [tabsReady, setMaximize]);
    const { diagnostics, setDiagnostics } = useContext(DiagnosticsContext);
    const { aiFixSupported, requestAiFix, reportClientError } = useContext(AiFixContext);
    const checkPreflight = useQueryPreflight();
    const { toast } = useToast();
    const resolvedChatKey = useMemo(
        () => chatApiKeys.find(key => key.id === selectedChatApiKeyId)?.key || secretKey,
        [chatApiKeys, selectedChatApiKeyId, secretKey],
    );
    const [optimizationOpen, setOptimizationOpen] = useState(false);
    const [pendingOptimization, setPendingOptimization] = useState<PendingOptimizationRequest | null>(null);
    const [optimizationGuidance, setOptimizationGuidance] = useState("");
    const [optimizationResult, setOptimizationResult] = useState<AiOptimizeResultState>({ status: "idle" });
    // Losing readiness also invalidates a pending or shown optimization: its Apply would edit a locked editor.
    const optimizationContext = JSON.stringify([activeTabId, graphName, activeConnectionId, tabsReady]);
    const optimizationOwnerRef = useRef<object>({});
    const optimizationAbortRef = useRef<AbortController | null>(null);
    useLayoutEffect(() => {
        optimizationOwnerRef.current = {};
        setPendingOptimization(null);
        setOptimizationGuidance("");
        setOptimizationResult({ status: "idle" });
        setOptimizationOpen(false);
        return () => {
            optimizationOwnerRef.current = {};
            optimizationAbortRef.current?.abort();
            optimizationAbortRef.current = null;
        };
    }, [optimizationContext]);

    const editorRef = useRef<monaco.editor.IStandaloneCodeEditor | null>(null);
    const dialogEditorRef = useRef<monaco.editor.IStandaloneCodeEditor | null>(null);
    const placeholderRef = useRef<HTMLDivElement>(null);
    const submitQuery = useRef<HTMLButtonElement>(null);
    const containerRef = useRef<HTMLDivElement>(null);
    const indicatorRef = useRef(indicator);
    const graphIdRef = useRef(graph.Id);
    const graphNameRef = useRef(graphName);
    const queryRef = useRef(historyQuery.query);
    // The editor's own setValue does not report back through onChange, so the draft is
    // cleared here too, when the cleared text is the draft rather than a history entry.
    const clearQuery = () => setHistoryQuery(prev => withQuery(prev, ""));
    const tutorialOpenRef = useRef(tutorialOpen);
    const isReadOnlyRef = useRef(isReadOnly);
    const monacoRef = useRef<Monaco | null>(null);
    const decorationsRef = useRef<monaco.editor.IEditorDecorationsCollection | null>(null);
    const diagnosticsRef = useRef<EditorDiagnostic[]>([]);
    const schemaWarningsRef = useRef<EditorDiagnostic[]>([]);
    const schemaLabelsRef = useRef<string[]>([]);
    const codeActionProviderRef = useRef<monaco.IDisposable | null>(null);
    const boundVarsRef = useRef<Set<string>>(new Set());
    // Cached full suggestion list so getSuggestions never calls updateTokenizer during typing.
    const cachedSuggestionsRef = useRef<monaco.languages.CompletionItem[]>([]);
    // Procedures fetched once per graph (they don't change at runtime).
    const procedureSuggestionsRef = useRef<monaco.languages.CompletionItem[]>([]);

    // --- falkordb-cypher engine (ANTLR4 + antlr4-c3) ---------------------------
    // Live schema injected into the engine on every lint/completion pass, so new
    // labels / relationship types / procedures / algo params flow in with zero
    // re-registration (see effect below).
    const engineSchemaRef = useRef<FalkorSchema>({});
    // The engine is the UI-agnostic "brain": it lints and completes. Created once;
    // its schema getter reads the always-current engineSchemaRef.
    const engineRef = useRef(createFalkorCypherEngine(() => engineSchemaRef.current));
    // Latest AI-fix capability/handler for the grammar code-action provider.
    const aiFixRef = useRef({ aiFixSupported, requestAiFix });
    useEffect(() => { aiFixRef.current = { aiFixSupported, requestAiFix }; }, [aiFixSupported, requestAiFix]);

    const [lineNumber, setLineNumber] = useState(1);
    const [blur, setBlur] = useState(false);
    // Any synchronous update also renders the edits still queued behind it.
    const [, renderPendingEdits] = useReducer((count: number) => count + 1, 0);
    const [editorMountVersion, setEditorMountVersion] = useState(0);
    const [schemaLabelsVersion, setSchemaLabelsVersion] = useState(0);
    // Bumped when the procedure fetch settles: procedures live in a ref, so the
    // engine-schema effect below has nothing else to react to.
    const [proceduresVersion, setProceduresVersion] = useState(0);
    // Toggled by the real-time linter; false blocks execution (requirement 6).
    const [isQueryValid, setIsQueryValid] = useState(true);

    const showOptimizationError = useCallback((description: string) => {
        setPendingOptimization(null);
        setOptimizationGuidance("");
        setOptimizationResult({ status: "idle" });
        setOptimizationOpen(false);
        toast({
            title: "Query optimization failed",
            description,
            variant: "destructive",
            action: <ToastButton label="Go to Settings" showUndo={false} onClick={() => router.push("/settings")} />,
        });
    }, [router, toast]);

    const startOptimization = useCallback(async (pending: PendingOptimizationRequest, guidance: string) => {
        optimizationAbortRef.current?.abort();
        const controller = new AbortController();
        optimizationAbortRef.current = controller;
        const owner = optimizationOwnerRef.current;
        const epoch = getConnectionEpoch();
        const isCurrent = () => !controller.signal.aborted
            && optimizationOwnerRef.current === owner
            && getConnectionEpoch() === epoch
            && getActiveConnectionIdGlobal() === pending.connectionId;
        setPendingOptimization(null);
        setOptimizationGuidance("");
        setOptimizationResult({ status: "loading" });
        setOptimizationOpen(true);

        try {
            const headers = new Headers({ "Content-Type": "application/json" });
            if (pending.connectionId) headers.set("X-Connection-Id", pending.connectionId);
            const response = await fetch("/api/chat/optimize", {
                method: "POST",
                headers,
                signal: controller.signal,
                body: JSON.stringify({
                    query: pending.query,
                    guidance: guidance.trim() || undefined,
                    graphName: pending.graphName,
                    model: pending.model,
                    key: pending.modelSource === "local" ? "" : resolvedChatKey,
                    modelSource: pending.modelSource,
                    localProvider: pending.localProvider,
                    localEndpoint: pending.localEndpoint,
                }),
            });
            if (!isCurrent()) return;

            if (response.status === 401 && response.headers.get("X-Session-Invalid") === "1") {
                const { signOut } = await import("next-auth/react");
                await signOut({ callbackUrl: "/login" });
                setIndicator("offline");
                setOptimizationResult({ status: "idle" });
                setOptimizationOpen(false);
                return;
            }

            const data: unknown = await response.json().catch(() => null);
            if (!isCurrent()) return;
            if (!response.ok) {
                const message = typeof data === "object" && data !== null && "error" in data && typeof data.error === "string"
                    ? data.error
                    : "Couldn't analyze this query. Please try again.";
                showOptimizationError(message);
                return;
            }

            if (!isQueryOptimization(data)) {
                showOptimizationError("The AI returned an invalid optimization response. Please try again.");
                return;
            }

            setOptimizationResult({ status: "done", query: pending.query, context: optimizationContext, epoch, result: data });
        } catch {
            if (isCurrent()) showOptimizationError("Couldn't reach the optimizer. Please try again.");
        } finally {
            if (optimizationAbortRef.current === controller) optimizationAbortRef.current = null;
        }
    }, [resolvedChatKey, setIndicator, showOptimizationError, optimizationContext]);

    const handleOptimize = useCallback(() => {
        const query = historyQuery.query.trim();
        if (!query || !graphName || isQueryLoading || optimizationResult.status === "loading") return;

        if (!isQueryValid) {
            toast({ title: "Syntax Error", description: "Fix the highlighted syntax errors before optimizing this query.", variant: "destructive" });
            return;
        }
        if (checkPreflight(query)) return;

        const provider = detectProviderFromModel(model);
        const goToSettings = (
            <ToastButton label="Go to Settings" showUndo={false} onClick={() => router.push("/settings")} />
        );

        if (!model) {
            toast({
                title: "No model selected",
                description: "Please select a model in the settings before optimizing a query.",
                variant: "destructive",
                action: goToSettings,
            });
            return;
        }

        if (chatModelSource === "api-key" && !["openai", "groq", "xai"].includes(provider)) {
            toast({
                title: "Provider not supported",
                description: `Query optimization requires an OpenAI, Groq, xAI, Ollama, or LM Studio model. "${getProviderDisplayName(provider)}" is not supported yet.`,
                variant: "destructive",
                action: goToSettings,
            });
            return;
        }

        if (!isAiFixSupported({ model, key: resolvedChatKey, source: chatModelSource, localProvider: localLlmProvider })) {
            toast({
                title: "No API Key Provided",
                description: `Please provide a ${getProviderDisplayName(provider)} API key in the settings before optimizing a query`,
                variant: "destructive",
                action: goToSettings,
            });
            return;
        }

        const pending: PendingOptimizationRequest = {
            query,
            graphName,
            connectionId: getActiveConnectionIdGlobal(),
            provider: chatModelSource === "local"
                ? localLlmProvider === "lmstudio" ? "LM Studio" : "Ollama"
                : getProviderDisplayName(provider),
            model,
            modelSource: chatModelSource,
            localProvider: localLlmProvider,
            localEndpoint: localLlmEndpoint,
        };

        setOptimizationResult({ status: "idle" });
        setOptimizationGuidance("");
        setPendingOptimization(pending);
        setOptimizationOpen(true);
    }, [
        historyQuery.query,
        graphName,
        isQueryLoading,
        optimizationResult.status,
        isQueryValid,
        toast,
        checkPreflight,
        model,
        router,
        chatModelSource,
        resolvedChatKey,
        localLlmProvider,
        localLlmEndpoint,
    ]);

    const confirmOptimization = useCallback(() => {
        if (!pendingOptimization) return;
        if (model !== pendingOptimization.model || chatModelSource !== pendingOptimization.modelSource) {
            showOptimizationError("AI settings changed while optimization was open. Start the optimization again.");
            return;
        }
        if (
            historyQuery.query.trim() !== pendingOptimization.query
            || graphName !== pendingOptimization.graphName
            || getActiveConnectionIdGlobal() !== pendingOptimization.connectionId
        ) {
            showOptimizationError("The query, graph, or connection changed while optimization was open. Start the optimization again.");
            return;
        }
        void startOptimization(pendingOptimization, optimizationGuidance);
    }, [pendingOptimization, optimizationGuidance, model, chatModelSource, historyQuery.query, graphName, startOptimization, showOptimizationError]);

    const handleOptimizationOpenChange = (open: boolean) => {
        setOptimizationOpen(open);
        if (!open) {
            optimizationAbortRef.current?.abort();
            optimizationAbortRef.current = null;
            setOptimizationResult({ status: "idle" });
            setPendingOptimization(null);
            setOptimizationGuidance("");
        }
    };

    const cancelOptimization = () => {
        handleOptimizationOpenChange(false);
    };

    const useOptimizedQuery = (query: string) => {
        if (optimizationResult.status !== "done"
            || optimizationResult.context !== optimizationContext
            || optimizationResult.epoch !== getConnectionEpoch()
            || optimizationResult.query !== historyQuery.query.trim()) {
            toast({ title: "Optimization is out of date", description: "Optimize the current query again before inserting a suggestion.", variant: "destructive" });
            return;
        }
        setHistoryQuery(prev => withQuery(prev, query));
        setOptimizationOpen(false);
        setOptimizationResult({ status: "idle" });
    };

    const isOptimizing = optimizationResult.status === "loading";
    const previousHistoryCounterRef = useRef(historyQuery.counter);

    const editorHeight = useMemo(() => blur
        ? LINE_HEIGHT
        : Math.min(lineNumber * LINE_HEIGHT, document.body.clientHeight / 100 * MAX_HEIGHT),
        [blur, lineNumber]);

    useEffect(() => {
        // A route remount must preserve the draft, including edits to a history entry.
        if (previousHistoryCounterRef.current === historyQuery.counter) return;
        previousHistoryCounterRef.current = historyQuery.counter;
        setHistoryQuery(prev => {
            if (prev.counter && prev.counter <= prev.queries.length) {
                return { ...prev, query: prev.queries[prev.counter - 1].text };
            }
            if (prev.counter && prev.counter > prev.queries.length) {
                const clamped = prev.queries.length;
                return clamped > 0
                    ? { ...prev, counter: clamped, query: prev.queries[clamped - 1].text }
                    : { ...prev, counter: 0, query: prev.currentQuery.text };
            }
            return { ...prev, query: prev.currentQuery.text };
        });
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [historyQuery.counter, setHistoryQuery]);

    useEffect(() => {
        removeLegacyOptimizeConsent(localStorage);
    }, []);

    useEffect(() => {
        tutorialOpenRef.current = tutorialOpen;
    }, [tutorialOpen]);

    useEffect(() => {
        graphNameRef.current = graphName;
    }, [graphName]);

    useEffect(() => {
        queryRef.current = historyQuery.query;
    }, [historyQuery.query, editorMountVersion]);

    useEffect(() => {
        indicatorRef.current = indicator;
    }, [indicator]);

    useEffect(() => {
        if (historyQuery.query && placeholderRef.current) {
            placeholderRef.current.style.display = "none";
        } else if (!historyQuery.query && placeholderRef.current && blur) {
            placeholderRef.current.style.display = "block";
        }
    }, [historyQuery.query, blur]);

    useEffect(() => {
        graphIdRef.current = graph.Id;
    }, [graph.Id]);

    // Keep the falkordb-cypher engine's schema in sync with the live graph so
    // labels, relationship types, property keys, server procedures, UDFs, and
    // FalkorDB algorithm params (algo.pageRank, algo.BFS, …) are all injected
    // into real-time validation + completion without re-registering anything.
    useEffect(() => {
        engineSchemaRef.current = {
            labels: Array.from(graph.GraphInfo.Labels.keys()).filter(Boolean) as string[],
            relationshipTypes: Array.from(graph.GraphInfo.Relationships.keys()).filter(Boolean) as string[],
            propertyKeys: (graph.GraphInfo.PropertyKeys ?? []) as string[],
            procedures: procedureSuggestionsRef.current.map(p => {
                const label = typeof p.label === "string" ? p.label : p.label.label;
                return label.replace(/\(\)$/, "");
            }),
            functions: udfFunctionNames(udfList),
        };
    }, [graph.Id, graph.GraphInfo, udfList, schemaLabelsVersion, proceduresVersion]);

    // Fetch procedures whenever the graph or read-only mode changes.
    // Read-only mode is included because the server may return a different set
    // of procedures depending on access level.
    useEffect(() => {
        const requestGraphId = graph.Id;
        let cancelled = false;

        // Clear stale entries immediately so the previous graph's procedures
        // are never shown while the new fetch is in flight. The schema effect
        // above reads this ref, so the clear has to be published too — otherwise
        // the engine keeps validating against the previous graph's procedures
        // (forever, when `requestGraphId` is empty and no fetch follows).
        procedureSuggestionsRef.current = [];
        cachedSuggestionsRef.current = [];
        setProceduresVersion(v => v + 1);

        // Built-in procedures for CALL autocomplete when the server's list is unavailable.
        const applyFallbackProcedures = () => {
            procedureSuggestionsRef.current = FALLBACK_PROCEDURE_NAMES.map(info => ({
                insertTextRules: monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet,
                insertText: `${info}(\${0})`,
                label: `${info}()`,
                kind: monaco.languages.CompletionItemKind.Function,
                range: new monaco.Range(1, 1, 1, 1),
                detail: '(function)',
            }));
            cachedSuggestionsRef.current = [];
            if (monacoRef.current) updateTokenizerRef.current?.(monacoRef.current);
            setProceduresVersion(v => v + 1);
        };

        if (!requestGraphId) return () => { cancelled = true; };
        // Querying a graph the list has not confirmed could re-create it, so
        // offer the built-ins without a request until it is confirmed.
        if (graphUnconfirmed) {
            applyFallbackProcedures();
            return () => { cancelled = true; };
        }

        // Use the live `isReadOnly` value (not the ref) so this effect re-runs
        // whenever read-only mode toggles on the same graph.
        const readOnlyParam = isReadOnly ? '&readOnly=true' : '';
        securedFetch(
            `api/graph/${prepareArg(requestGraphId)}/info?type=${prepareArg('(function)')}${readOnlyParam}`,
            { method: 'GET' },
            toast,
            setIndicator
        ).then(result => {
            // Treat non-OK responses as errors so the catch block can apply
            // FALLBACK_PROCEDURE_NAMES; a null-to-then chain would silently store [].
            if (!result?.ok) throw new Error("Procedure info fetch failed");
            return result.json();
        }).then(json => {
            // Ignore the response if the component unmounted or the graph changed
            // while the request was in flight (prevents stale overwrites).
            if (cancelled || graphIdRef.current !== requestGraphId) return;
            procedureSuggestionsRef.current = (json?.result?.data ?? []).map(({ info }: { info: string }) => ({
                insertTextRules: monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet,
                insertText: `${info}(\${0})`,
                label: `${info}()`,
                kind: monaco.languages.CompletionItemKind.Function,
                range: new monaco.Range(1, 1, 1, 1),
                detail: '(function)',
            }));
            // The suggestion cache was built before this fetch completed, so it
            // has no procedure entries. Invalidate it and rebuild the tokenizer
            // (which also repopulates the cache) so procedures appear immediately
            // on the next autocomplete trigger.
            cachedSuggestionsRef.current = [];
            if (monacoRef.current) {
                updateTokenizerRef.current?.(monacoRef.current);
            }
            setProceduresVersion(v => v + 1);
        }).catch(() => {
            if (cancelled || graphIdRef.current !== requestGraphId) return;
            // On error, fall back to the well-known FalkorDB built-in procedures
            // so users retain CALL autocomplete even when the server is temporarily
            // unreachable or returns an unexpected response.
            applyFallbackProcedures();
        });

        return () => { cancelled = true; };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [graph.Id, graphUnconfirmed, isReadOnly]);

    useEffect(() => {
        isReadOnlyRef.current = isReadOnly;
    }, [isReadOnly]);

    useEffect(() => {
        if (!containerRef.current) return;

        const handleResize = () => {
            editorRef.current?.layout();
        };

        window.addEventListener("resize", handleResize);

        const observer = new ResizeObserver(handleResize);

        observer.observe(containerRef.current);

        return () => {
            window.removeEventListener("resize", handleResize);
            observer.disconnect();
        };
        // containerRef is stable after mount; [] is correct here.
    }, []);

    useEffect(() => {
        setLineNumber(historyQuery.query.split("\n").length);
    }, [historyQuery.query]);

    // Apply editor diagnostics as Monaco markers (squiggle + hover + quick fixes) on both
    // editor models, plus a precise inline highlight on the active editor. A stale guard
    // ensures we only mark a model whose content still matches the query that produced the
    // diagnostics.
    useEffect(() => {
        const editors = [editorRef.current, dialogEditorRef.current];

        const markersFor = (model: monaco.editor.ITextModel): monaco.editor.IMarkerData[] => {
            if (!diagnostics || diagnostics.sourceQuery !== model.getValue()) return [];
            return diagnostics.diagnostics.map(d => ({
                severity: d.severity === "warning" ? monaco.MarkerSeverity.Warning : monaco.MarkerSeverity.Error,
                message: d.hint ? `${d.message}\n\n💡 ${d.hint}` : d.message,
                code: d.code,
                source: "cypher-diagnostics",
                startLineNumber: d.startLineNumber,
                startColumn: d.startColumn,
                endLineNumber: d.endLineNumber,
                endColumn: d.endColumn,
            }));
        };

        const models: monaco.editor.ITextModel[] = [];
        let activeMatched = false;
        editors.forEach(editor => {
            const model = editor?.getModel();
            if (!model) return;
            const markers = markersFor(model);
            monaco.editor.setModelMarkers(model, 'cypher-diagnostics', markers);
            models.push(model);
            if (markers.length > 0) activeMatched = true;
        });

        // Keep the diagnostics available to the code-action provider only while a model
        // actually shows them.
        diagnosticsRef.current = activeMatched && diagnostics ? diagnostics.diagnostics : [];

        // Precise inline highlight on the active editor.
        if (decorationsRef.current) {
            decorationsRef.current.clear();
            decorationsRef.current = null;
        }
        const activeEditor = maximize ? dialogEditorRef.current : editorRef.current;
        const activeModel = activeEditor?.getModel();
        if (activeEditor && activeModel && diagnostics && diagnostics.sourceQuery === activeModel.getValue()) {
            decorationsRef.current = activeEditor.createDecorationsCollection(
                diagnostics.diagnostics.map(d => ({
                    range: new monaco.Range(d.startLineNumber, d.startColumn, d.endLineNumber, d.endColumn),
                    options: { inlineClassName: 'syntax-error-highlight' },
                }))
            );
        }

        return () => {
            models.forEach(model => {
                if (!model.isDisposed()) monaco.editor.setModelMarkers(model, 'cypher-diagnostics', []);
            });
            diagnosticsRef.current = [];
            if (decorationsRef.current) {
                decorationsRef.current.clear();
                decorationsRef.current = null;
            }
        };
        // `blur` is an intentional dependency: it isn't read by name here, but it flips the
        // editor's displayed value (newlines→spaces, see the textarea `value` below), which
        // changes `model.getValue()` that markersFor()/the decoration guard compare against
        // `diagnostics.sourceQuery`. Re-running on blur keeps markers correct (cleared on the
        // collapsed single-line view, re-applied when focused) — removing it brings back the
        // multi-line blur marker bug.
    }, [diagnostics, maximize, editorMountVersion, blur]);

    // Clear diagnostics when the user modifies the query
    useEffect(() => {
        setDiagnostics(null);
    }, [historyQuery.query]);

    // Dispose the code-action provider on unmount.
    useEffect(() => () => {
        codeActionProviderRef.current?.dispose();
        codeActionProviderRef.current = null;
    }, []);

    // Proactive (debounced) schema lint: warn about node labels that look like a typo of
    // a known label. Anchored to node patterns, so map keys are never flagged.
    useEffect(() => {
        // Eagerly drop existing schema markers so warnings computed for the *previous* query
        // text don't linger (at stale positions) during the debounce; the timeout below
        // re-adds fresh ones once typing pauses.
        [editorRef.current, dialogEditorRef.current].forEach(editor => {
            const model = editor?.getModel();
            if (model && monacoRef.current) monaco.editor.setModelMarkers(model, 'cypher-schema', []);
        });
        const handle = setTimeout(() => {
            const warnings = analyzeSchemaWarnings(historyQuery.query, schemaLabelsRef.current);
            schemaWarningsRef.current = warnings;
            [editorRef.current, dialogEditorRef.current].forEach(editor => {
                const model = editor?.getModel();
                if (!model || !monacoRef.current) return;
                const markers: monaco.editor.IMarkerData[] = (warnings.length > 0 && model.getValue() === historyQuery.query)
                    ? warnings.map(d => ({
                        severity: monaco.MarkerSeverity.Warning,
                        message: d.hint ? `${d.message}\n\n💡 ${d.hint}` : d.message,
                        code: d.code,
                        source: 'cypher-schema',
                        startLineNumber: d.startLineNumber,
                        startColumn: d.startColumn,
                        endLineNumber: d.endLineNumber,
                        endColumn: d.endColumn,
                    }))
                    : [];
                monaco.editor.setModelMarkers(model, 'cypher-schema', markers);
            });
        }, 400);
        return () => clearTimeout(handle);
    }, [historyQuery.query, editorMountVersion, schemaLabelsVersion]);

    // Extract bound variables from the query and rebuild the tokenizer whenever the set changes.
    // boundVarsRule inside updateTokenizer reads boundVarsRef.current directly, so updating the
    // ref before calling is all that's needed for correct highlighting. The cache is only used to
    // avoid re-fetching schema data from the server on every keystroke.
    useEffect(() => {
        // Always update the ref so that programmatically-set queries (URL params,
        // saved context, default query) populate boundVarsRef before the editor
        // mounts and calls updateTokenizer via handleMonacoReady.
        const boundVars = new Set(extractVariableCandidates(historyQuery.query));
        boundVarsRef.current = boundVars;
        if (!monacoRef.current) return;

        const baseCache = cachedSuggestionsRef.current.filter(s => s.detail !== '(variable)');

        if (baseCache.length > 0) {
            // Schema already loaded — rebuild cache with fresh vars and retokenize (no server fetch).
            const freshVarSuggestions: monaco.languages.CompletionItem[] = Array.from(boundVars).map(v => ({
                insertText: v,
                label: v,
                kind: monaco.languages.CompletionItemKind.Variable,
                range: new monaco.Range(1, 1, 1, 1),
                detail: '(variable)',
            }));
            updateTokenizer(monacoRef.current, [...baseCache, ...freshVarSuggestions]);
        } else {
            // Cache empty (schema not yet loaded) — let updateTokenizer do a fresh fetch.
            // It will include vars from boundVarsRef.current (already updated above).
            updateTokenizer(monacoRef.current);
        }
    }, [historyQuery.query, editorMountVersion]);

    // Build label, relationship, property-key, and procedure suggestions.
    // Labels/rels/prop-keys come from the in-memory graph object.
    // Procedures come from procedureSuggestionsRef, which is populated once
    // per graph load (see the useEffect above) so autocomplete is never blocked
    // by a network round-trip.
    const getGraphInfoSuggestions = useCallback((): monaco.languages.CompletionItem[] => {
        const items: monaco.languages.CompletionItem[] = [];
        const range = new monaco.Range(1, 1, 1, 1);

        // Labels
        graph.GraphInfo.Labels.forEach((_, name) => {
            if (!name) return;
            items.push({ insertText: name, label: name, kind: monaco.languages.CompletionItemKind.Class, range, detail: '(label)' });
        });

        // Relationship types
        graph.GraphInfo.Relationships.forEach((_, name) => {
            if (!name) return;
            items.push({ insertText: name, label: name, kind: monaco.languages.CompletionItemKind.Interface, range, detail: '(relationship type)' });
        });

        // Property keys
        (graph.GraphInfo.PropertyKeys ?? []).forEach(key => {
            items.push({ insertText: key, label: key, kind: monaco.languages.CompletionItemKind.Property, range, detail: '(property key)' });
        });

        // Procedures: read from ref populated once at graph load.
        items.push(...procedureSuggestionsRef.current);

        return items;
    }, [graph.GraphInfo]);

    const udfSuggestions = useMemo((): monaco.languages.CompletionItem[] =>
        udfList.flatMap(([, libName, , functions]) =>
            functions.map((fn: string) => ({
                insertTextRules: monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet,
                insertText: `${libName}.${fn}(\${0})`,
                label: `${libName}.${fn}()`,
                kind: monaco.languages.CompletionItemKind.Function,
                range: new monaco.Range(1, 1, 1, 1),
                detail: "(udf function)"
            }))
        )
        , [udfList]);

    // Returns ALL suggestions including full-path namespaced functions (for tokenizer & dot navigation)
    const getFullSuggestions = useCallback(async (): Promise<monaco.languages.CompletionItem[]> => {
        // Labels, relationship types, property keys, and procedures all come from getGraphInfoSuggestions.
        const remoteSuggestions = getGraphInfoSuggestions();

        // Add bound element variables as suggestions
        const varSuggestions: monaco.languages.CompletionItem[] = Array.from(boundVarsRef.current).map(v => ({
            insertText: v,
            label: v,
            kind: monaco.languages.CompletionItemKind.Variable,
            range: new monaco.Range(1, 1, 1, 1),
            detail: '(variable)',
        }));

        // Extract only top-level namespace prefixes from all namespaced functions
        // (e.g. db.idx.fulltext.queryNodes -> "db"). Deeper levels show via '.' trigger.
        const allFunctions = [...STATIC_SUGGESTIONS, ...udfSuggestions, ...remoteSuggestions].filter(s => s.detail === '(function)' || s.detail === '(udf function)');
        const namespaceParts = new Set<string>();
        allFunctions.forEach(({ label }) => {
            const name = typeof label === 'string' ? label : label.label;
            if (name.includes('.')) {
                const topLevel = name.split('.')[0];
                namespaceParts.add(topLevel);
            }
        });
        const namespaceSuggestions: monaco.languages.CompletionItem[] = Array.from(namespaceParts).map(ns => ({
            insertText: `${ns}.`,
            label: ns,
            kind: monaco.languages.CompletionItemKind.Module,
            range: new monaco.Range(1, 1, 1, 1),
            detail: '(namespace)',
            command: { id: 'editor.action.triggerSuggest', title: 'Re-trigger completions' },
        }));

        const all = [...STATIC_SUGGESTIONS, ...udfSuggestions, ...remoteSuggestions, ...varSuggestions, ...namespaceSuggestions];

        // Deduplicate by label + detail
        const seen = new Set<string>();
        return all.filter(s => {
            const label = typeof s.label === 'string' ? s.label : s.label.label;
            const key = `${label}::${s.detail}`;
            if (seen.has(key)) return false;
            seen.add(key);
            return true;
        });
    }, [udfSuggestions, getGraphInfoSuggestions]);

    // Returns suggestions for the default (non-dot) autocomplete display.
    // Excludes namespaced functions (accessed via dot drill-down) and property keys.
    const getAllSuggestions = useCallback(async (prefetched?: monaco.languages.CompletionItem[]): Promise<monaco.languages.CompletionItem[]> => {
        const full = prefetched ?? await getFullSuggestions();

        const filtered = full.filter(s => {
            const label = typeof s.label === 'string' ? s.label : s.label.label;
            // Skip namespaced functions — accessed only via dot drill-down
            if ((s.detail === '(function)' || s.detail === '(udf function)') && label.includes('.')) return false;
            // Skip property keys — shown only after typing '.' on a bound variable
            if (s.detail === '(property key)') return false;
            // Skip namespaces — shown only after CALL keyword
            if (s.detail === '(namespace)') return false;
            return true;
        });

        // Sort priority by type, then alphabetically within each type
        const typePriority: Record<string, string> = {
            '(variable)': '0',
            '(keyword)': '1',
            '(namespace)': '2',
            '(label)': '3',
            '(relationship type)': '4',
            '(property key)': '5',
            '(function)': '6',
            '(udf function)': '6',
        };

        return filtered.map(s => {
            const prefix = typePriority[s.detail as string] ?? '9';
            const label = typeof s.label === 'string' ? s.label : s.label.label;
            return { ...s, sortText: `${prefix}_${label.toLowerCase()}` };
        });
    }, [getFullSuggestions]);

    const updateTokenizer = async (monacoI: Monaco, prefetchedSuggestions?: monaco.languages.CompletionItem[]) => {
        const sug = prefetchedSuggestions ?? await getFullSuggestions();
        cachedSuggestionsRef.current = sug;

        const functions = sug.filter(({ detail }) => detail === "(function)" || detail === "(udf function)");

        // Keep label/type names separate from namespace highlighting. Labels and
        // relationship types are already highlighted contextually via `:(name)`.
        // Coloring them as global namespaces causes values like `City` in
        // `{name: City}` to be highlighted as keywords.
        const labels = sug.filter(({ detail }) => detail === '(label)').map(({ label }) => label as string);
        // Bump a version when the known-label *set* changes so the schema-lint effect re-runs:
        // it reads schemaLabelsRef (a ref), which alone wouldn't re-lint a query the user
        // already typed before the schema finished loading. Compare order-insensitively, since
        // suggestion order from the server isn't guaranteed stable.
        const labelSetKey = (arr: string[]) => arr.slice().sort().join('\u0000');
        const labelsChanged = labelSetKey(labels) !== labelSetKey(schemaLabelsRef.current);
        schemaLabelsRef.current = labels;
        if (labelsChanged) setSchemaLabelsVersion(v => v + 1);
        const relTypes = sug.filter(({ detail }) => detail === '(relationship type)').map(({ label }) => label as string);

        // Collect UDF library names for namespace coloring
        const udfLibNames = udfList.map(([, libName]) => libName).filter(Boolean);

        const namespaces = new Set([
            ...udfLibNames,
            ...functions
                .filter(({ label }) => (label as string).includes("."))
                .map(({ label }) => {
                    const newNamespaces = (label as string).split(".");
                    newNamespaces.pop();
                    return newNamespaces;
                }).flat()
        ]);

        // Build bound variables rule from the ref
        const boundVarsArray = Array.from(boundVarsRef.current);
        const boundVarsRule: [RegExp, string][] = boundVarsArray.length > 0
            ? [[new RegExp(`\\b(${boundVarsArray.map(v => v.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})\\b`), "variable"]]
            : [];

        monacoI.languages.setMonarchTokensProvider(LANGUAGE_NAME, {
            tokenizer: {
                root: graphIdRef.current ? [
                    ...boundVarsRule,
                    // Namespaces (labels, rel-types, UDF libs): exact-case — these are
                    // case-sensitive identifiers in FalkorDB.
                    ...(namespaces.size > 0 ? [[new RegExp(`\\b(${Array.from(namespaces.keys()).map(escapeRegExp).join('|')})\\b`), "keyword"] as [RegExp, string]] : []),
                    // Keywords: explicit case-insensitive pattern (Cypher keywords are
                    // case-insensitive in FalkorDB; Monarch strips RegExp 'i' flags).
                    [new RegExp(`\\b(${KEYWORDS.map(toIgnoreCasePattern).join('|')})\\b`), "keyword"],
                    [
                        // Built-in function names: case-insensitive (FalkorDB allows
                        // length(), LENGTH(), Length() etc.).
                        // escapeRegExp runs first (to safely handle dots and parens in
                        // dotted names like vec.cosineDistance), then toIgnoreCasePattern
                        // converts only [a-zA-Z] characters — it never touches the
                        // resulting backslash-escape sequences, so the order is safe.
                        new RegExp(`\\b(${functions.map(({ label }) => {
                            const labelStr = (label as string).replace(/\(\)$/, '');
                            if (labelStr.includes(".")) {
                                const parts = labelStr.split(".");
                                return toIgnoreCasePattern(escapeRegExp(parts[parts.length - 1]));
                            }
                            return toIgnoreCasePattern(escapeRegExp(labelStr));
                        }).join('|')})\\b`),
                        "function"
                    ],
                    [/[A-Za-z_]\w*/, ''],
                    [/"([^"\\]|\\.)*"/, 'string'],
                    [/'([^'\\]|\\.)*'/, 'string'],
                    [/\d+/, 'number'],
                    [/:(\w+)/, 'type'],
                    [/\{/, { token: 'delimiter.curly', next: '@bracketCounting' }],
                    [/\[/, { token: 'delimiter.square', next: '@bracketCounting' }],
                    [/\(/, { token: 'delimiter.parenthesis', next: '@bracketCounting' }],
                ] : [
                    ...boundVarsRule,
                    [new RegExp(`\\b(${KEYWORDS.map(toIgnoreCasePattern).join('|')})\\b`), "keyword"],
                    [/[A-Za-z_]\w*/, ''],
                    [/"([^"\\]|\\.)*"/, 'string'],
                    [/'([^'\\]|\\.)*'/, 'string'],
                    [/\d+/, 'number'],
                    [/:(\w+)/, 'type'],
                    [/\{/, { token: 'delimiter.curly', next: '@bracketCounting' }],
                    [/\[/, { token: 'delimiter.square', next: '@bracketCounting' }],
                    [/\(/, { token: 'delimiter.parenthesis', next: '@bracketCounting' }],
                ],
                bracketCounting: [
                    [/\{/, 'delimiter.curly', '@bracketCounting'],
                    [/\}/, 'delimiter.curly', '@pop'],
                    [/\[/, 'delimiter.square', '@bracketCounting'],
                    [/\]/, 'delimiter.square', '@pop'],
                    [/\(/, 'delimiter.parenthesis', '@bracketCounting'],
                    [/\)/, 'delimiter.parenthesis', '@pop'],
                    { include: 'root' }
                ],
            },
        });
    };

    // The procedure fetch outlives the render that started it, and that render's
    // updateTokenizer would rebuild the schema from labels read before they loaded.
    const updateTokenizerRef = useRef<typeof updateTokenizer | null>(null);
    updateTokenizerRef.current = updateTokenizer;

    // Invalidate the suggestion cache and rebuild the tokenizer when the graph, its info, or UDFs change.
    useEffect(() => {
        cachedSuggestionsRef.current = [];
        if (monacoRef.current && graphIdRef.current) {
            updateTokenizer(monacoRef.current);
        }
    }, [graph.Id, graph.GraphInfo, udfList]);

    const cypherLanguageConfig: LanguageConfig = useMemo(() => ({
        monarchTokensProvider: DEFAULT_MONARCH_TOKENIZER,
        languageConfiguration: CYPHER_LANGUAGE_CONFIGURATION,
        triggerCharacters: ['.'],
        getSuggestions: async (
            monacoI: Monaco,
            context?: monaco.languages.CompletionContext,
            model?: monaco.editor.ITextModel,
            position?: monaco.Position,
        ) => {
            // Use the suggestion cache populated by updateTokenizer (on graph/UDF/variable change).
            // Falling back to a fresh fetch only if the cache is empty (e.g. graph not yet loaded).
            // We intentionally do NOT call updateTokenizer here — doing so on every keystroke
            // triggers setMonarchTokensProvider which re-tokenizes the model and flickers decorations.
            const fullSug = cachedSuggestionsRef.current.length > 0
                ? cachedSuggestionsRef.current
                : await getFullSuggestions();

            let hasDot = context?.triggerCharacter === '.';
            if (!hasDot && model && position) {
                const charBeforeCursor = model.getValueInRange({
                    startLineNumber: position.lineNumber,
                    startColumn: Math.max(1, position.column - 1),
                    endLineNumber: position.lineNumber,
                    endColumn: position.column,
                });
                hasDot = charBeforeCursor === '.';
            }

            // When in dot context, show property keys if the variable before '.' is bound
            // in a node (varName) or relationship [varName] pattern.
            // Otherwise show only namespaced functions matching the prefix.
            if (hasDot && model && position) {
                const allPropertyKeys = fullSug.filter(s => s.detail === '(property key)');

                // Extract the full dotted prefix before the cursor's trailing '.'.
                // e.g. "CALL db.idx." → captures "db.idx", "RETURN n." → captures "n"
                const linePrefix = model.getValueInRange({
                    startLineNumber: position.lineNumber,
                    startColumn: 1,
                    endLineNumber: position.lineNumber,
                    endColumn: position.column,
                });
                const varMatch = linePrefix.match(/([A-Za-z_]\w*(?:\.\w+)*)\.$/);
                if (!varMatch) return [];
                const fullPrefix = varMatch[1];
                // The root identifier (first segment) is used to check node/rel binding
                const varName = fullPrefix.split('.')[0];

                // Check if the variable is bound in a node or relationship pattern.
                const queryText = model.getValue();
                const escapedVar = varName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

                const nodePattern = new RegExp(`\\(\\s*${escapedVar}\\b`);
                const relPattern = new RegExp(`\\[\\s*${escapedVar}\\b`);

                const isBound = nodePattern.test(queryText) || relPattern.test(queryText);

                if (isBound) return allPropertyKeys.map(s => {
                    const keyLabel = typeof s.label === 'string' ? s.label : s.label.label;
                    return { ...s, filterText: '', sortText: `5_${keyLabel.toLowerCase()}`, range: new monaco.Range(position.lineNumber, position.column, position.lineNumber, position.column) };
                });

                // Not a node/relationship variable — build a recursive flat list for this namespace.
                // Rules:
                //   depth 1            : direct child (function or namespace) — always show
                //   depth 2, function  : namespace.function() — show the namespace only (drill-down),
                //                        skip full path (too shallow to warrant a shortcut)
                //   depth >= 2, other  : show immediate namespace + full relative path + any
                //                        intermediate namespaces (idx.fulltext for idx.fulltext.fn())
                const prefix = `${fullPrefix}.`;
                const resultItems: { remainder: string; isNamespace: boolean }[] = [];
                const seen = new Set<string>();

                const addItem = (remainder: string, isNamespace: boolean) => {
                    if (seen.has(remainder)) return;
                    seen.add(remainder);
                    resultItems.push({ remainder, isNamespace });
                };

                // A label or property key may contain a dot; it is not a namespace.
                fullSug.filter(s => !isGraphMetadata(s)).forEach(s => {
                    const rawLabel = (typeof s.label === 'string' ? s.label : s.label.label) as string;
                    // Case-insensitive: procedure/function namespaces are case-insensitive
                    // in FalkorDB (algo.SPpaths = ALGO.SPPATHS). Slice uses length so the
                    // remainder preserves the canonical casing from the suggestion list.
                    if (!rawLabel.toLowerCase().startsWith(prefix.toLowerCase())) return;
                    const remainder = rawLabel.slice(prefix.length);
                    const parts = remainder.split('.');
                    const depth = parts.length;
                    const isFunction = parts[depth - 1].includes('(');

                    if (depth === 1) {
                        // Direct child: show as function or namespace
                        addItem(remainder, !isFunction);
                    } else {
                        // Deeper: only expose the immediate first-level namespace for drill-down.
                        // Never show full paths (e.g. idx.fulltext.queryNodes()) at this level.
                        addItem(parts[0], true);
                    }
                });

                // Cursor is right after the dot — use this as the insert position so Monaco
                // knows completions replace nothing (pure insert). filterText matches the
                // label so Monaco can progressively narrow the list as the user types after
                // the dot (whether the suggestion list was opened by the dot trigger or by
                // Ctrl+Space). Labels here are already trimmed to local names (e.g.
                // "allGraphs()", not "db.allGraphs()"), so using the label as filterText
                // does not cause false negatives.
                const insertRange = new monaco.Range(
                    position.lineNumber, position.column,
                    position.lineNumber, position.column,
                );

                return resultItems.map(({ remainder, isNamespace }) => ({
                    insertText: isNamespace ? `${remainder}.` : remainder.replace(/\(\)$/, '(\${0})'),
                    insertTextRules: isNamespace ? undefined : monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet,
                    label: remainder,
                    filterText: remainder,
                    sortText: isNamespace ? `0_${remainder.toLowerCase()}` : `1_${remainder.toLowerCase()}`,
                    kind: isNamespace
                        ? monaco.languages.CompletionItemKind.Module
                        : monaco.languages.CompletionItemKind.Function,
                    detail: isNamespace ? '(namespace)' : '(function)',
                    command: isNamespace ? { id: 'editor.action.triggerSuggest', title: 'Re-trigger completions' } : undefined,
                    range: insertRange,
                }));
            }

            // CALL context: show namespaces when typing the top-level name (e.g. "CALL algo"),
            // or filter namespace items when typing a dotted path (e.g. "CALL algo.sp").
            // Dot-chaining after a trailing dot ("CALL db.") is handled by the hasDot branch above.
            if (model && position) {
                const linePrefix = model.getValueInRange({
                    startLineNumber: position.lineNumber,
                    startColumn: 1,
                    endLineNumber: position.lineNumber,
                    endColumn: position.column,
                });
                // Extend the regex to capture dotted paths so "CALL algo.sp" is handled here
                // instead of falling through to the general suggestions list.
                const callMatch = linePrefix.match(/\bCALL\s+((?:\w+\.)*\w*)$/i);
                if (callMatch) {
                    const typedPath = callMatch[1]; // e.g. 'algo.sp', 'algo', or ''
                    const dotIdx = typedPath.lastIndexOf('.');

                    if (dotIdx !== -1) {
                        // 'CALL namespace.partial' → show functions in that namespace,
                        // filtered case-insensitively against the partial text after the dot.
                        const namespacePart = typedPath.slice(0, dotIdx + 1); // 'algo.'
                        const partial = typedPath.slice(dotIdx + 1);           // 'sp'

                        const items = fullSug.filter(s => {
                            if (isGraphMetadata(s)) return false;
                            const lbl = typeof s.label === 'string' ? s.label : s.label.label;
                            if (!lbl.toLowerCase().startsWith(namespacePart.toLowerCase())) return false;
                            // Also require the remainder to start with the typed partial so
                            // Monaco never receives items it can fuzzy-match against garbage text.
                            const rem = lbl.slice(namespacePart.length).toLowerCase();
                            return rem.startsWith(partial.toLowerCase());
                        });

                        // incomplete: true tells Monaco to re-invoke the provider on every
                        // keystroke (including deletions) instead of caching and re-filtering
                        // the current list. Without this, deleting a character would keep the
                        // stale narrowed list and never re-add items that match the shorter partial.
                        if (items.length === 0) return { suggestions: [], incomplete: true };

                        return {
                          suggestions: items.map(s => {
                            const rawLabel = typeof s.label === 'string' ? s.label : s.label.label;
                            const remainder = rawLabel.slice(namespacePart.length); // e.g. 'SPpaths()'
                            const isNs = s.detail === '(namespace)';
                            return {
                                ...s,
                                label: remainder,
                                // filterText drives Monaco's client-side fuzzy filter.
                                // Use the remainder so 'sp' matches 'SPpaths()' case-insensitively.
                                filterText: remainder,
                                sortText: `0_${remainder.toLowerCase()}`,
                                insertText: isNs
                                    ? `${remainder}.`
                                    : remainder.replace(/\(\)$/, '(\${0})'),
                                insertTextRules: isNs
                                    ? undefined
                                    : monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet,
                                kind: isNs
                                    ? monaco.languages.CompletionItemKind.Module
                                    : monaco.languages.CompletionItemKind.Function,
                                detail: isNs ? '(namespace)' : s.detail,
                                range: new monaco.Range(
                                    position.lineNumber, position.column - partial.length,
                                    position.lineNumber, position.column,
                                ),
                            };
                          }),
                          incomplete: true,
                        };
                    }

                    // No dot yet ('CALL algo') → show namespace items only.
                    const typedPrefix = typedPath;
                    const namespaces = fullSug.filter(s => s.detail === '(namespace)');
                    return namespaces.map(s => {
                        const label = typeof s.label === 'string' ? s.label : s.label.label;
                        return {
                            ...s,
                            filterText: label,
                            range: new monaco.Range(
                                position.lineNumber, position.column - typedPrefix.length,
                                position.lineNumber, position.column,
                            ),
                        };
                    });
                }
            }

            // Default (non-dot, non-CALL) case.
            // Strip the placeholder (1,1)-(1,1) range from every item so that
            // EditorComponent's word-based fallback range is used instead.
            // The CALL and dot branches above already carry position-correct ranges
            // and are unaffected.
            const base = await getAllSuggestions(fullSug);
            // Grammar-aware completions from the engine (context-filtered keywords/
            // schema). Inert until the ANTLR grammar is generated; then merged in,
            // deduped by label so the existing rich list is never duplicated.
            const engineItems = (model && position)
                ? toCompletionItems(monacoI, engineRef.current.getCompletions(model.getValue(), position.lineNumber, position.column - 1))
                : [];
            const labelOf = (s: { label: string | monaco.languages.CompletionItemLabel }) => typeof s.label === 'string' ? s.label : s.label.label;
            const seenLabels = new Set(base.map(labelOf));
            const merged = [...base, ...engineItems.filter(s => !seenLabels.has(labelOf(s)))];
            return merged.map(({ range: _r, ...rest }) => rest);
        },
        // updateTokenizer intentionally excluded: getSuggestions no longer calls it.
    }), [getFullSuggestions, getAllSuggestions]);

    // Publish the language config to callers (e.g. QueryHistoryPanel) whenever it changes.
    useEffect(() => {
        onLanguageConfig?.(cypherLanguageConfig);
    }, [cypherLanguageConfig, onLanguageConfig]);

    const handleSubmit = async () => {
        if (!tabsReady) return;
        // Real-time grammar validation gates execution: invalid syntax never runs
        // (the backend therefore only ever sees runtime issues, not syntax errors).
        if (!isQueryValid) {
            const model = (maximize ? dialogEditorRef.current : editorRef.current)?.getModel();
            const message = (model ? getGrammarDiagnostics(model)[0]?.message : undefined) ?? "Syntax error";
            const query = historyQuery.query.trim();
            // Reuse the failed-run pipeline: prettified toast + "Fix with AI" button.
            reportClientError(query, message);
            toast({ title: "Syntax Error", description: message, variant: "destructive", query });
            return;
        }

        const query = historyQuery.query.trim();

        // The query parses, but we may already know the server will reject it.
        // Unlike a syntax error this does not disable Run — it only stops the
        // request here, where we can still offer the upload flow as the fix.
        if (checkPreflight(query)) return;

        runQuery(query);
    };

    const handleMonacoReady = (monacoI: Monaco) => {
        monacoRef.current = monacoI;
        // Pre-warm the tokenizer + suggestion cache immediately so highlights are
        // correct before the user opens autocomplete for the first time.
        updateTokenizer(monacoI);

        // Register the grammar quick-fix + "Fix with AI" provider once (module-guarded
        // internally). Serves every editor via the shared per-model registry.
        registerGrammarCodeActions(monacoI, LANGUAGE_NAME, () => aiFixRef.current);

        // Register the quick-fix (code action) provider exactly once.
        if (!codeActionProviderRef.current) {
            codeActionProviderRef.current = monacoI.languages.registerCodeActionProvider(LANGUAGE_NAME, {
                provideCodeActions: (model: monaco.editor.ITextModel, _range: monaco.Range, context: monaco.languages.CodeActionContext): monaco.languages.CodeActionList => {
                    const markers = context.markers.filter(m => m.source === 'cypher-diagnostics' || m.source === 'cypher-schema');
                    const edits = codeActionEditsForMarkers(
                        [...diagnosticsRef.current, ...schemaWarningsRef.current],
                        markers.map(m => ({
                            code: typeof m.code === 'string' ? m.code : (m.code?.value ?? ''),
                            startLineNumber: m.startLineNumber,
                            startColumn: m.startColumn,
                            endLineNumber: m.endLineNumber,
                            endColumn: m.endColumn,
                        }))
                    );
                    return {
                        actions: edits.map(edit => ({
                            title: edit.title,
                            kind: 'quickfix',
                            edit: {
                                edits: [{
                                    resource: model.uri,
                                    versionId: model.getVersionId(),
                                    textEdit: { range: edit.range, text: edit.newText },
                                }],
                            },
                        })),
                        dispose: () => { },
                    };
                },
            });
        }
    };

    const handleEditorDidMount = (e: monaco.editor.IStandaloneCodeEditor, onEscape?: () => void) => {
        // Real-time (on-input) grammar linting: enriches ANTLR errors into the same
        // prettified message + hint + quick-fix diagnostics the backend pipeline
        // produces, paints red squigglies, and toggles isQueryValid to gate Run.
        // Tied to the editor's lifetime so it disposes automatically.
        const lintDisposable = attachGrammarLinting(monaco, e, engineRef.current, setIsQueryValid);
        e.onDidDispose(() => lintDisposable.dispose());

        const updatePlaceholderVisibility = () => {
            const hasContent = !!e.getValue();
            if (placeholderRef.current) {
                placeholderRef.current.style.display = hasContent ? 'none' : 'block';
            }
        };

        e.onDidFocusEditorText(() => {
            if (placeholderRef.current) {
                placeholderRef.current.style.display = 'none';
            }

            // Rendered before the next key: the blurred editor shows newlines as spaces and
            // ignores edits, so typing in that gap would be lost.
            const blurredText = e.getValue();
            flushSync(() => setBlur(false));
            // A click places the caret after this, using its position in the one-line text.
            if (e.getValue() !== blurredText) {
                queueMicrotask(() => {
                    const end = e.getModel()?.getFullModelRange().getEndPosition();
                    if (end) e.setPosition(end);
                });
            }
        });

        e.onDidBlurEditorText(() => {
            updatePlaceholderVisibility();

            setBlur(true);
        });

        updatePlaceholderVisibility();

        const isFirstLine = e.createContextKey<boolean>('isFirstLine', true);
        const isLastLine = e.createContextKey<boolean>('isLastLine', true);

        const updateLineKeys = () => {
            const position = e.getPosition();
            if (position) {
                const lineCount = e.getModel()?.getLineCount() ?? 1;
                isFirstLine.set(position.lineNumber === 1);
                isLastLine.set(position.lineNumber === lineCount);
            }
        };

        // Update the context key value based on the cursor position
        e.onDidChangeCursorPosition(updateLineKeys);

        // Also update when content changes (e.g. setValue from history navigation)
        e.onDidChangeModelContent(updateLineKeys);

        // Escape: dismiss suggestions if visible (Monaco built-in), then run context action.
        // The precondition `!suggestWidgetVisible` ensures this only fires after suggestions
        // are already dismissed — so two Escape presses are needed when suggestions are open.
        registerUniversalEditorBindings(e);

        // eslint-disable-next-line no-bitwise
        e.addAction({
            id: 'escape-action',
            label: onEscape ? 'Close full-screen editor' : 'Blur editor',
            keybindings: [monaco.KeyCode.Escape],
            precondition: '!suggestWidgetVisible',
            run: () => {
                if (onEscape) {
                    onEscape();
                } else {
                    (document.activeElement as HTMLElement)?.blur();
                }
            },
        });

        const submitFromKeyboard = () => {
            // The last edit may not have rendered yet, and Run would then send the text before it.
            flushSync(renderPendingEdits);
            if (indicatorRef.current === "offline" || !queryRef.current || !graphNameRef.current || tutorialOpenRef.current) return;
            submitQuery.current?.click();
        };

        // An action for the same reason as Shift+Enter above.
        const runShortcut = e.addAction({
            id: 'run-shortcut',
            label: 'Run query',
            // eslint-disable-next-line no-bitwise
            keybindings: [monaco.KeyMod.CtrlCmd | monaco.KeyCode.Enter],
            run: submitFromKeyboard,
        });
        e.onDidDispose(() => runShortcut.dispose());

        // The compact bar uses Enter to submit and Up/Down to navigate history.
        // The fullscreen dialog editor (onEscape defined) should have standard
        // Monaco behaviour: Enter = newline, arrow keys = cursor movement.
        if (!onEscape) {
            e.addAction({
                id: 'submit',
                label: 'Submit Query',
                // eslint-disable-next-line no-bitwise
                keybindings: [monaco.KeyCode.Enter],
                contextMenuOrder: 1.5,
                run: submitFromKeyboard,
                precondition: '!suggestWidgetVisible',
            });

            e.addAction({
                id: 'history up',
                label: 'history up',
                keybindings: [monaco.KeyCode.UpArrow],
                contextMenuOrder: 1.5,
                run: async () => {
                    setHistoryQuery(prev => {
                        if (prev.queries.length === 0) return prev;

                        const counter = prev.counter > 1 ? prev.counter - 1 : (prev.counter === 0 ? prev.queries.length : 1);
                        if (counter === prev.counter) return prev;

                        const query = prev.queries[counter - 1].text;
                        return { ...prev, counter, query };
                    });
                },
                precondition: 'isFirstLine && !suggestWidgetVisible',
            });

            e.addAction({
                id: 'history down',
                label: 'history down',
                keybindings: [monaco.KeyCode.DownArrow],
                contextMenuOrder: 1.5,
                run: async () => {
                    setHistoryQuery(prev => {
                        if (prev.queries.length === 0) return prev;

                        const counter = prev.counter ? (prev.counter + 1 > prev.queries.length ? 0 : prev.counter + 1) : 0;
                        if (counter === prev.counter) return prev;

                        const query = counter ? prev.queries[counter - 1].text : prev.currentQuery.text;
                        return { ...prev, counter, query };
                    });
                },
                precondition: 'isLastLine && !suggestWidgetVisible',
            });
        }

    };

    const getLabel = () => {
        if (!tabsReady) return "Restoring graph tabs";
        if (!graphName) return "Select a graph first";
        if (!historyQuery.query) return "You need to type a query first";
        if (!isQueryValid) return "Fix the highlighted syntax errors to run";
        return "Press Enter to run the query";
    };

    return (
        <div data-testid="editor" style={{ height: editorHeight + 18 }} className="absolute w-full flex items-start gap-8 border border-border rounded-lg overflow-hidden bg-background p-2">
            <div className="h-full w-1 grow flex rounded-lg overflow-hidden">
                <div ref={containerRef} className="h-full relative grow w-1" data-value={historyQuery.query} data-testid="editorContainer">
                    <EditorComponent
                        className="SofiaSans"
                        editorKey={editorKey}
                        externalKey={historyQuery.revision}
                        height={editorHeight}
                        language={LANGUAGE_NAME}
                        languageConfig={cypherLanguageConfig}
                        options={{
                            lineNumbers: lineNumber > 1 ? "on" : "off",
                            readOnly: !tabsReady,
                        }}
                        value={blur ? historyQuery.query.replace(/\n/g, ' ') : historyQuery.query}
                        onChange={(val) => {
                            if (blur || !tabsReady) return;
                            const newVal = val || "";
                            // Compared with the latest state, not this render's props: two quick
                            // edits can arrive before a re-render, and the second must not be lost.
                            setHistoryQuery(prev => (prev.query === newVal ? prev : { ...withQuery(prev, newVal), fromEditor: true }));
                        }}
                        onMonacoReady={handleMonacoReady}
                        onMount={(e) => {
                            handleEditorDidMount(e);
                            disableCompactEditorShortcuts(e);
                            editorRef.current = e;
                            setEditorMountVersion(version => version + 1);
                        }}
                    />
                    <span ref={placeholderRef} className="w-full top-0 left-0 absolute pointer-events-none truncate SofiaSans">
                        {PLACEHOLDER}
                    </span>
                </div>
                <div style={{ height: LINE_HEIGHT }} className={cn("flex gap-2 items-center px-2", historyQuery.query ? "bg-background" : "bg-transparent")} data-testid="editorToolbar">
                    {isMobile ? (
                        <>
                            <DropdownMenu open={actionsOpen} onOpenChange={setActionsOpen}>
                                <DropdownMenuTrigger asChild>
                                    <Button data-testid="editorMore" title="Query actions">
                                        <MoreHorizontal size={20} />
                                    </Button>
                                </DropdownMenuTrigger>
                                {/* The actions have to be `DropdownMenuItem`s: an open menu swallows
                                    Tab, so anything it has not registered is unreachable by keyboard. */}
                                <DropdownMenuContent align="end" className="mobile:z-50 w-[80vw] max-w-[320px] bg-background p-1">
                                    {
                                        historyQuery.query &&
                                        <DropdownMenuItem
                                            data-testid="clearEditor"
                                            className="gap-3 rounded-lg px-3 py-2.5 text-sm cursor-pointer"
                                            onSelect={() => {
                                                clearQuery();
                                            }}
                                        >
                                            <X size={18} />
                                            <span>Clear</span>
                                        </DropdownMenuItem>
                                    }
                                    <DropdownMenuItem
                                        data-testid="editorMaximize"
                                        className="gap-3 rounded-lg px-3 py-2.5 text-sm cursor-pointer"
                                        onSelect={() => setMaximize(true)}
                                    >
                                        <Maximize2 size={18} />
                                        <span>Maximize</span>
                                    </DropdownMenuItem>
                                    <DropdownMenuItem
                                        data-testid="editorOptimize"
                                        className="gap-3 rounded-lg px-3 py-2.5 text-sm cursor-pointer"
                                        disabled={!historyQuery.query || !graphName || isQueryLoading || isOptimizing}
                                        onSelect={() => handleOptimize()}
                                    >
                                        <Sparkles size={18} />
                                        <span>{isOptimizing ? "Optimizing…" : "Optimize query"}</span>
                                    </DropdownMenuItem>
                                    {historyQuery.counter > 0 && (
                                        <div className="flex items-center gap-3 px-3 py-2.5 text-sm text-muted-foreground">
                                            <History size={18} className="shrink-0" />
                                            <span>History {historyQuery.queries.length - historyQuery.counter + 1}/{historyQuery.queries.length}</span>
                                        </div>
                                    )}
                                    <DropdownMenuSeparator />
                                    {/* Desktop reveals these on hover; a phone has nowhere else to read them. */}
                                    <div className="flex items-start gap-3 px-3 py-2 text-xs text-muted-foreground">
                                        <Info size={18} className="shrink-0" />
                                        <span>Run (Enter) · History (Arrow Up/Down) · New line (Shift + Enter)</span>
                                    </div>
                                </DropdownMenuContent>
                            </DropdownMenu>
                            <Button
                                className="py-0.5"
                                data-testid="editorRun"
                                ref={submitQuery}
                                indicator={indicator}
                                disabled={!tabsReady || !historyQuery.query || !graphName}
                                variant="Primary"
                                title={getLabel()}
                                onClick={handleSubmit}
                                isLoading={isQueryLoading}
                            >
                                <Play size={18} />
                            </Button>
                        </>
                    ) : (
                        <>
                            {historyQuery.counter > 0 && (
                                <Tooltip>
                                    <TooltipTrigger>
                                        <span className="text-xs text-muted-foreground whitespace-nowrap">
                                            [ {historyQuery.queries.length - historyQuery.counter + 1}/{historyQuery.queries.length} ]
                                        </span>
                                    </TooltipTrigger>
                                    <TooltipContent>
                                        Query History Index: {historyQuery.queries.length - historyQuery.counter + 1}
                                    </TooltipContent>
                                </Tooltip>
                            )}
                            {
                                historyQuery.query &&
                                <Button
                                    data-testid="clearEditor"
                                    title="Clear"
                                    onClick={() => {
                                        clearQuery();
                                        editorRef.current?.focus();
                                    }}
                                >
                                    <X />
                                </Button>
                            }
                            <Button
                                data-testid="editorMaximize"
                                title="Maximize"
                                onClick={() => setMaximize(true)}
                            >
                                <Maximize2 size={20} />
                            </Button>
                            <TooltipProvider>
                                <Tooltip>
                                    <TooltipTrigger asChild>
                                        <span className="flex items-center cursor-default" aria-label="Keyboard shortcuts" tabIndex={-1}>
                                            <Info />
                                        </span>
                                    </TooltipTrigger>
                                    <TooltipContent>
                                        {"Run (Enter) | History (Arrow Up/Down) | Insert new line (Shift + Enter)"}
                                    </TooltipContent>
                                </Tooltip>
                            </TooltipProvider>
                            <Button
                                className="text-xs py-0.5"
                                data-testid="editorOptimize"
                                indicator={indicator}
                                disabled={!historyQuery.query || !graphName || isQueryLoading}
                                variant="Secondary"
                                label="OPTIMIZE"
                                title="Analyze the query plan and suggest improvements without executing the query"
                                onClick={handleOptimize}
                                isLoading={isOptimizing}
                            >
                                <Sparkles size={16} />
                            </Button>
                            <Button
                                className="text-xs py-0.5"
                                data-testid="editorRun"
                                ref={submitQuery}
                                indicator={indicator}
                                disabled={!tabsReady || !historyQuery.query || !graphName}
                                variant="Primary"
                                label="RUN"
                                title={getLabel()}
                                onClick={handleSubmit}
                                isLoading={isQueryLoading}
                            />
                        </>
                    )}
                </div>
            </div>
            <Dialog open={tabsReady && maximize} onOpenChange={setMaximize}>
                <DialogContent hideClose className="w-full h-full mobile:w-screen mobile:max-w-none mobile:h-[100dvh] mobile:max-h-[100dvh] mobile:rounded-none mobile:p-2" onEscapeKeyDown={(e) => {
                    // When Monaco has focus, let it handle Escape (closes suggestions or blurs).
                    // Only allow the Dialog to handle Escape if Monaco is not focused.
                    if ((e.target as HTMLElement)?.closest?.('.monaco-editor')) e.preventDefault();
                }}>
                    <div className="relative w-full h-full">
                        <VisuallyHidden>
                            <DialogTitle />
                            <DialogDescription />
                        </VisuallyHidden>
                        {/* The controls float over the editor. On a phone that would
                            put the minimize button on top of the wrapped first line,
                            so there they join the run button on the bottom row. */}
                        <div className="z-10 absolute right-0 top-0 bottom-0 p-2 flex flex-col items-end justify-between pointer-events-none mobile:top-auto mobile:flex-row mobile:items-center mobile:gap-2">
                            <CloseDialog
                                data-testid="editorMinimize"
                                className="pointer-events-auto"
                            >
                                <Minimize2 size={20} />
                            </CloseDialog>
                            <div className="flex gap-2 items-center pointer-events-auto">
                                {
                                    historyQuery.query &&
                                    <Button
                                        data-testid="clearEditor"
                                        title="Clear"
                                        onClick={() => {
                                            clearQuery();
                                            dialogEditorRef.current?.focus();
                                        }}
                                    >
                                        <X />
                                    </Button>
                                }
                                <Button
                                    data-testid="editorOptimize"
                                    className="pointer-events-auto"
                                    indicator={indicator}
                                    disabled={!historyQuery.query || !graphName || isQueryLoading}
                                    variant="Secondary"
                                    title="Analyze the query plan and suggest improvements without executing the query"
                                    onClick={handleOptimize}
                                    isLoading={isOptimizing}
                                >
                                    <Sparkles size={18} />
                                </Button>
                                <CloseDialog
                                    data-testid="editorRun"
                                    className="pointer-events-auto py-2 px-8"
                                    indicator={indicator}
                                    disabled={!tabsReady || !historyQuery.query || !graphName}
                                    variant="Primary"
                                    label="RUN"
                                    title={getLabel()}
                                    onClick={handleSubmit}
                                    isLoading={isQueryLoading}
                                />
                            </div>
                        </div>
                        <EditorComponent
                            editorKey={editorKey}
                            externalKey={historyQuery.revision}
                            className="w-full h-full"
                            language={LANGUAGE_NAME}
                            languageConfig={cypherLanguageConfig}
                            options={{
                                readOnly: !tabsReady,
                                lineNumbersMinChars: 3,
                                fontSize: isMobile ? 16 : 25,
                                // A phone has no room to scroll sideways for the rest
                                // of a line, and none to spare for a minimap.
                                wordWrap: isMobile ? "on" : "off",
                                minimap: { enabled: !isMobile },
                                scrollbar: { vertical: 'auto', horizontal: 'auto' },
                                overviewRulerLanes: 3,
                                overviewRulerBorder: true,
                            }}
                            value={historyQuery.query}
                            onChange={(val) => {
                                if (!tabsReady) return;
                                setHistoryQuery(prev => ({ ...withQuery(prev, val || ""), fromEditor: true }));
                            }}
                            onMount={(e) => {
                                handleEditorDidMount(e, () => setMaximize(false));
                                /* eslint-disable no-bitwise */
                                // Enable find widget in the fullscreen editor (compact bar disables it).
                                e.addAction({
                                    id: 'open-find-dialog',
                                    label: 'Find',
                                    keybindings: [monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyF],
                                    run: (editor) => { editor.getAction('actions.find')?.run(); },
                                });
                                // Prevent the browser reload shortcuts from triggering a page reload
                                // inside the fullscreen editor. Users can press Escape first to exit.
                                e.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyR, () => { });
                                e.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyMod.Shift | monaco.KeyCode.KeyR, () => { });
                                /* eslint-enable no-bitwise */
                                dialogEditorRef.current = e;
                                setEditorMountVersion(version => version + 1);
                            }}
                        />
                    </div>
                </DialogContent>
            </Dialog>
            <AiOptimizeDialog
                open={optimizationOpen}
                pendingRequest={pendingOptimization}
                guidance={optimizationGuidance}
                onGuidanceChange={setOptimizationGuidance}
                result={optimizationResult}
                currentQuery={historyQuery.query}
                contextMatches={optimizationResult.status === "done"
                    && optimizationResult.context === optimizationContext
                    && optimizationResult.epoch === getConnectionEpoch()}
                onOpenChange={handleOptimizationOpenChange}
                onConfirm={confirmOptimization}
                onCancel={cancelOptimization}
                onUseQuery={useOptimizedQuery}
            />
        </div>
    );
}
