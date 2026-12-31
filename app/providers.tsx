"use client";

import { SessionProvider, useSession } from "next-auth/react";
import { ThemeProvider } from 'next-themes';
import { Dispatch, SetStateAction, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { fetchOptions, getDefaultQuery, getQueryWithLimit, getSSEGraphResult, prepareArg, securedFetch, setActiveConnectionIdGlobal, getActiveConnectionIdGlobal, getConnectionEpoch, supersedeGraphLists, getGraphListGeneration, isAbortError, Tab, getMemoryUsage, GraphRef, ConnectionType, ConnectionInfo, CustomizingRef, UDFEntry, UDFEntryWithCode, getMetaStats, getPropertyKeys, HistoryQuery, GraphData, Label, normalizeCaptionKeys, Relationship, Query, Data, MemoryValue, CanvasLayout, captureCanvasLayout, ToastFn } from "@/lib/utils";
import { serverEncrypt, serverDecrypt, looksServerEncrypted, isLegacyEncrypted, legacyDecrypt, clearLegacyEncryptionKey, ServerDecryptError } from "@/lib/server-encryption";
import { CHAT_API_KEYS_STORAGE_KEY, SELECTED_CHAT_API_KEY_ID_STORAGE_KEY, getSelectedChatApiKey, persistSelectedChatApiKeyId } from "@/lib/chat-api-key-storage";
import { getConnectionItem, setConnectionItem, removeConnectionItem, getConnectionPrefix, setConnectionPrefix, buildConnectionPrefix, clearConnectionPrefix, migrateToScopedStorage } from "@/lib/connection-storage";
import { createConnectionList, createConnectionMutationCoordinator, createConnectionSelector, createConnectionSwitchGate, createConnectionUpdateCoordinator } from "@/lib/connection-switch";
import { areGraphTabsReady, captureGraphSessionOwner, createConnectionGraphOwner, createConnectionGraphReadGate, createDiscoveryCoordinator, isCurrentConnectionSession, isCurrentDiscoveryCycle, isPinAwaitingCommit, pinDiscoveryConnection, requestDiscoveryRetry, shouldReleaseConnectionSwitchAfterGraphReset, shouldReuseBootstrapGraphList, shouldShowConnectionUpdateWait, shouldStartDiscovery, waitForCurrentConnectionUpdate, type DiscoveryPinOwner, type DiscoveryPinRecovery } from "@/lib/active-connection";
import { createConnectionAnswers } from "@/lib/connectionAnswers";
import { haveSettingsChanged } from "@/lib/settingsChanges";
import { parseConnectionType } from "@/lib/connectionInfo";
import { usePathname } from "next/navigation";
import useRouter, { AppRouterProvider } from "@/lib/useAppRouter";
import { settleQueryUpdate, withQuery } from "@/lib/editorEchoes";
import { syncRouteUrlParams } from "@/lib/useUrlParams";
import { useToast } from "@/components/ui/use-toast";
import { detectProviderFromApiKey, getProviderDisplayName, detectProviderFromModel } from "@/lib/ai-provider-utils";
import { LOCAL_PROVIDER_DEFAULT_ENDPOINTS, normalizeLocalProvider } from "@/lib/local-llm-utils";
import { setFunctionCandidates } from "@/lib/cypherSuggestions";
import { udfFunctionNames } from "@/lib/cypherLang";
import { computeEditorDiagnostics, type DiagnosticsResult } from "@/lib/cypherDiagnostics";
import { isAiFixSupported } from "@/lib/aiFix";
import { isTimeoutInitializationReady, timeoutInitializationKey } from "@/lib/timeoutInitialization";
import { type StubsResponse } from "@/lib/enterprise";
import { PanelImperativeHandle } from "react-resizable-panels";
import type { CanvasDimension, LayoutMode, ViewportState } from "@falkordb/canvas";
import type { QueryStatistics } from "falkordb";
import { ownsCanvasSession, renewMountedCanvasSessions } from "@/lib/canvasSession";
import LoginVerification from "./loginVerification";
import AiFixDialogs from "./components/AiFixDialogs";
import { Graph, GraphInfo } from "./api/graph/model";
import type { LanguageConfig } from "./components/EditorComponent";
import { GraphContext, HistoryQueryContext, IndicatorContext, QueryLoadingContext, BrowserSettingsContext, ForceGraphContext, TableViewContext, ConnectionContext, UDFContext, DiagnosticsContext, AiFixContext, CsvLoadContext, CypherLanguageContext, GraphTabsContext, type AiFixResult, SessionConnection, type ChatApiKey, type ChatModelSource, type LocalLlmProvider, type UDFFunctionSelection } from "./components/provider";
import GraphInfoProvider, { type GraphInfoPendingUpdates, type GraphInfoSync } from "./components/GraphInfoProvider";
import { GRAPH_OFFLOAD_VERSION_THRESHOLD, MEMORY_USAGE_VERSION_THRESHOLD } from "./utils";
import ProviderLayout from "./components/ProviderLayout";
import { DemoLoadOutcome } from "./components/Tutorial";
import { isValidMaxSavedMessages, MAX_SAVED_MESSAGES, MIN_SAVED_MESSAGES, parseMaxSavedMessages } from "@/lib/maxSavedMessages";
import useGraphTabs, { clampMaxTabs, DEFAULT_GRAPH_TABS, GraphTab, GraphTabMeta, SchemaViewMeta, normalizeDimension, normalizeDirection, normalizeLayout, parseSharedTab } from "@/lib/useGraphTabs";
import useIsMobile, { MOBILE_BREAKPOINT, useViewportResolved } from "@/lib/useIsMobile";
import { DEFAULT_GRAPH_SORT_ORDER, normalizeGraphSortOrder, type GraphSortOrder } from "@/lib/graphSortOrder";
import { DEFAULT_NODE_EXPANSION_LIMIT, parseStoredNodeExpansionLimit } from "@/lib/graphExpansion";
import { reconcilePendingQueryHistoryProfileUpdates, updateQueryHistoryProfile, type QueryHistoryProfileUpdate } from "./graph/queryHistoryProfile";
import { TUTORIAL_DEMO_GRAPH_TTL_REFRESH_EVERY, TUTORIAL_DEMO_GRAPH_TTL_SECONDS, TUTORIAL_DEMO_OWNERSHIP_KEY_PREFIX, completeTutorialDemoGraphSetup, getTutorialDemoReclaimableNames, isTutorialDemoGraphName, isTutorialDemoOwnerId, isTutorialDemoOwnershipExpired, isTutorialShowing, parseTutorialDemoOwnership, pickTutorialDemoGraphNames, queueTutorialDemoRecovery, refreshTutorialDemoGraphTtl, runTutorialDemoLoadOnce, waitForTutorialDemoLoad, TutorialDemoLoadPendingError, tutorialDemoOwnershipKey, type TutorialDemoOwnership } from "@/lib/tutorialDemoGraphs";

/**
 * A live snapshot of everything the graph view is showing.
 *
 * Held in memory (never serialized — it contains the `Graph` model and canvas
 * node positions) so a tab can be put back on screen exactly as the user left
 * it: same results, same layout, same viewport, no query, no re-simulation.
 */
type GraphSession = {
  graphName: string;
  graph: Graph;
  data: GraphData;
  /** Canvas structure plus settled node coordinates, so restoring skips the layout. */
  graphData: CanvasLayout | undefined;
  viewport: ViewportState | undefined;
  labels: Label[];
  relationships: Relationship[];
  view: Tab;
  query: string;
  currentQuery: Query;
  selectedParam: string;
  search: string;
  scrollPosition: number;
  nodesCount: number | undefined;
  edgesCount: number | undefined;
};

const defaultQueryHistory: HistoryQuery = {
  queries: [],
  query: "",
  revision: 0,
  currentQuery: {
    text: "",
    explain: [],
    profile: [],
    graphName: "",
    timestamp: 0,
    status: "Failed",
    elementsCount: 0,
    fav: false
  },
  counter: 0
};

const TUTORIAL_DEMO_OWNER_ID_SESSION_KEY = "tutorialDemoOwnerId";
const TUTORIAL_DEMO_OWNER_LOCK_PREFIX = "falkordb-browser:tutorialDemoOwner:";

type TutorialConnection = { cid: string | null; scope: string };
type TutorialActivation = { open: boolean; connectionGen: number; id: number };

const TUTORIAL_CONNECTION_POLL_MS = 100;
const TUTORIAL_CONNECTION_TIMEOUT_MS = 30_000;

function canLockTutorialDemoOwners(): boolean {
  return typeof navigator !== "undefined" && typeof navigator.locks?.request === "function";
}

function tutorialDemoOwnerLockName(ownerId: string): string {
  return `${TUTORIAL_DEMO_OWNER_LOCK_PREFIX}${ownerId}`;
}

// Claims the owner's Web Lock for the rest of this page's life without waiting.
function claimTutorialDemoOwnerLock(ownerId: string): Promise<boolean> {
  return new Promise<boolean>((resolve, reject) => {
    navigator.locks.request(tutorialDemoOwnerLockName(ownerId), { ifAvailable: true }, (lock) => {
      resolve(lock !== null);
      return lock ? new Promise<void>(() => { }) : undefined;
    }).catch(reject);
  });
}

// Runs `task` while holding the owner's Web Lock. Resolves to false without
// running it when another page holds the lock.
async function withTutorialDemoOwnerLock(ownerId: string, task: () => Promise<void>): Promise<boolean> {
  return navigator.locks.request(tutorialDemoOwnerLockName(ownerId), { ifAvailable: true }, async (lock) => {
    if (!lock) return false;
    await task();
    return true;
  });
}

let tutorialDemoOwnerIdPromise: Promise<string> | null = null;

// Each page owns a distinct ID. sessionStorage keeps it across reloads, but
// duplicated or opener-created tabs inherit a copy of sessionStorage, so the
// inherited ID is reused only when this page can claim it exclusively.
async function resolveTutorialDemoOwnerId(): Promise<string> {
  const existing = window.sessionStorage.getItem(TUTORIAL_DEMO_OWNER_ID_SESSION_KEY);
  const validExisting = existing && isTutorialDemoOwnerId(existing) ? existing : null;

  if (canLockTutorialDemoOwners()) {
    if (validExisting && await claimTutorialDemoOwnerLock(validExisting)) return validExisting;
    for (;;) {
      const ownerId = makeTutorialDemoGraphSuffix();
      if (await claimTutorialDemoOwnerLock(ownerId)) {
        window.sessionStorage.setItem(TUTORIAL_DEMO_OWNER_ID_SESSION_KEY, ownerId);
        return ownerId;
      }
    }
  }

  // Without Web Locks, only a reload is known to be the same tab.
  const navigation = window.performance?.getEntriesByType?.("navigation")[0] as PerformanceNavigationTiming | undefined;
  if (validExisting && navigation?.type === "reload") return validExisting;

  const ownerId = makeTutorialDemoGraphSuffix();
  window.sessionStorage.setItem(TUTORIAL_DEMO_OWNER_ID_SESSION_KEY, ownerId);
  return ownerId;
}

function getTutorialDemoOwnerId(): Promise<string> {
  if (!tutorialDemoOwnerIdPromise) {
    const pending = resolveTutorialDemoOwnerId();
    tutorialDemoOwnerIdPromise = pending;
    pending.catch(() => {
      if (tutorialDemoOwnerIdPromise === pending) tutorialDemoOwnerIdPromise = null;
    });
  }
  return tutorialDemoOwnerIdPromise;
}

function readTutorialDemoOwnership(scope: string, ownerId: string): TutorialDemoOwnership {
  if (!scope || getConnectionPrefix() !== scope) {
    throw new Error("Tutorial graph ownership cannot be read outside its connection scope");
  }

  const stored = getConnectionItem(tutorialDemoOwnershipKey(ownerId));
  if (!stored) return { scope, ownerId, names: [] };
  return parseTutorialDemoOwnership(stored, scope, ownerId);
}

function writeTutorialDemoOwnership(
  scope: string,
  ownerId: string,
  names: string[],
  lastActiveAt = Date.now(),
  pendingNames?: string[],
): void {
  const existing = pendingNames === undefined && getConnectionItem(tutorialDemoOwnershipKey(ownerId))
    ? readTutorialDemoOwnership(scope, ownerId)
    : undefined;
  const pending = pendingNames ?? existing?.pendingNames ?? [];
  if (
    !scope ||
    getConnectionPrefix() !== scope ||
    !isTutorialDemoOwnerId(ownerId) ||
    !names.every(isTutorialDemoGraphName) ||
    !pending.every(name => isTutorialDemoGraphName(name) && names.includes(name))
  ) {
    throw new Error("Tutorial graph ownership cannot be written outside its verified scope");
  }

  if (names.length === 0) {
    removeConnectionItem(tutorialDemoOwnershipKey(ownerId));
  } else {
    setConnectionItem(tutorialDemoOwnershipKey(ownerId), JSON.stringify({
      scope,
      ownerId,
      names: [...new Set(names)],
      pendingNames: [...new Set(pending)],
      lastActiveAt,
    }));
  }
}

function getOtherTutorialDemoOwnerIds(scope: string, currentOwnerId: string): string[] {
  if (!scope || getConnectionPrefix() !== scope) {
    throw new Error("Tutorial graph ownership cannot be scanned outside its connection scope");
  }

  const keyPrefix = `${scope}${TUTORIAL_DEMO_OWNERSHIP_KEY_PREFIX}`;
  const ownerIds: string[] = [];
  for (let index = 0; index < window.localStorage.length; index += 1) {
    const key = window.localStorage.key(index);
    if (!key?.startsWith(keyPrefix)) continue;

    const ownerId = key.slice(keyPrefix.length);
    if (isTutorialDemoOwnerId(ownerId) && ownerId !== currentOwnerId) ownerIds.push(ownerId);
  }

  return ownerIds;
}

function getRecordedTutorialDemoNames(scope: string, ownerId: string): Set<string> {
  const names = new Set(readTutorialDemoOwnership(scope, ownerId).names);
  for (const id of getOtherTutorialDemoOwnerIds(scope, ownerId)) {
    readTutorialDemoOwnership(scope, id).names.forEach(name => names.add(name));
  }
  return names;
}

class TutorialGraphVerificationError extends Error {}

function makeTutorialDemoGraphSuffix(): string {
  if (typeof window !== "undefined" && typeof window.crypto?.randomUUID === "function") {
    return window.crypto.randomUUID();
  }

  return `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

// Setup errors are surfaced once by the tutorial loader.
const silentToast = (() => { }) as ToastFn;

const CHAT_MODEL_SOURCE_STORAGE_KEY = "chatModelSource";
const LOCAL_LLM_PROVIDER_STORAGE_KEY = "localLlmProvider";
const LOCAL_LLM_ENDPOINT_STORAGE_KEY = "localLlmEndpoint";
// Shared instance so an unresolved stub probe hands consumers a stable array.
const NO_OFFLOADED_GRAPHS: string[] = [];

// The graph list waits on the stub probe, so this bounds how long a hung
// GRAPH.STUBS can hold the selector empty.
const STUBS_PROBE_TIMEOUT = 10000;
// The graph page's controls wait on the saved timeout, so this bounds how long
// a hung /api/graph/config can keep them locked; the default is used after it.
const TIMEOUT_CONFIG_DEADLINE = 5000;

const normalizeChatModelSource = (value: string | null | undefined): ChatModelSource =>
  value === "local" ? "local" : "api-key";

const normalizeLocalLlmEndpoint = (
  provider: LocalLlmProvider,
  endpoint: string | null | undefined
) => endpoint?.trim() || LOCAL_PROVIDER_DEFAULT_ENDPOINTS[provider];

const createChatApiKey = (key: string): ChatApiKey => {
  const provider = detectProviderFromApiKey(key);
  const providerName = provider === "unknown" ? "LLM" : getProviderDisplayName(provider);

  return {
    id: crypto.randomUUID(),
    label: `${providerName} key`,
    key,
    provider,
    createdAt: Date.now(),
  };
};

const parseChatApiKeys = (value: string): ChatApiKey[] => {
  // Migration and settings both save "unknown" when a key's provider cannot be inferred.
  const validProviders = new Set(["openai", "anthropic", "gemini", "ollama", "groq", "cohere", "xai", "unknown"]);
  const parsed = JSON.parse(value) as unknown;
  if (!Array.isArray(parsed)) return [];

  return parsed
    .filter((item): item is ChatApiKey => {
      if (!item || typeof item !== "object") return false;
      const candidate = item as Partial<ChatApiKey>;
      return typeof candidate.id === "string" &&
        typeof candidate.label === "string" &&
        typeof candidate.key === "string" &&
        typeof candidate.provider === "string" &&
        validProviders.has(candidate.provider);
    })
    .map(item => ({
      ...item,
      createdAt: typeof item.createdAt === "number" ? item.createdAt : Date.now(),
    }));
};

const loadSelectedChatApiKeyId = () =>
  getConnectionItem(SELECTED_CHAT_API_KEY_ID_STORAGE_KEY)
  || localStorage.getItem(SELECTED_CHAT_API_KEY_ID_STORAGE_KEY)
  || "";

/**
 * Validates and normalises a model identifier before it is persisted.
 * Only allows characters that appear in real model names (e.g. "gpt-4o",
 * "llama3.1:8b-instruct") and blocks common API-key prefixes, ensuring that
 * an accidentally-tainted value never reaches localStorage as a secret.
 * Returns an empty string for anything that does not look like a model name.
 */
const sanitizeModelName = (value: string): string => {
  const normalized = String(value ?? "").trim().slice(0, 128);
  if (!normalized) return "";
  // Block common secret-like prefixes
  if (/^(sk-|rk-|pk-|api[_-]?key)/i.test(normalized)) return "";
  // Allow only characters that appear in model identifiers
  return /^[a-zA-Z0-9._:\-/]+$/.test(normalized) ? normalized : "";
};

/**
 * Validates all values in a perSourceModels map through sanitizeModelName.
 */
const sanitizePerSourceModels = (value: unknown): Record<string, string> => {
  if (!value || typeof value !== "object") return {};
  const result: Record<string, string> = {};
  for (const [key, modelValue] of Object.entries(value as Record<string, unknown>)) {
    const safeModel = sanitizeModelName(String(modelValue ?? ""));
    if (safeModel) result[String(key)] = safeModel;
  }
  return result;
};

/**
 * Wraps application UI with authentication-aware providers, state, and layout for graph views.
 *
 * This component wires authentication/session handling, global UI and graph state, periodic status checks,
 * query execution helpers, and the nested context providers used throughout the app.
 *
 * @param children - The React node(s) to render inside the provider-managed layout (main content area).
 */
function ProvidersWithSession({ children, nonce }: { children: React.ReactNode; nonce?: string }) {
  const pathname = usePathname();
  const { toast } = useToast();
  const { status, data: sessionData, update: updateSession } = useSession();
  const sessionIdentityRef = useRef(sessionData?.user?.id);
  sessionIdentityRef.current = sessionData?.user?.id;
  const statusRef = useRef(status);
  statusRef.current = status;
  const captureGraphReadSessionOwner = useCallback(() => captureGraphSessionOwner(() => ({
    identity: sessionIdentityRef.current,
    status: statusRef.current,
  })), []);
  const router = useRouter();

  // Keep a stable ref for updateSession so effects that call it don't
  // re-trigger when the function identity changes on session refresh.
  const updateSessionRef = useRef(updateSession);
  useEffect(() => { updateSessionRef.current = updateSession; }, [updateSession]);
  const sessionConnectionIdRef = useRef(sessionData?.activeConnectionId);
  useEffect(() => {
    sessionConnectionIdRef.current = sessionData?.activeConnectionId;
  }, [sessionData?.activeConnectionId]);

  // Set connection prefix for scoped localStorage
  const [prefixReady, setPrefixReady] = useState(false);
  // Which connection the prefix above currently points at. The prefix follows
  // the session, which lags `activeConnectionId` through a switch, so anything
  // writing connection-scoped storage has to know whether the two agree yet.
  const [prefixConnectionId, setPrefixConnectionId] = useState<string | null>(null);
  const [activeConnectionId, setActiveConnectionId] = useState<string | null>(null);
  const activeConnectionIdRef = useRef(activeConnectionId);
  useLayoutEffect(() => { activeConnectionIdRef.current = activeConnectionId; }, [activeConnectionId]);
  const timeoutInitKey = timeoutInitializationKey(status, prefixReady, sessionData, prefixConnectionId, activeConnectionId);
  // Updated together with the module-level prefix, so async code can compare
  // the two without waiting for a render.
  const prefixConnectionIdRef = useRef<string | null>(null);

  useEffect(() => {
    if (status === "authenticated" && sessionData?.user) {
      setConnectionPrefix(sessionData.user.host, sessionData.user.port, sessionData.user.username || "default");
      prefixConnectionIdRef.current = sessionData.activeConnectionId ?? null;
      migrateToScopedStorage();
      setPrefixReady(true);
      setPrefixConnectionId(sessionData.activeConnectionId ?? null);
    } else if (status === "unauthenticated") {
      clearConnectionPrefix();
      prefixConnectionIdRef.current = null;
      setPrefixReady(false);
      setPrefixConnectionId(null);
    }
  }, [status, sessionData]);

  const panelRef = useRef<PanelImperativeHandle>(null);
  const canvasRef = useRef<GraphRef["current"]>(null);

  // One-shot latch for "this graph selection still needs its first load".
  // Armed only when the selection actually changes; disarmed by whoever loads
  // it. Keeping it a latch (instead of comparing graphName to graph.Id) is what
  // stops a /graph remount, a tab switch or a failed query from replaying it.
  const pendingAutoLoadRef = useRef<string | null>(null);
  const [graphInfoReload, setGraphInfoReload] = useState(0);
  // Read ?tab= straight off the location at render time. useSearchParams returns
  // "" during SSR, and the state→URL sync overwrites the param as soon as the
  // tab strip settles, so by the time the strip restores it would be our own value.
  const initialTabIdRef = useRef(
    typeof window !== "undefined"
      ? new URLSearchParams(window.location.search).get("tab") || ""
      : ""
  );
  // Captured at render for the same reason. It also has to outlive a detour
  // through /login: a signed-out visitor is redirected there and back
  // client-side, and the providers stay mounted the whole way.
  const initialShareRef = useRef(
    typeof window !== "undefined" ? parseSharedTab(window.location.search) : null
  );

  const [indicator, setIndicator] = useState<"online" | "offline">("online");
  const [historyQuery, setHistoryQueryState] = useState<HistoryQuery>(defaultQueryHistory);
  // Every write goes through settleQueryUpdate, so the editors learn of any outside replacement.
  const setHistoryQuery = useCallback<Dispatch<SetStateAction<HistoryQuery>>>((update) => {
    setHistoryQueryState(prev => settleQueryUpdate(prev, typeof update === "function" ? update(prev) : update));
  }, []);
  const [pendingQueryProfiles, setPendingQueryProfiles] = useState<QueryHistoryProfileUpdate[]>([]);
  const applyQueryHistoryProfile = useCallback((update: QueryHistoryProfileUpdate) => {
    setPendingQueryProfiles(prev => [...prev, update]);
    setHistoryQuery(prev => updateQueryHistoryProfile(
      prev,
      update.target,
      update.profile,
      update.connectionEpoch,
      getConnectionEpoch()
    ) ?? prev);
  }, [setHistoryQuery]);
  useEffect(() => {
    if (pendingQueryProfiles.length === 0) return;

    const connectionEpoch = getConnectionEpoch();
    const storedQueryHistory = getConnectionItem("query history");

    const { retained, persistedQueries, storageError } = reconcilePendingQueryHistoryProfileUpdates(
      historyQuery,
      pendingQueryProfiles,
      connectionEpoch,
      loadingOwnerRef.current !== null,
      setHistoryQuery,
      storedQueryHistory
    );
    if (storageError !== undefined) {
      console.error("Failed to parse query history while reconciling profiles", storageError);
    } else if (persistedQueries && storedQueryHistory !== null) {
      const serializedQueries = JSON.stringify(persistedQueries);
      if (serializedQueries !== storedQueryHistory) {
        setConnectionItem("query history", serializedQueries);
      }
    }
    setPendingQueryProfiles(pending => {
      const remaining = [...retained, ...pending.slice(pendingQueryProfiles.length)];
      return remaining.length === pending.length && remaining.every((update, index) => update === pending[index])
        ? pending
        : remaining;
    });
  }, [historyQuery, pendingQueryProfiles, setHistoryQuery]);
  const [selectedParam, setSelectedParam] = useState<string>("");
  const [runDefaultQuery, setRunDefaultQuery] = useState(false);
  const [graphNames, setGraphNames] = useState<string[] | undefined>(undefined);
  // Always-current ref so effects can validate graph names without re-running
  // on every graphNames mutation (prevents spurious URL→state rollbacks).
  const graphNamesRef = useRef<string[]>([]);
  // Set when the first list request fails: the selector shows no graphs, but
  // saved tabs must not be validated against that. Only a successfully fetched
  // list clears it — an optimistic edit (create/delete) does not confirm the rest.
  const [graphNamesUnknown, setGraphNamesUnknown] = useState(false);
  const markGraphNamesKnown = useCallback(() => setGraphNamesUnknown(false), []);
  const graphNamesKnown = graphNames !== undefined && !graphNamesUnknown;
  const graphNamesKnownRef = useRef(graphNamesKnown);
  useEffect(() => {
    graphNamesRef.current = graphNames ?? [];
    graphNamesKnownRef.current = graphNamesKnown;
  }, [graphNames, graphNamesKnown]);
  const [graphNamesLoaded, setGraphNamesLoaded] = useState(false);
  // Mirrored so callbacks can tell "the graph is gone" from "the list is not in
  // yet" without re-creating themselves. Written in an effect, not during
  // render, so an abandoned render cannot leak a value that never committed —
  // and, like graphNamesRef above, declared ahead of useGraphTabs so it is
  // up to date by the time the restore effect activates a tab.
  const graphNamesLoadedRef = useRef(graphNamesLoaded);
  useEffect(() => {
    graphNamesLoadedRef.current = graphNamesLoaded;
  }, [graphNamesLoaded]);
  // Written with every setGraphNamesLoaded call, so it already holds a value
  // that has not committed yet. Only the fetch effect's clear reads it: going by
  // the mirror above, a re-run landing between a refresh's publish and its
  // commit would wipe the list it just published while leaving it "loaded",
  // and restored tabs would then be held as if the list were unknown.
  const graphNamesPublishedRef = useRef(graphNamesLoaded);
  const [graph, setGraph] = useState<Graph>(Graph.empty());
  // graphRef always points to the current graph so setGraphInfo can mutate
  // graph.GraphInfo in-place without triggering a graph state change.
  const graphRef = useRef<Graph>(graph);
  graphRef.current = graph;
  // graphInfo / nodesCount / edgesCount state is owned by GraphInfoProvider so
  // that periodic info polls only re-render that isolated subtree, not the
  // whole providers tree.  We communicate with it via a stable ref of setters.
  const graphInfoPendingRef = useRef<GraphInfoPendingUpdates>({
    versionBumps: 0,
    hasNodesCount: false,
    nodesCount: undefined,
    hasEdgesCount: false,
    edgesCount: undefined,
  });
  const graphInfoSyncRef = useRef<GraphInfoSync>({
    bumpVersion: () => {
      graphInfoPendingRef.current.versionBumps += 1;
    },
    setNodesCount: n => {
      graphInfoPendingRef.current.nodesCount = n;
      graphInfoPendingRef.current.hasNodesCount = true;
    },
    setEdgesCount: e => {
      graphInfoPendingRef.current.edgesCount = e;
      graphInfoPendingRef.current.hasEdgesCount = true;
    },
  });

  const setGraphInfo = useCallback((gi: GraphInfo) => {
    // db.meta.stats() only reports named labels, so a GraphInfo built from it
    // has no bucket for unlabeled nodes. That "" ("Empty") label is derived
    // from the elements by Graph.createLabel, so carry it across — otherwise
    // every info poll wipes the Empty chip out of the graph info panel.
    const emptyLabel = graphRef.current.GraphInfo.Labels.get("");
    if (emptyLabel && !gi.Labels.has("")) gi.Labels.set("", emptyLabel);
    // Mutate graphRef.current.GraphInfo in-place — no graph state change, so
    // GraphContext consumers (canvas, toolbar, …) are not disturbed. graphRef
    // always points at the current graph (kept in sync on every render), so we
    // avoid a redundant setGraph call that would bail out anyway (same object).
    graphRef.current.GraphInfo = gi;
    // Bump the version counter in GraphInfoProvider so its consumers
    // re-render and read the fresh data from graph.GraphInfo.
    graphInfoSyncRef.current.bumpVersion();
  }, []);
  const [data, setData] = useState<GraphData>({ ...graph.Elements });
  const [graphData, setGraphData] = useState<CanvasLayout>();
  // Defaults until a tab is activated — like the rest of the working context,
  // the layout controls belong to the tab and are applied on entry.
  const [layout, setLayout] = useState<LayoutMode>('force');
  const [direction, setDirection] = useState(() => normalizeDirection('force', undefined));
  const [dimension, setDimension] = useState<CanvasDimension>('2d');
  const [animation, setAnimation] = useState(false);
  const [pinned, setPinned] = useState(false);
  const [dimmed, setDimmed] = useState(true);
  // Starts empty and is set by whoever activates a tab — the tab strip restores
  // after the graph list has loaded, so a stored name is validated before any
  // query runs (FalkorDB would silently create a graph that no longer exists).
  const [graphName, setGraphName] = useState<string>("");
  const [defaultQuery, setDefaultQuery] = useState("");
  const [timeout, setTimeout] = useState(0);
  const [timeoutLoadedKey, setTimeoutLoadedKey] = useState<string | null>(null);
  const timeoutLoaded = isTimeoutInitializationReady(timeoutInitKey, timeoutLoadedKey);
  const [limit, setLimit] = useState(0);
  const [lastLimit, setLastLimit] = useState(0);
  const [newLimit, setNewLimit] = useState(0);
  const [expansionLimit, setExpansionLimit] = useState(DEFAULT_NODE_EXPANSION_LIMIT);
  const [newExpansionLimit, setNewExpansionLimit] = useState(DEFAULT_NODE_EXPANSION_LIMIT);
  const [newTimeout, setNewTimeout] = useState(0);
  const [newRunDefaultQuery, setNewRunDefaultQuery] = useState(false);
  const [newDefaultQuery, setNewDefaultQuery] = useState("");
  const [refreshInterval, setRefreshInterval] = useState(10);
  const [newRefreshInterval, setNewRefreshInterval] = useState(0);
  const [maxTabs, setMaxTabs] = useState(DEFAULT_GRAPH_TABS);
  const [newMaxTabs, setNewMaxTabs] = useState(DEFAULT_GRAPH_TABS);
  const [graphsSortOrder, setGraphsSortOrder] = useState<GraphSortOrder>(DEFAULT_GRAPH_SORT_ORDER);
  const [newGraphsSortOrder, setNewGraphsSortOrder] = useState<GraphSortOrder>(DEFAULT_GRAPH_SORT_ORDER);
  const [currentTab, setCurrentTab] = useState<Tab>("Graph");
  const [newSecretKey, setNewSecretKey] = useState("");
  const [secretKey, setSecretKey] = useState("");
  const [newMaxSavedMessages, setNewMaxSavedMessages] = useState(0);
  const [maxSavedMessages, setMaxSavedMessages] = useState(0);
  const [chatApiKeys, setChatApiKeys] = useState<ChatApiKey[]>([]);
  const [selectedChatApiKeyId, setSelectedChatApiKeyId] = useState("");
  const [chatModelSource, setChatModelSource] = useState<ChatModelSource>("api-key");
  const [localLlmProvider, setLocalLlmProvider] = useState<LocalLlmProvider>("ollama");
  const [localLlmEndpoint, setLocalLlmEndpoint] = useState(LOCAL_PROVIDER_DEFAULT_ENDPOINTS.ollama);
  const [newChatModelSource, setNewChatModelSource] = useState<ChatModelSource>("api-key");
  const [newLocalLlmProvider, setNewLocalLlmProvider] = useState<LocalLlmProvider>("ollama");
  const [newLocalLlmEndpoint, setNewLocalLlmEndpoint] = useState(LOCAL_PROVIDER_DEFAULT_ENDPOINTS.ollama);
  const [isLoading, setIsLoading] = useState<boolean>(false);
  const [cooldownTicks, setCooldownTicks] = useState<number | undefined>(0);
  const [isQueryLoading, setIsQueryLoading] = useState(false);
  const [cypherLanguageConfig, setCypherLanguageConfig] = useState<LanguageConfig | null>(null);
  const [diagnostics, setDiagnostics] = useState<DiagnosticsResult | null>(null);
  const [model, setModel] = useState("");
  const [newModel, setNewModel] = useState("");
  const [perSourceModels, setPerSourceModels] = useState<Record<string, string>>({});
  const viewportResolved = useViewportResolved();
  const isMobile = useIsMobile();
  const [tutorialOpen, setTutorialOpen] = useState(false);
  // Bumped when the connection changes under an open tutorial: its samples,
  // steps and snapshots belong to the old server, so it restarts on the new one.
  const [tutorialConnectionGen, setTutorialConnectionGen] = useState(0);
  const tutorialActivationRef = useRef<TutorialActivation>({ open: tutorialOpen, connectionGen: tutorialConnectionGen, id: 0 });
  const tutorialSampleActivationRef = useRef<TutorialActivation | null>(null);
  // The activation whose Skip cleanup is running; a switch then must not restart it.
  const tutorialClosingActivationRef = useRef<TutorialActivation | null>(null);
  if (tutorialActivationRef.current.open !== tutorialOpen || tutorialActivationRef.current.connectionGen !== tutorialConnectionGen) {
    tutorialActivationRef.current = { open: tutorialOpen, connectionGen: tutorialConnectionGen, id: tutorialActivationRef.current.id + 1 };
  }
  // Set once the settings effect has decided whether the tour runs, so other
  // first-visit popups can wait for that answer instead of racing it.
  const [tutorialDecided, setTutorialDecided] = useState(false);
  const [userGraphsBeforeTutorial, setUserGraphsBeforeTutorial] = useState<string[]>();
  const [userGraphBeforeTutorial, setUserGraphBeforeTutorial] = useState<string>("");
  const [urlParamsBeforeTutorial, setUrlParamsBeforeTutorial] = useState<string>("");
  const demoGraphNamesRef = useRef<string[]>([]);
  const tutorialDemoLoadsRef = useRef(new Map<string, Promise<DemoLoadOutcome>>());
  const tutorialRecoveryLoadsRef = useRef(new Map<string, Promise<void>>());
  // The connection and storage scope the current tutorial's graphs were
  // created in, so cleanup deletes and records against that same pair.
  const tutorialConnectionRef = useRef<TutorialConnection | null>(null);

  // The tour points at desktop-only chrome, so narrowing past the breakpoint
  // while it is open has to close it rather than leave it over the mobile layout.
  useEffect(() => {
    if (isMobile) setTutorialOpen(false);
  }, [isMobile]);

  const [showMemoryUsage, setShowMemoryUsage] = useState(false);
  const [labels, setLabels] = useState<Label[]>([]);
  const [relationships, setRelationships] = useState<Relationship[]>([]);
  const [dbVersion, setDbVersion] = useState<string>("");
  const [supportsOffload, setSupportsOffload] = useState(false);
  const tutorialGraphCapabilitiesRef = useRef<{ connectionId: string | null; ready: boolean; failed: boolean; supportsOffload: boolean }>({
    connectionId: null,
    ready: false,
    failed: false,
    supportsOffload: false,
  });
  // Keyed by the connection the stubs were read from: a probe answer describes
  // one server only, so after a switch the previous server's stubs must read as
  // "unknown" rather than as this server's offloaded graphs.
  const [offloadStubs, setOffloadStubs] = useState<{ connectionId: string | null; names: string[] } | null>(null);
  const [ldapProbe, setLdapProbe] = useState<{ connectionId: string | null; usesLdap: boolean } | null>(null);
  const [connectionType, setConnectionType] = useState<ConnectionType>("Detecting");
  const [connectionInfo, setConnectionInfo] = useState<ConnectionInfo>({});
  const [additionalConnections, setAdditionalConnections] = useState<SessionConnection[]>([]);
  const [connectionListComplete, setConnectionListComplete] = useState(false);
  const [connectionList] = useState(() => createConnectionList<SessionConnection>((items, complete) => {
    setAdditionalConnections(items);
    setConnectionListComplete(complete);
  }));
  const tutorialRecoveryUser = sessionData?.user;
  // Keyed by the effective connection only: the same-connection null → id
  // discovery must not look like a new connection and replay recovery.
  const tutorialRecoveryKey = status !== "unauthenticated" && tutorialRecoveryUser && prefixReady
    && (activeConnectionId === null || prefixConnectionId === activeConnectionId)
    ? JSON.stringify([tutorialRecoveryUser.id, tutorialRecoveryUser.host, tutorialRecoveryUser.port, tutorialRecoveryUser.username, activeConnectionId ?? prefixConnectionId, getConnectionEpoch(), tutorialActivationRef.current.id])
    : null;
  const [tutorialRecoveredKey, setTutorialRecoveredKey] = useState<string | null>(null);
  const tutorialRecoveryReady = tutorialRecoveryKey !== null && tutorialRecoveredKey === tutorialRecoveryKey;
  const tutorialRecoveryReadyRef = useRef(tutorialRecoveryReady);
  tutorialRecoveryReadyRef.current = tutorialRecoveryReady;
  const [captionsKeys, setCaptionsKeys] = useState<[string, boolean][]>([]);
  const [newCaptionsKeys, setNewCaptionsKeys] = useState<[string, boolean][]>([]);
  const [newShowPropertyKeyPrefix, setNewShowPropertyKeyPrefix] = useState<boolean>(false);
  const [showPropertyKeyPrefix, setShowPropertyKeyPrefix] = useState<boolean>(false);
  const [newCypherOnly, setNewCypherOnly] = useState<boolean>(false);
  const [cypherOnly, setCypherOnly] = useState<boolean>(false);
  const [udfList, setUdfList] = useState<UDFEntry[]>([]);
  const [selectedUdf, setSelectedUdf] = useState<UDFEntryWithCode>();
  const [selectedUdfFunction, setSelectedUdfFunction] = useState<UDFFunctionSelection>();
  const [columnWidth, setColumnWidth] = useState<number>(25);
  const [rowHeight, setRowHeight] = useState<number>(40);
  const [newColumnWidth, setNewColumnWidth] = useState<number>(25);
  const [newRowHeight, setNewRowHeight] = useState<number>(40);
  const [newRowHeightExpandMultiple, setNewRowHeightExpandMultiple] = useState<number>(3);
  const [rowHeightExpandMultiple, setRowHeightExpandMultiple] = useState<number>(3);
  const [showUDF, setShowUDF] = useState<boolean>(true);
  const [maxItemsForSearch, setMaxItemsForSearch] = useState<number>(20);
  const [newMaxItemsForSearch, setNewMaxItemsForSearch] = useState<number>(20);
  const [expandFilter, setExpandFilter] = useState(true);
  const [chatOpen, setChatOpen] = useState(false);
  const [customizingLabel, setCustomizingLabel] = useState<CustomizingRef | null>(null);
  const sessionSyncedRef = useRef(false);
  const prevActiveConnectionIdRef = useRef<string | null>(null);
  const [graphConnectionOwner] = useState(createConnectionGraphOwner);
  const [graphReadGate] = useState(createConnectionGraphReadGate);
  const stubsSeqRef = useRef(0);
  const clearGraphOnUnpinRef = useRef(false);
  const [unpinVersion, setUnpinVersion] = useState(0);
  const sameConnectionBootstrapRef = useRef<{ id: string; epoch: number } | null>(null);
  const discoveryPinOwnerRef = useRef<DiscoveryPinOwner | null>(null);
  const pendingDiscoveryPinsRef = useRef(new Set<DiscoveryPinOwner>());
  const discoveryPinRecoveryRef = useRef<DiscoveryPinRecovery | null>(null);
  const discoveryAuthCycleRef = useRef(0);
  const discoveryIdentityRef = useRef<string | null>(null);
  const discoveryMountedRef = useRef(false);
  const discoveryAttemptRef = useRef<Promise<void> | null>(null);
  const discoveryAttemptedRef = useRef(false);
  const [discoveryCoordinator] = useState(createDiscoveryCoordinator);
  const [connectionUpdateCoordinator] = useState(createConnectionUpdateCoordinator);
  const [connectionMutationCoordinator] = useState(createConnectionMutationCoordinator);
  const [discoveryPending, setDiscoveryPending] = useState(false);
  const [discoveryFailed, setDiscoveryFailed] = useState(false);
  const [discoveryRetryVersion, setDiscoveryRetryVersion] = useState(0);
  const [waitingForPreviousUpdate, setWaitingForPreviousUpdate] = useState(false);
  const [connectionMutationPending, setConnectionMutationPending] = useState(false);

  useEffect(() => {
    discoveryMountedRef.current = true;
    return () => { discoveryMountedRef.current = false; };
  }, []);

  // ── Graph-operation ownership guards (see docs/design/idea-6-connection-epoch-pinning-plan.md) ──────────────────────
  // contextGen: "what connection + graph the UI represents" — bumped on a
  // connection-switch begin, a connection reset, and a graph-name change.
  const contextGenRef = useRef(0);
  // querySeq / optionsSeq: the newest query / newest graph-list refresh wins.
  const querySeqRef = useRef(0);
  const optionsSeqRef = useRef(0);
  const pendingGraphListRef = useRef<(() => boolean) | null>(null);
  const bootstrapGraphListRef = useRef<{ id: string; epoch: number; isCurrent: () => boolean } | null>(null);
  // loadingOwnerRef: the querySeq that currently owns the isQueryLoading spinner.
  const loadingOwnerRef = useRef<number | null>(null);
  // Connection-switch gate. `pendingSwitches` counts in-flight switches (graph ops
  // are rejected while > 0); `switchTicket` is monotonic so a completing switch
  // can tell whether it is still the latest (out-of-order completions are ignored).
  const [connectionSwitchGate] = useState(createConnectionSwitchGate);
  const switchOriginRef = useRef<string | null | undefined>(undefined);
  // Rendered mirror of the switch gate, for effects that must hold off
  // until a switch settles. The ref alone cannot wake them.
  const [switchPending, setSwitchPending] = useState(false);

  const bumpContextGen = useCallback(() => {
    contextGenRef.current += 1;
    // A superseded in-flight query can no longer own the spinner — release it so
    // it isn't left stuck; a fresh query re-claims it immediately.
    if (loadingOwnerRef.current !== null) {
      loadingOwnerRef.current = null;
      setIsQueryLoading(false);
    }
    return contextGenRef.current;
  }, []);

  // Returns a ticket for this switch. Every begin must be matched by exactly one
  // end (on success via the reset effect, on failure/supersession by the caller),
  // so the counter can never get stuck above 0.
  const beginConnectionSwitch = useCallback(() => {
    discoveryCoordinator.invalidate();
    connectionUpdateCoordinator.invalidate();
    if (connectionSwitchGate.pending === 0) switchOriginRef.current = getActiveConnectionIdGlobal();
    const ticket = connectionSwitchGate.begin();
    setSwitchPending(true);
    bumpContextGen();
    return ticket;
  }, [bumpContextGen, connectionUpdateCoordinator, connectionSwitchGate, discoveryCoordinator]);

  const endConnectionSwitch = useCallback((ticket: number) => {
    connectionSwitchGate.finish(ticket);
    setSwitchPending(connectionSwitchGate.pending > 0);
  }, [connectionSwitchGate]);

  // True if `ticket` is still the most recently started switch (so a stale,
  // out-of-order completion doesn't publish an older connection as active).
  const isLatestSwitch = useCallback((ticket: number) => {
    const identity = discoveryIdentityRef.current;
    return connectionSwitchGate.isLatest(ticket) && discoveryMountedRef.current && identity !== null
      && isCurrentConnectionSession(identity, sessionIdentityRef.current, statusRef.current);
  }, [connectionSwitchGate]);

  const connectionSelector = useMemo(() => createConnectionSelector({
    getActive: () => activeConnectionIdRef.current,
    begin: beginConnectionSwitch,
    finish: endConnectionSwitch,
    isLatest: isLatestSwitch,
    pin: setActiveConnectionIdGlobal,
    remember: id => {
      try {
        if (id === null) localStorage.removeItem("lastActiveConnectionId");
        else localStorage.setItem("lastActiveConnectionId", id);
      } catch (error) {
        console.error("Failed to remember the active connection:", error);
      }
    },
    publish: (id, removed) => {
      if (removed) {
        graphReadGate.block();
        bumpContextGen();
        supersedeGraphLists();
        stubsSeqRef.current += 1;
        clearGraphOnUnpinRef.current = true;
        setUnpinVersion(version => version + 1);
        setOffloadStubs(null);
      }
      activeConnectionIdRef.current = id;
      setActiveConnectionId(id);
      if (id !== null) {
        graphReadGate.release();
        sessionSyncedRef.current = true;
        setDiscoveryFailed(false);
      }
    },
    update: (id, ticket) => connectionUpdateCoordinator.select(
      id,
      { authCycle: discoveryAuthCycleRef.current, switchTicket: ticket, epoch: getConnectionEpoch() },
      updateSessionRef.current,
    ),
  }), [beginConnectionSwitch, endConnectionSwitch, isLatestSwitch, connectionUpdateCoordinator, graphReadGate, bumpContextGen]);

  const selectConnection = useCallback((id: string, rollbackTo?: string | null) => {
    if (!connectionList.isComplete()) {
      return Promise.reject(new Error("Connection list is not available"));
    }
    if (discoveryAttemptRef.current || connectionMutationCoordinator.pending) {
      return Promise.reject(new Error("A connection change is already in progress"));
    }
    return connectionSelector.select(id, rollbackTo);
  }, [connectionList, connectionSelector, connectionMutationCoordinator]);

  const runConnectionMutation = useCallback((mutate: (owner: {
    isCurrent: () => boolean;
    removeActive: (id: string) => boolean;
    select: (id: string, rollbackTo?: string | null) => Promise<boolean>;
  }) => Promise<void>) => {
    const identity = discoveryIdentityRef.current;
    const authCycle = discoveryAuthCycleRef.current;
    if (!connectionList.isComplete()) {
      return Promise.reject(new Error("Connection list is not available"));
    }
    if (!identity || discoveryAttemptRef.current || connectionSwitchGate.pending > 0 || connectionMutationCoordinator.pending) {
      return Promise.reject(new Error("A connection change is already in progress"));
    }
    const operation = connectionMutationCoordinator.run(isOwner => {
      const isCurrent = () => isOwner() && discoveryMountedRef.current
        && discoveryIdentityRef.current === identity && discoveryAuthCycleRef.current === authCycle
        && isCurrentConnectionSession(identity, sessionIdentityRef.current, statusRef.current);
      return mutate({
        isCurrent,
        removeActive: id => isCurrent() && connectionSelector.remove(id, sessionConnectionIdRef.current),
        select: (id, rollbackTo) => isCurrent()
          ? connectionSelector.select(id, rollbackTo)
          : Promise.reject(new Error("Connection session changed")),
      });
    });
    setConnectionMutationPending(true);
    const release = () => {
      if (!connectionMutationCoordinator.pending && discoveryMountedRef.current) setConnectionMutationPending(false);
    };
    void operation.then(release, release);
    return operation;
  }, [connectionList, connectionMutationCoordinator, connectionSelector, connectionSwitchGate]);

  const retryConnectionDiscovery = useCallback(() => {
    const identity = discoveryIdentityRef.current;
    if (!discoveryMountedRef.current || !identity
      || !isCurrentConnectionSession(identity, sessionIdentityRef.current, statusRef.current)
      || statusRef.current !== "authenticated"
      || !requestDiscoveryRetry(discoveryAttemptedRef, sessionSyncedRef.current,
        discoveryAttemptRef.current !== null, connectionSwitchGate.pending > 0 || connectionMutationCoordinator.pending)) return;
    setDiscoveryFailed(false);
    setDiscoveryRetryVersion(version => version + 1);
  }, [connectionMutationCoordinator, connectionSwitchGate]);

  const replayTutorial = useCallback(() => {
    if (isReadOnlyRef.current) {
      toast({
        title: "Tutorial unavailable",
        description: "The tutorial requires permission to create demo graphs.",
        variant: "destructive",
      });
      return;
    }
    router.push("/graph");
    localStorage.removeItem("tutorial");
    setTutorialOpen(true);
  }, [router, toast]);
  const [viewport, setViewport] = useState<ViewportState>();
  const [scrollPosition, setScrollPosition] = useState(0);
  const [search, setSearch] = useState("");
  const [expand, setExpand] = useState<Map<number, number>>(new Map());

  const dataHash = useMemo(() => JSON.stringify(graph.Data), [graph.Data]);

  const [draftsReady, setDraftsReady] = useState(false);
  // Derived while rendering, not in an effect, so it is never a render behind the drafts.
  // Drafts not copied from the saved settings yet are not the user's changes.
  const hasChanges = draftsReady && haveSettingsChanged({
    timeout: newTimeout,
    limit: newLimit,
    expansionLimit: newExpansionLimit,
    defaultQuery: newDefaultQuery,
    runDefaultQuery: newRunDefaultQuery,
    refreshInterval: newRefreshInterval,
    maxTabs: newMaxTabs,
    graphsSortOrder: newGraphsSortOrder,
    maxSavedMessages: newMaxSavedMessages,
    captionsKeys: newCaptionsKeys,
    showPropertyKeyPrefix: newShowPropertyKeyPrefix,
    cypherOnly: newCypherOnly,
    columnWidth: newColumnWidth,
    rowHeight: newRowHeight,
    rowHeightExpandMultiple: newRowHeightExpandMultiple,
    maxItemsForSearch: newMaxItemsForSearch,
    chatModelSource: newChatModelSource,
    localLlmProvider: newLocalLlmProvider,
    localLlmEndpoint: newLocalLlmEndpoint,
    model: newModel,
  }, {
    timeout,
    limit,
    expansionLimit,
    defaultQuery,
    runDefaultQuery,
    refreshInterval,
    maxTabs,
    graphsSortOrder,
    maxSavedMessages,
    captionsKeys,
    showPropertyKeyPrefix,
    cypherOnly,
    columnWidth,
    rowHeight,
    rowHeightExpandMultiple,
    maxItemsForSearch,
    chatModelSource,
    localLlmProvider,
    localLlmEndpoint,
    model,
  });

  const browserSettingsContext = useMemo(() => ({
    newSettings: {
      querySettings: {
        limitSettings: {
          newLimit,
          setNewLimit,
        },
        expansionLimitSettings: {
          newExpansionLimit,
          setNewExpansionLimit,
        },
        newTimeout,
        setNewTimeout,
        newRunDefaultQuery,
        setNewRunDefaultQuery,
        newDefaultQuery,
        setNewDefaultQuery,
      },
      userExperienceSettings: {
        captionKeysSettings: {
          newCaptionsKeys,
          setNewCaptionsKeys,
          newShowPropertyKeyPrefix,
          setNewShowPropertyKeyPrefix,
        },
        tableViewSettings: { newColumnWidth, setNewColumnWidth, newRowHeight, setNewRowHeight, newRowHeightExpandMultiple, setNewRowHeightExpandMultiple },
        newRefreshInterval,
        setNewRefreshInterval,
        newMaxTabs,
        setNewMaxTabs,
        newGraphsSortOrder,
        setNewGraphsSortOrder,
      },
      chatSettings: { newSecretKey, setNewSecretKey, newMaxSavedMessages, setNewMaxSavedMessages, newCypherOnly, setNewCypherOnly, newChatModelSource, setNewChatModelSource, newLocalLlmProvider, setNewLocalLlmProvider, newLocalLlmEndpoint, setNewLocalLlmEndpoint, newModel, setNewModel },
      graphInfo: { newMaxItemsForSearch, setNewMaxItemsForSearch },
    },
    settings: {
      querySettings: {
        limitSettings: { limit, setLimit, lastLimit, setLastLimit },
        expansionLimitSettings: { expansionLimit, setExpansionLimit },
        timeout,
        setTimeout,
        runDefaultQuery,
        setRunDefaultQuery,
        defaultQuery,
        setDefaultQuery,
      },
      userExperienceSettings: {
        refreshInterval,
        setRefreshInterval,
        maxTabs,
        setMaxTabs,
        graphsSortOrder,
        setGraphsSortOrder,
        captionKeysSettings: { captionsKeys, setCaptionsKeys, showPropertyKeyPrefix, setShowPropertyKeyPrefix },
        tableViewSettings: { columnWidth, setColumnWidth, rowHeight, setRowHeight, rowHeightExpandMultiple, setRowHeightExpandMultiple },
      },
      chatSettings: { secretKey, setSecretKey, chatApiKeys, setChatApiKeys, selectedChatApiKeyId, setSelectedChatApiKeyId, chatModelSource, setChatModelSource, localLlmProvider, setLocalLlmProvider, localLlmEndpoint, setLocalLlmEndpoint, model, setModel, maxSavedMessages, setMaxSavedMessages, cypherOnly, setCypherOnly, perSourceModels, setPerSourceModels },
      graphInfo: { showMemoryUsage, refreshInterval, setRefreshInterval, maxItemsForSearch, setMaxItemsForSearch },
    },
    hasChanges,
    draftsReady,
    setDraftsReady,
    replayTutorial,
    tutorialOpen,
    settingsLoaded: timeoutLoaded,
    saveSettings: () => {
      if (parseStoredNodeExpansionLimit(newExpansionLimit.toString()).invalid) {
        toast({
          title: "Invalid Input",
          description: "Please set Node Expansion Limit to a non-negative safe integer below 9007199254740991.",
          variant: "destructive",
        });
        return false;
      }
      if (!isValidMaxSavedMessages(newMaxSavedMessages)) {
        toast({
          title: "Invalid Input",
          description: `Please set 'Store latest interactions' between ${MIN_SAVED_MESSAGES} and ${MAX_SAVED_MESSAGES}.`,
          variant: "destructive",
        });
        return false;
      }

      // Save settings to local storage
      localStorage.setItem("runDefaultQuery", newRunDefaultQuery.toString());
      localStorage.setItem("timeout", newTimeout.toString());
      localStorage.setItem("defaultQuery", newDefaultQuery);
      localStorage.setItem("limit", newLimit.toString());
      localStorage.setItem("expansionLimit", newExpansionLimit.toString());
      localStorage.setItem("refreshInterval", newRefreshInterval.toString());
      localStorage.setItem("maxTabs", clampMaxTabs(newMaxTabs).toString());
      localStorage.setItem("graphsSortOrder", newGraphsSortOrder);
      localStorage.setItem("maxSavedMessages", newMaxSavedMessages.toString());
      localStorage.setItem("captionsKeys", JSON.stringify(newCaptionsKeys));
      localStorage.setItem("showPropertyKeyPrefix", newShowPropertyKeyPrefix.toString());
      localStorage.setItem("cypherOnly", newCypherOnly.toString());
      localStorage.setItem("columnWidth", newColumnWidth.toString());
      localStorage.setItem("rowHeight", newRowHeight.toString());
      localStorage.setItem("rowHeightExpandMultiple", newRowHeightExpandMultiple.toString());
      localStorage.setItem("maxItemsForSearch", newMaxItemsForSearch.toString());

      // Update context
      setRunDefaultQuery(newRunDefaultQuery);
      setDefaultQuery(newDefaultQuery);
      setTimeout(newTimeout);
      setLimit(newLimit);
      setLastLimit(limit);
      setExpansionLimit(newExpansionLimit);
      setRefreshInterval(newRefreshInterval);
      setMaxTabs(clampMaxTabs(newMaxTabs));
      setGraphsSortOrder(newGraphsSortOrder);
      setMaxSavedMessages(newMaxSavedMessages);
      setCaptionsKeys(newCaptionsKeys);
      setShowPropertyKeyPrefix(newShowPropertyKeyPrefix);
      setCypherOnly(newCypherOnly);
      setColumnWidth(newColumnWidth);
      setRowHeight(newRowHeight);
      setRowHeightExpandMultiple(newRowHeightExpandMultiple);
      setMaxItemsForSearch(newMaxItemsForSearch);
      // Apply LLM connection settings
      setChatModelSource(newChatModelSource);
      setLocalLlmProvider(newLocalLlmProvider);
      setLocalLlmEndpoint(newLocalLlmEndpoint);
      setModel(newModel);
      const sourceKey = newChatModelSource === "local" ? newLocalLlmProvider : "api-key";
      const next = sanitizePerSourceModels({ ...perSourceModels, [sourceKey]: sanitizeModelName(newModel) });
      setPerSourceModels(next);
      localStorage.setItem("perSourceModels", JSON.stringify(next));
      // chatModelSource and localLlmProvider are non-secret enum values
      localStorage.setItem(CHAT_MODEL_SOURCE_STORAGE_KEY, newChatModelSource === "local" ? "local" : "api-key");
      localStorage.setItem(LOCAL_LLM_PROVIDER_STORAGE_KEY, normalizeLocalProvider(newLocalLlmProvider));
      localStorage.setItem(LOCAL_LLM_ENDPOINT_STORAGE_KEY, normalizeLocalLlmEndpoint(newLocalLlmProvider, newLocalLlmEndpoint));
      localStorage.setItem("model", sanitizeModelName(newModel));
      // Show success toast
      toast({
        title: "Settings saved",
        description: "Your settings have been saved.",
      });
      return true;
    },
    resetSettings: () => {
      setNewRunDefaultQuery(runDefaultQuery);
      setNewDefaultQuery(defaultQuery);
      setNewTimeout(timeout);
      setNewLimit(limit);
      setNewExpansionLimit(expansionLimit);
      setNewSecretKey(secretKey);
      setNewRefreshInterval(refreshInterval);
      setNewMaxTabs(maxTabs);
      setNewGraphsSortOrder(graphsSortOrder);
      setNewMaxSavedMessages(maxSavedMessages);
      setNewCaptionsKeys(captionsKeys);
      setNewShowPropertyKeyPrefix(showPropertyKeyPrefix);
      setNewCypherOnly(cypherOnly);
      setNewColumnWidth(columnWidth);
      setNewRowHeight(rowHeight);
      setNewRowHeightExpandMultiple(rowHeightExpandMultiple);
      setNewMaxItemsForSearch(maxItemsForSearch);
      setNewChatModelSource(chatModelSource);
      setNewLocalLlmProvider(localLlmProvider);
      setNewLocalLlmEndpoint(localLlmEndpoint);
      setNewModel(model);
    }

  }), [defaultQuery, hasChanges, draftsReady, lastLimit, limit, expansionLimit, newExpansionLimit, model, newDefaultQuery, newLimit, newRefreshInterval, newRunDefaultQuery, newSecretKey, newTimeout, refreshInterval, maxTabs, newMaxTabs, graphsSortOrder, newGraphsSortOrder, runDefaultQuery, secretKey, chatApiKeys, selectedChatApiKeyId, chatModelSource, localLlmProvider, localLlmEndpoint, timeout, replayTutorial, tutorialOpen, timeoutLoaded, showMemoryUsage, newMaxSavedMessages, maxSavedMessages, newCaptionsKeys, captionsKeys, newShowPropertyKeyPrefix, showPropertyKeyPrefix, newCypherOnly, cypherOnly, newColumnWidth, columnWidth, newRowHeight, rowHeight, newRowHeightExpandMultiple, rowHeightExpandMultiple, newMaxItemsForSearch, maxItemsForSearch, toast, perSourceModels, newChatModelSource, newLocalLlmProvider, newLocalLlmEndpoint, newModel]);

  const historyQueryContext = useMemo(() => ({
    historyQuery,
    setHistoryQuery,
    applyQueryHistoryProfile,
  }), [historyQuery, setHistoryQuery, applyQueryHistoryProfile]);

  const indicatorContext = useMemo(() => ({
    indicator,
    setIndicator,
  }), [indicator]);

  const queryLoadingContext = useMemo(() => ({
    isQueryLoading,
    setIsQueryLoading,
  }), [isQueryLoading]);

  const diagnosticsContext = useMemo(() => ({
    diagnostics,
    setDiagnostics,
  }), [diagnostics]);

  // --- "Fix with AI" (Idea #3) -----------------------------------------------
  const [lastFailure, setLastFailure] = useState<{ query: string; errorMessage: string } | null>(null);
  // The editor text as of the last commit (runQuery sets it at once), so a run
  // that fails after an edit can tell its query is no longer the one shown.
  const editorQueryRef = useRef("");
  const [aiFixResult, setAiFixResult] = useState<AiFixResult>({ status: "idle" });
  const [pendingConsent, setPendingConsent] = useState<{ query: string; errorMessage: string; provider: ReturnType<typeof detectProviderFromModel> } | null>(null);
  const aiFixAbortRef = useRef<AbortController | null>(null);
  const aiFixOwnerRef = useRef<object>({});
  const aiFixResultOwnerRef = useRef<(() => boolean) | null>(null);
  const dismissAiFix = useCallback(() => {
    aiFixOwnerRef.current = {};
    aiFixAbortRef.current?.abort();
    aiFixAbortRef.current = null;
    aiFixResultOwnerRef.current = null;
    setPendingConsent(null);
    setAiFixResult({ status: "idle" });
  }, []);

  useLayoutEffect(() => {
    dismissAiFix();
    setLastFailure(null);
    return dismissAiFix;
  }, [graphName, activeConnectionId, pathname, model, chatModelSource, localLlmProvider, localLlmEndpoint, switchPending, dismissAiFix]);

  const resolvedChatKey = useMemo(
    () => (chatApiKeys.find(k => k.id === selectedChatApiKeyId)?.key) || secretKey,
    [chatApiKeys, selectedChatApiKeyId, secretKey]
  );
  const aiFixSupported = useMemo(
    () => isAiFixSupported({ model, key: resolvedChatKey, source: chatModelSource, localProvider: localLlmProvider }),
    [model, resolvedChatKey, chatModelSource, localLlmProvider]
  );

  const doAiFix = useCallback(async (query: string, errorMessage: string) => {
    dismissAiFix();
    const controller = new AbortController();
    aiFixAbortRef.current = controller;
    const owner = aiFixOwnerRef.current;
    const connId = getActiveConnectionIdGlobal();
    const epoch = getConnectionEpoch();
    const isCurrent = () => !controller.signal.aborted
      && aiFixOwnerRef.current === owner
      && getActiveConnectionIdGlobal() === connId
      && getConnectionEpoch() === epoch;
    aiFixResultOwnerRef.current = isCurrent;
    setAiFixResult({ status: "loading" });
    try {
      const headers = new Headers({ "Content-Type": "application/json" });
      if (connId) headers.set("X-Connection-Id", connId);
      const res = await fetch("/api/chat/fix", {
        method: "POST",
        headers,
        signal: controller.signal,
        body: JSON.stringify({
          query,
          errorMessage,
          graphName,
          model,
          key: chatModelSource === "local" ? "" : resolvedChatKey,
          modelSource: chatModelSource,
          localProvider: localLlmProvider,
          localEndpoint: localLlmEndpoint,
        }),
      });
      if (!isCurrent()) return;
      if (res.status === 401 && res.headers.get("X-Session-Invalid") === "1") {
        const { signOut } = await import("next-auth/react");
        if (!isCurrent()) return;
        await signOut({ callbackUrl: "/login" });
        if (!isCurrent()) return;
        setIndicator("offline");
        setAiFixResult({ status: "idle" });
        return;
      }
      const data = await res.json().catch(() => ({}));
      if (!isCurrent()) return;
      if (!res.ok) {
        setAiFixResult({ status: "error", error: data?.error || "Couldn't get a fix from the AI provider." });
        return;
      }
      setAiFixResult({ status: "done", explanation: data.explanation, correctedQuery: data.correctedQuery });
    } catch {
      if (!isCurrent()) return;
      setAiFixResult({ status: "error", error: "Couldn't reach the server. Please try again." });
    } finally {
      if (aiFixAbortRef.current === controller) aiFixAbortRef.current = null;
    }
  }, [graphName, model, chatModelSource, localLlmProvider, localLlmEndpoint, resolvedChatKey, dismissAiFix]);

  const requestAiFix = useCallback((query: string, errorMessage: string) => {
    dismissAiFix();
    if (chatModelSource === "api-key") {
      const provider = detectProviderFromModel(model);
      const consented = typeof window !== "undefined" && localStorage.getItem(`aiFixConsent-${provider}`) === "true";
      if (!consented) {
        // Capture the provider now so a later model change doesn't alter what the user
        // is consenting to (the dialog label, the localStorage key, and persistence).
        setPendingConsent({ query, errorMessage, provider });
        return;
      }
    }
    doAiFix(query, errorMessage);
  }, [chatModelSource, model, doAiFix, dismissAiFix]);

  const confirmConsent = useCallback((dontAskAgain: boolean) => {
    if (!pendingConsent) return;
    if (dontAskAgain && typeof window !== "undefined") {
      localStorage.setItem(`aiFixConsent-${pendingConsent.provider}`, "true");
    }
    const { query, errorMessage } = pendingConsent;
    setPendingConsent(null);
    doAiFix(query, errorMessage);
  }, [pendingConsent, doAiFix]);

  const aiFixContext = useMemo(() => ({
    aiFixSupported,
    lastFailure,
    result: aiFixResult,
    pendingConsentProvider: pendingConsent ? getProviderDisplayName(pendingConsent.provider) : null,
    requestAiFix,
    reportClientError: (query: string, errorMessage: string) => {
      // Populate lastFailure so the toast's AI-fix button targets this query,
      // without running it (grammar errors are blocked pre-execution).
      dismissAiFix();
      setLastFailure({ query, errorMessage });
    },
    confirmConsent,
    cancelConsent: () => setPendingConsent(null),
    dismissResult: dismissAiFix,
    insertCorrectedQuery: (q: string) => {
      if (!aiFixResultOwnerRef.current?.()) return;
      setHistoryQuery(prev => withQuery(prev, q));
      dismissAiFix();
    },
  }), [aiFixSupported, lastFailure, aiFixResult, pendingConsent, requestAiFix, confirmConsent, dismissAiFix]);

  // Refs so runQuery can always call the latest requestAiFix without being in its
  // dependency array (avoids recreating runQuery on every AI-state change).
  const requestAiFixRef = useRef(requestAiFix);
  requestAiFixRef.current = requestAiFix;
  // ---------------------------------------------------------------------------

  const forceGraphContext = useMemo(() => ({
    canvasRef,
    viewport,
    setViewport,
    data,
    setData,
    graphData,
    setGraphData,
    layout,
    setLayout,
    direction,
    setDirection,
    dimension,
    setDimension,
    animation,
    setAnimation,
    pinned,
    setPinned,
    dimmed,
    setDimmed,
  }), [canvasRef, viewport, data, graphData, layout, direction, dimension, animation, pinned, dimmed]);

  const tableViewContext = useMemo(() => ({
    scrollPosition,
    setScrollPosition,
    search,
    setSearch,
    expand,
    setExpand,
    dataHash
  }), [scrollPosition, search, expand, dataHash]);

  const isReadOnly = useMemo(() =>
    sessionData?.user?.role === "Read-Only" || (connectionType === "Sentinel" && connectionInfo.sentinelRole === "replica"),
    [sessionData?.user?.role, connectionInfo.sentinelRole, connectionType]
  );
  // Ref that always holds the latest isReadOnly value.
  // Callbacks read from the ref so they don't need isReadOnly in their
  // dependency arrays, which avoids cascading effect re-fires.
  const isReadOnlyRef = useRef(isReadOnly);
  isReadOnlyRef.current = isReadOnly;

  useEffect(() => {
    if (isReadOnly) setTutorialOpen(false);
  }, [isReadOnly]);

  // What this deployment can do with LOAD CSV. Assume file:// works until the
  // server says otherwise, so a failed lookup never blocks a runnable query.
  const [csvCapabilities, setCsvCapabilities] = useState({ fileUriSupported: true, uploadEnabled: false });
  const csvUploadOpenerRef = useRef<(() => void) | null>(null);
  const [csvUploadRegistered, setCsvUploadRegistered] = useState(false);

  // Deployment-wide, so this needs no connection scoping: nothing in the answer
  // changes when the active connection does. The route is session-guarded
  // though, so it has to wait for a session — this component outlives the login
  // redirect, and a 401 answered before sign-in would never be retried.
  useEffect(() => {
    if (status !== "authenticated") return undefined;

    let cancelled = false;

    fetch("/api/csv-temp/capabilities", { credentials: "same-origin" })
      .then((response) => (response.ok ? response.json() : null))
      .then((data) => {
        if (cancelled || !data) return;
        setCsvCapabilities({
          fileUriSupported: data.fileUriSupported !== false,
          uploadEnabled: data.uploadEnabled === true,
        });
      })
      .catch(() => undefined);

    return () => {
      cancelled = true;
    };
  }, [status]);

  const registerCsvUpload = useCallback((open: () => void) => {
    csvUploadOpenerRef.current = open;
    setCsvUploadRegistered(true);
    return () => {
      if (csvUploadOpenerRef.current !== open) return;
      csvUploadOpenerRef.current = null;
      setCsvUploadRegistered(false);
    };
  }, []);

  // The per-caller half of "can upload": the server has to allow it, the
  // connection has to be writable, a graph has to be selected, and the dialog
  // has to be mounted — offering the upload anywhere else would go nowhere.
  const csvLoadContext = useMemo(() => ({
    fileUriSupported: csvCapabilities.fileUriSupported,
    uploadEnabled: csvCapabilities.uploadEnabled && csvUploadRegistered && !isReadOnly && Boolean(graphName),
    openCsvUpload: () => csvUploadOpenerRef.current?.(),
    registerCsvUpload,
  }), [csvCapabilities, csvUploadRegistered, isReadOnly, graphName, registerCsvUpload]);

  const activeGraphNameRef = useRef(graphName);
  activeGraphNameRef.current = graphName;
  // Every probe already in flight was read before whatever is about to be
  // applied, so it must not land afterwards and undo it. The sequence is what
  // `isCurrent` checks, so bumping it discards all of them.
  const invalidateStubProbes = useCallback(() => { stubsSeqRef.current += 1; }, []);

  // GRAPH.STUBS lists the graphs offloaded from memory. It is registered by the
  // enterprise module only and needs a recent enough core, so the fetch is gated
  // on `supportsOffload`.
  const refreshOffloadedGraphs = useCallback(async (pinnedConnectionId?: string | null) => {
    if (!supportsOffload) return;
    const graphRead = graphReadGate.capture();
    if (graphRead === null) return;
    const tutorialActivationId = tutorialActivationRef.current.id;

    // `activeConnectionId` changes before the JWT catches up, so the request is
    // pinned to it by header the same way /api/DBVersion and /api/ldap are —
    // otherwise the stubs can describe the connection being switched away from.
    // Callers that are about to publish a graph list pass the connection THAT
    // list was read for, so a round trip cannot merge one connection's stubs
    // into another's list. A `null` pin is not a connection: it is the
    // bootstrap list, read with no header and resolved from the JWT, so the
    // probe has to resolve the same way rather than be pinned to nothing.
    const connectionId = pinnedConnectionId ?? getActiveConnectionIdGlobal();

    // Bail before claiming a sequence: a pinned probe whose connection has
    // already moved on would otherwise discard the probe made for the new one.
    if (getActiveConnectionIdGlobal() !== connectionId) return;

    // The epoch additionally catches A→B→A, where the id alone repeats. The
    // sequence orders probes WITHIN one connection: the list refresh, the
    // periodic effect and the selector all call this, so two can overlap and
    // the slower one must not resurrect the names the newer one dropped. It is
    // also what a confirmed delete/rename bumps to discard probes in flight.
    const epoch = getConnectionEpoch();
    const seq = (stubsSeqRef.current += 1);
    const isSessionOwnerCurrent = captureGraphReadSessionOwner();
    const isCurrent = () => getActiveConnectionIdGlobal() === connectionId
      && getConnectionEpoch() === epoch
      && isSessionOwnerCurrent()
      && graphReadGate.isCurrent(graphRead)
      && tutorialActivationRef.current.id === tutorialActivationId
      && stubsSeqRef.current === seq;

    try {
      const result = await fetch("/api/graph/stubs", {
        method: "GET",
        headers: connectionId ? { "X-Connection-Id": connectionId } : undefined,
        // The graph list waits on this probe so the offloaded graphs can be
        // merged into it in one step. That makes a hung enterprise endpoint a
        // blank selector, so the wait is bounded: timing out is handled like
        // any other failed probe, and the list goes out without the stubs.
        signal: AbortSignal.timeout(STUBS_PROBE_TIMEOUT),
      });

      if (!isCurrent()) return;

      // A failed probe says nothing about what is offloaded, so the last known
      // stubs are kept rather than published as "nothing is offloaded": that
      // would drop the graph out of the merged list and make the first-seen
      // history forget it, so it would come back stamped as brand new. They are
      // kept under this connection's id, so they can never surface on another.
      if (!result.ok) return;

      const { stubs } = (await result.json()) as StubsResponse;

      if (!isCurrent()) return;

      // Keep the same array when nothing changed, so the periodic refresh
      // doesn't re-render every consumer of the indicators.
      setOffloadStubs((prev) => (
        prev?.connectionId === connectionId
          && prev.names.length === stubs.length
          && prev.names.every((name, i) => name === stubs[i])
          ? prev
          : { connectionId, names: stubs }
      ));
    } catch {
      // Same as a failed response: a transient error is not an observation.
    }
  }, [supportsOffload, graphReadGate, captureGraphReadSessionOwner]);

  // A stub list describes one connection only, so anything read from another
  // one (including the render right after a switch) reads as "nothing known".
  const offloadedGraphs = useMemo(
    () => (offloadStubs !== null && offloadStubs.connectionId === activeConnectionId ? offloadStubs.names : NO_OFFLOADED_GRAPHS),
    [offloadStubs, activeConnectionId]
  );
  const offloadedGraphsRef = useRef(offloadedGraphs);
  offloadedGraphsRef.current = offloadedGraphs;

  // A confirmed graph list outranks the stubs: a graph deleted through the UI
  // stays in the last probe's answer until the next one, and the selector merges
  // the stubs back into the list — so without this the deleted graph reappears
  // and its first-seen timestamp survives to be reused by a graph recreated
  // under the same name.
  const pruneOffloadedGraphs = useCallback((confirmed: string[]) => {
    // A probe read before the delete would otherwise still satisfy `isCurrent`
    // and write the deleted name straight back in.
    invalidateStubProbes();

    // Stubs are kept under the connection they were read from, so a list
    // confirmed against another one says nothing about them — applying it would
    // empty the connection being switched away from and lose its indicators
    // (and its first-seen entries) on the way back.
    const connectionId = getActiveConnectionIdGlobal();

    setOffloadStubs((prev) => {
      if (prev === null || prev.connectionId !== connectionId) return prev;

      const names = prev.names.filter((name) => confirmed.includes(name));

      return names.length === prev.names.length ? prev : { ...prev, names };
    });
  }, [invalidateStubProbes]);

  // A renamed graph is still offloaded, but the probe that would say so is up to
  // a refresh interval away. Until then the old name is not in the published
  // list, so the selector would merge the stale stub back in beside the new one
  // and show the graph twice — the second one stamped as brand new.
  const renameOffloadedGraph = useCallback((from: string, to: string) => {
    // Same as the prune: a probe that read the old name must not land after the
    // rename and overwrite the mapping with it.
    invalidateStubProbes();

    const connectionId = getActiveConnectionIdGlobal();

    setOffloadStubs((prev) => {
      if (prev === null || prev.connectionId !== connectionId || !prev.names.includes(from)) return prev;

      return { ...prev, names: prev.names.map((name) => (name === from ? to : name)) };
    });
  }, [invalidateStubProbes]);

  // A graph list the server handed back for an explicit create/delete/rename is
  // confirmed, and outranks every refresh already in flight: one read before the
  // mutation would otherwise land after it and put the old names back, taking
  // the first-seen history with them. The generation is module-level because the
  // list has more than one publisher and the mutation does not always share a
  // component with the refresh it has to discard.
  const supersedeGraphRefreshes = useCallback(() => {
    supersedeGraphLists();
    invalidateStubProbes();
  }, [invalidateStubProbes]);

  // A probe answer only describes the connection it was made for; anything else
  // (including the render right after a switch) reads as unresolved.
  const usesLdap = ldapProbe !== null && ldapProbe.connectionId === activeConnectionId
    ? ldapProbe.usesLdap
    : null;

  const waitingForConnectionUpdate = shouldShowConnectionUpdateWait(
    status, connectionUpdateCoordinator.pending, waitingForPreviousUpdate,
    discoveryIdentityRef.current, sessionData?.user?.id,
  );
  const connectionContext = useMemo(() => ({
    connectionType,
    setConnectionType,
    connectionInfo,
    setConnectionInfo,
    dbVersion,
    setDbVersion,
    isReadOnly,
    supportsOffload,
    offloadedGraphs,
    refreshOffloadedGraphs,
    pruneOffloadedGraphs,
    renameOffloadedGraph,
    supersedeGraphRefreshes,
    usesLdap,
    additionalConnections,
    connectionListComplete,
    discoveryFailed,
    retryConnectionDiscovery,
    connectionRemovalMode: connectionList.removalMode,
    addConnection: connectionList.add,
    removeConnection: connectionList.remove,
    activeConnectionId,
    prefixConnectionId,
    graphReadGate,
    captureGraphSessionOwner: captureGraphReadSessionOwner,
    selectConnection,
    runConnectionMutation,
    switchPending: switchPending || discoveryPending || connectionMutationPending,
    waitingForConnectionUpdate,
  }), [connectionType, connectionInfo, dbVersion, isReadOnly, supportsOffload, offloadedGraphs, refreshOffloadedGraphs, pruneOffloadedGraphs, renameOffloadedGraph, supersedeGraphRefreshes, usesLdap, additionalConnections, connectionListComplete, discoveryFailed, retryConnectionDiscovery, activeConnectionId, prefixConnectionId, graphReadGate, captureGraphReadSessionOwner, connectionList, selectConnection, runConnectionMutation, switchPending, discoveryPending, connectionMutationPending, waitingForConnectionUpdate]);

  const udfContext = useMemo(() => ({
    udfList,
    setUdfList,
    selectedUdf,
    setSelectedUdf,
    selectedUdfFunction,
    setSelectedUdfFunction,
  }), [selectedUdf, selectedUdfFunction, udfList]);

  const cypherLanguageContext = useMemo(() => ({
    cypherLanguageConfig,
    setCypherLanguageConfig,
  }), [cypherLanguageConfig]);

  const fetchCount = useCallback(async (name?: string, options?: { signal?: AbortSignal; connectionId?: string | null; epoch?: number; isCurrent?: () => boolean }) => {
    const n = name || graphName;

    if (!n || statusRef.current === "unauthenticated") return;

    // Don't start a count while a connection switch is mid-flight — the global id
    // and React state may disagree, so this could query (and auto-create) the
    // old graph on the new connection.
    if (connectionSwitchGate.pending > 0) return;

    // Capture the connection this request targets. Prefer the caller's captured
    // epoch (the epoch when its poll/action began) so a switch between that start
    // and this call is caught; otherwise capture it now.
    const connectionId = options?.connectionId !== undefined ? options.connectionId : getActiveConnectionIdGlobal();
    const startEpoch = options?.epoch !== undefined ? options.epoch : getConnectionEpoch();

    // Already superseded: skip the request entirely so we never query a stale
    // graph against a switched connection (which could auto-create it).
    if (getConnectionEpoch() !== startEpoch) return;

    // Suppress the request's toast / indicator side effects if the connection is
    // switched while it is in flight — getSSEGraphResult fires them internally
    // before we can inspect the epoch, and not every caller passes an AbortSignal.
    const guardedToast = ((...args: Parameters<typeof toast>) => {
      if (getConnectionEpoch() === startEpoch) toast(...args);
    }) as typeof toast;
    const guardedSetIndicator = (indicator: "online" | "offline") => {
      if (getConnectionEpoch() === startEpoch) setIndicator(indicator);
    };

    try {
      const readOnlyParam = isReadOnlyRef.current ? '?readOnly=true' : '';
      const result = await getSSEGraphResult(`api/graph/${prepareArg(n)}/count${readOnlyParam}`, guardedToast, guardedSetIndicator, {
        signal: options?.signal,
        connectionId,
      }) as { nodes?: number; edges?: number };

      if (!result) return;

      // Discard if the graph name or the connection changed while in flight, or
      // the caller's operation was superseded (e.g. an older query on the same
      // graph whose count would otherwise overwrite a newer one).
      if (n !== activeGraphNameRef.current || getConnectionEpoch() !== startEpoch) return;
      if (options?.isCurrent && !options.isCurrent()) return;

      const { nodes, edges } = result;

      graphInfoSyncRef.current.setEdgesCount(edges);
      graphInfoSyncRef.current.setNodesCount(nodes);
    } catch (error) {
      if (isAbortError(error)) return;
      console.error(error);
    }
  }, [graphName, toast, connectionSwitchGate]);

  const handleCooldown = useCallback((ticks?: number) => {
    if (typeof window !== 'undefined') {
      setCooldownTicks(ticks);
    }
  }, []);

  const fetchInfo = useCallback(async (type: string, name: string, pin?: { connectionId?: string | null; epoch?: number; isCurrent?: () => boolean }) => {
    if (!name) return [];

    // Pin to the caller's connection (routing) and epoch (so a stale result is
    // dropped after a connection switch). `!== undefined` honours an explicit null.
    const cid = pin?.connectionId !== undefined ? pin.connectionId : getActiveConnectionIdGlobal();
    const startEpoch = pin?.epoch !== undefined ? pin.epoch : getConnectionEpoch();
    const superseded = () => getConnectionEpoch() !== startEpoch || (pin?.isCurrent ? !pin.isCurrent() : false);
    const gToast = pin?.isCurrent ? (((...a: Parameters<typeof toast>) => { if (!superseded()) toast(...a); }) as typeof toast) : toast;
    const gInd = pin?.isCurrent ? ((i: "online" | "offline") => { if (!superseded()) setIndicator(i); }) : setIndicator;

    if (type === "(property key)") {
      const keys = await getPropertyKeys(name, gToast, gInd, { connectionId: cid });
      return superseded() ? [] : keys;
    }

    const readOnlyParam = isReadOnlyRef.current ? '&readOnly=true' : '';
    const result = await securedFetch(`/api/graph/${prepareArg(name)}/info?type=${prepareArg(type)}${readOnlyParam}`, {
      method: "GET",
    }, gToast, gInd, cid);

    if (!result.ok || superseded()) return [];

    const bodyText = await result.text();
    if (superseded()) return [];
    let json: unknown;

    try {
      json = JSON.parse(bodyText);
    } catch (error) {
      console.error("Failed to parse graph info response", {
        error,
        responseUrl: result.url,
        contentType: result.headers.get("content-type"),
        preview: bodyText.slice(0, 200),
      });
      return [];
    }

    const data = (json as { result?: { data?: Array<{ info?: unknown }> } })?.result?.data;
    if (!Array.isArray(data)) return [];

    return data
      .map((entry) => (typeof entry?.info === "string" ? entry.info : undefined))
      .filter((value): value is string => typeof value === "string");
  }, [toast, setIndicator]);

  const fetchMetaStats = useCallback((name: string, options?: { signal?: AbortSignal; connectionId?: string | null; isCurrent?: () => boolean }) => {
    const isCurrent = options?.isCurrent;
    const gToast = isCurrent ? (((...a: Parameters<typeof toast>) => { if (isCurrent()) toast(...a); }) as typeof toast) : toast;
    const gInd = isCurrent ? ((i: "online" | "offline") => { if (isCurrent()) setIndicator(i); }) : setIndicator;
    return getMetaStats(name, gToast, gInd, isReadOnlyRef.current, { signal: options?.signal, connectionId: options?.connectionId });
  }, [toast, setIndicator]);

  const handelGetNewQueries = useCallback((newQuery: Query) => {
    const existing = historyQuery.queries.find(qu => qu.text === newQuery.text);
    const merged = existing ? { ...newQuery, fav: existing.fav, name: existing.name } : newQuery;
    return [...historyQuery.queries.filter(qu => qu.text !== newQuery.text), merged];
  }, [historyQuery.queries]);

  // useGraphTabs is set up after runQuery (its activation runs queries), so
  // runQuery reaches its `markRan` through a ref.
  const markTabRanRef = useRef<(graph: string) => void>(() => { });

  /**
   * @param options.readOnly Force GRAPH.RO_QUERY regardless of the user's role.
   * @param options.silent Rebuild a tab: keep the view, and swallow a failure (no toast, no diagnostics, no history entry).
   * @param options.allowTutorialCreation False for automatic loads that must not recreate tutorial samples.
   */
  const runQuery = useCallback(async (q: string, name?: string, options?: { readOnly?: boolean; silent?: boolean; allowTutorialCreation?: boolean }): Promise<void> => {
    const n = name || activeGraphNameRef.current;

    // Reject while a connection switch is mid-flight — its global id and React
    // state may still disagree, so starting here could hit the wrong DB.
    if (connectionSwitchGate.pending > 0) return;

    // Only a tab rebuild runs silently; anything else is the user's own run, so
    // a share link's tab no longer waits for one — if it ran on that tab's graph.
    if (!options?.silent) markTabRanRef.current(n);

    // This query *is* the load for that graph, so the automatic one must not
    // also fire (it would race this one and win, being newer).
    if (pendingAutoLoadRef.current === n) pendingAutoLoadRef.current = null;

    // Capture ownership once: this is the newest query for the current
    // connection + graph. `isCurrent()` gates every later apply so a switch, a
    // graph change, or a newer query discards this run's results.
    const seq = (querySeqRef.current += 1);
    const ctx = contextGenRef.current;
    const cid = getActiveConnectionIdGlobal();
    const epoch = getConnectionEpoch();
    const isCurrent = () => querySeqRef.current === seq && contextGenRef.current === ctx;
    loadingOwnerRef.current = seq;
    const guardedToast = ((...a: Parameters<typeof toast>) => { if (!options?.silent && isCurrent()) toast(...a); }) as typeof toast;
    const guardedSetIndicator = (i: "online" | "offline") => { if (isCurrent()) setIndicator(i); };

    let newQuery: Query = {
      elementsCount: 0,
      explain: [],
      graphName: n,
      profile: [],
      status: "Failed",
      text: q,
      timestamp: new Date().getTime(),
      fav: false
    };

    setIsQueryLoading(true);
    setDiagnostics(null);
    dismissAiFix();
    setLastFailure(null);

    editorQueryRef.current = q;
    setHistoryQuery(prev => ({
      ...prev,
      query: q,
      currentQuery: newQuery
    }));

    const [query, existingLimit] = getQueryWithLimit(q, limit);
    const readOnlyParam = isReadOnlyRef.current || options?.readOnly ? '&readOnly=true' : '';
    const url = `api/graph/${prepareArg(n)}?query=${prepareArg(query)}&timeout=${timeout}${readOnlyParam}`;
    try {
      const result = await getSSEGraphResult(url, guardedToast, guardedSetIndicator, {
        query: q,
        connectionId: cid,
        method: "POST",
        allowTutorialCreation: options?.allowTutorialCreation ?? !options?.silent,
      }) as { data: Data; stats: QueryStatistics };

      if (!result) throw new Error("Failed to execute query");
      if (!isCurrent()) return;

      const graphI = await Promise.all([
        fetchMetaStats(n, { connectionId: cid, isCurrent }),
        fetchInfo("(property key)", n, { connectionId: cid, epoch, isCurrent }),
      ]).then(async ([metaStats, newPropertyKeys]) => {
        const memoryUsage = showMemoryUsage ? await getMemoryUsage(n, guardedToast, guardedSetIndicator, cid) : new Map<string, MemoryValue>();
        const newLabels = metaStats?.[0] || [];
        const newRelationships = metaStats?.[1] || [];
        // Pin the GraphInfo's fallback metadata queries to this connection too.
        const gi = await GraphInfo.create(newPropertyKeys, newLabels, newRelationships, memoryUsage, guardedToast, guardedSetIndicator, cid);
        // gi is embedded in the graph via Graph.create below and also pushed to
        // GraphInfoContext through setGraphInfo(g.GraphInfo) after setGraph.
        return gi;
      }).catch((error) => {
        console.error("Failed to fetch graph info:", error);
        guardedToast({
          title: "Error",
          description: "Failed to fetch graph info",
          variant: "destructive",
        });
        return undefined;
      });

      if (!isCurrent()) return;

      const explain = await securedFetch(`api/graph/${prepareArg(n)}/explain?query=${prepareArg(query)}${readOnlyParam}`, {
        method: "GET"
      }, guardedToast, guardedSetIndicator, cid);

      if (!explain.ok) throw new Error("Failed to fetch explain plan");

      const explainJson = await explain.json();

      // Guard before Graph.create so its (now connection-pinned) metadata
      // fallbacks don't fire after a switch.
      if (!isCurrent()) return;

      const g = await Graph.create(n, result, showPropertyKeyPrefix, existingLimit, graphI);

      newQuery = {
        ...newQuery,
        elementsCount: g.getElements().length,
        explain: explainJson.result,
        graphName: n,
        stats: result.stats,
        status: "Success",
      };

      // Final ownership check before applying any state.
      if (!isCurrent()) return;

      setGraph(g);
      // graphRef only catches up on the next render, and setGraphInfo writes
      // through it — point it at the new graph now so the sync below lands on
      // g rather than on the graph being replaced.
      graphRef.current = g;
      // setGraph only updates GraphContext; the GraphInfo panel reads labels,
      // relationships and property keys from the separate GraphInfoContext, so
      // sync it here too — otherwise the panel shows stale info until the next
      // periodic refresh (up to refreshInterval seconds later).
      setGraphInfo(g.GraphInfo);
      setData({ ...g.Elements });
      fetchCount(n, { connectionId: cid, epoch, isCurrent });
      if (!tutorialOpen && !options?.silent) {
        setCurrentTab(g.getElements().length === 0 && g.Data.length !== 0 ? "Table" : "Graph");
      }
      setLastLimit(limit);

      const newQueries = handelGetNewQueries(newQuery);

      if (prefixReady) {
        setConnectionItem("query history", JSON.stringify(newQueries));
      }

      setHistoryQuery(prev => ({
        ...prev,
        queries: newQueries,
        currentQuery: newQuery,
        counter: 0
      }));
      setViewport(undefined);
      setGraphData(undefined);
      setSearch("");
      setScrollPosition(0);
      handleCooldown(-1);
    } catch (err) {
      // Discard a superseded failure so it can't overwrite the active graph's
      // diagnostics/history/URL after a switch or a newer query.
      if (!isCurrent()) return;

      if (options?.silent) {
        // Leave no trace of a run nobody asked for: drop the in-flight entry
        // that was staged before the request went out.
        setHistoryQuery(prev => ({ ...prev, currentQuery: defaultQueryHistory.currentQuery }));
      } else {
        // Errors from getSSEGraphResult are already surfaced via toast
        const errorMessage = (err as Error).message || "";
        // Edited while it ran: its markers and fix would land on the new text.
        if (editorQueryRef.current === q) {
          setDiagnostics(computeEditorDiagnostics(newQuery.text, errorMessage, query));
          setLastFailure({ query: newQuery.text, errorMessage });
        }

        // Save failed query to history with the error message
        newQuery = { ...newQuery, errorMessage };
        const failedQueries = handelGetNewQueries(newQuery);
        if (prefixReady) {
          setConnectionItem("query history", JSON.stringify(failedQueries));
        }
        setHistoryQuery(prev => ({
          ...prev,
          queries: failedQueries,
          currentQuery: newQuery,
          counter: 0
        }));
      }
    } finally {
      // Only the run that still owns the spinner may clear it — a newer query or
      // a switch/graph change may have taken (or released) ownership.
      if (loadingOwnerRef.current === seq) {
        loadingOwnerRef.current = null;
        setIsQueryLoading(false);
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [limit, timeout, fetchInfo, fetchMetaStats, fetchCount, setGraphInfo, handleCooldown, handelGetNewQueries, showMemoryUsage, captionsKeys, showPropertyKeyPrefix, tutorialOpen, prefixReady, dismissAiFix]);

  const graphNameRef = useRef(graphName);

  useEffect(() => {
    graphNameRef.current = graphName;
  }, [graphName]);

  const handleSetGraphName = useCallback((name: string, forceReset = false) => {
    if (graphNameRef.current === name && !forceReset) return;
    // A real selection change: arm the one-shot automatic load for it.
    pendingAutoLoadRef.current = name || null;
    // Make the new graph name authoritative immediately (both refs otherwise only
    // refresh at render) and supersede any in-flight op targeting the old graph.
    graphNameRef.current = name;
    activeGraphNameRef.current = name;
    bumpContextGen();
    // Clear stale state from the previous graph so old data doesn't linger.
    // The whole graph is replaced rather than only its GraphInfo: the label
    // chips, the canvas legend and the info panel all read off the graph
    // object, so an empty tab would otherwise keep showing the old labels.
    const emptyGraph = Graph.empty(name, showPropertyKeyPrefix, limit, GraphInfo.empty(toast, setIndicator));
    graphRef.current = emptyGraph;
    setGraphName(name);
    setSelectedParam("");
    setGraph(emptyGraph);
    graphInfoSyncRef.current.bumpVersion();
    graphInfoSyncRef.current.setNodesCount(undefined);
    graphInfoSyncRef.current.setEdgesCount(undefined);
    setData({ nodes: [], links: [] });
    setGraphData(undefined);
    setViewport(undefined);
    setSearch("");
    setScrollPosition(0);
    setDiagnostics(null);
    setHistoryQuery(h => ({ ...h, query: "", currentQuery: defaultQueryHistory.currentQuery }));
  }, [toast, setIndicator, bumpContextGen, showPropertyKeyPrefix, limit, connectionSwitchGate]);

  const graphContext = useMemo(() => ({
    graph,
    setGraph,
    graphName,
    handleSetGraphName,
    setGraphInfo,
    graphNames,
    graphNamesUnknown,
    markGraphNamesKnown,
    setGraphNames,
    labels,
    setLabels,
    relationships,
    setRelationships,
    currentTab,
    setCurrentTab,
    runQuery,
    fetchCount,
    handleCooldown,
    cooldownTicks,
    isLoading,
    setIsLoading,
    expand: expandFilter,
    setExpand: setExpandFilter,
    chatOpen,
    setChatOpen,
    selectedParam,
    setSelectedParam,
    pendingAutoLoadRef,
    graphInfoReload,
  }), [graph, graphName, handleSetGraphName, graphNames, graphNamesUnknown, markGraphNamesKnown, labels, relationships, currentTab, runQuery, fetchCount, handleCooldown, cooldownTicks, isLoading, expandFilter, chatOpen, selectedParam, graphInfoReload]);

  // Everything a tab needs to show its results again without querying. Mirrored
  // at render so `captureGraphSession` can read it without a dependency list.
  const sessionStateRef = useRef<GraphSession>(undefined!);
  sessionStateRef.current = {
    graphName,
    graph,
    data,
    graphData,
    viewport,
    labels,
    relationships,
    view: currentTab,
    query: historyQuery.query,
    currentQuery: historyQuery.currentQuery,
    selectedParam,
    search,
    scrollPosition,
    // GraphInfoProvider owns these but only exposes setters; the pending ref
    // keeps the last value pushed, so it doubles as a read-back mirror.
    nodesCount: graphInfoPendingRef.current.nodesCount,
    edgesCount: graphInfoPendingRef.current.edgesCount,
  };

  // Mirrored for the same reason: the layout controls are tab metadata, but
  // they are read at capture time rather than on every render.
  const layoutRef = useRef({ layout, direction, dimension, animation, pinned, dimmed, expand: expandFilter, chatOpen, customizingLabel });
  layoutRef.current = { layout, direction, dimension, animation, pinned, dimmed, expand: expandFilter, chatOpen, customizingLabel };

  // The graph info panel is imperative and only mounted on /graph, so its open
  // state is remembered here for captures that happen once it is gone. It is
  // one physical panel shared by both views, but each view remembers its own
  // state — sampling writes to whichever view is on screen.
  const panelOpenRef = useRef({ graph: true, schema: true });

  // The schema view is unmounted whenever the Schema tab is not the active one,
  // so it cannot be sampled at capture time the way the graph canvas is. It
  // pushes its own metadata here instead, and this mirror is what gets written
  // into the tab — seeded from the tab on activation so a capture taken before
  // the view mounts does not carry the previous tab's state over.
  const schemaMetaRef = useRef<SchemaViewMeta>({});
  const activeCanvasTabRef = useRef("");
  // The schema view's layout and direction are also mirrored in state, so the
  // address bar follows them. The rest of its metadata changes on every pan
  // and stays in the ref; bailing out on equal values keeps this quiet.
  const [schemaLayout, setSchemaLayout] = useState<Pick<SchemaViewMeta, "layout" | "direction">>({});
  const mirrorSchemaLayout = useCallback(({ layout: l, direction: d }: SchemaViewMeta) => {
    setSchemaLayout(prev => (prev.layout === l && prev.direction === d ? prev : { layout: l, direction: d }));
  }, []);
  const setSchemaMeta = useCallback((meta: SchemaViewMeta) => {
    schemaMetaRef.current = meta;
    mirrorSchemaLayout(meta);
  }, [mirrorSchemaLayout]);

  const captureGraphSession = useCallback((): GraphSession => {
    const state = sessionStateRef.current;
    const canvas = canvasRef.current;
    // While the canvas is mounted it owns the authoritative node positions and
    // zoom; capturing them is what lets a return skip the layout entirely.
    // Off /graph the canvas is unmounted and ForceGraph's own unmount handler
    // has already pushed the last snapshot into state, so fall back to that.
    const ownsCanvas = canvas && ownsCanvasSession(canvas, {
      graph: state.graph, data: state.data, tabId: activeCanvasTabRef.current,
      epoch: getConnectionEpoch(), restore: state.graphData,
    });
    const layout = ownsCanvas ? captureCanvasLayout(canvas) : undefined;

    return {
      ...state,
      graphData: layout ?? state.graphData,
      viewport: layout && canvas ? canvas.getViewport() : state.viewport,
    };
  }, [canvasRef]);

  // The serializable half of the same snapshot: enough to rebuild the tab by
  // re-running its query, so it is safe to write to localStorage.
  const captureTabMeta = useCallback((): GraphTabMeta => {
    const state = sessionStateRef.current;
    const canvas = canvasRef.current;
    // An empty canvas reports whatever zoom it happens to sit at, which would
    // overwrite a good viewport with a meaningless one.
    const hasNodes = canvas && ownsCanvasSession(canvas, {
      graph: state.graph, data: state.data, tabId: activeCanvasTabRef.current,
      epoch: getConnectionEpoch(), restore: state.graphData,
    }) && canvas.getGraphData().nodes.length > 0;
    const panelView = state.view === "Schema" ? "schema" : "graph";
    if (panelRef.current) panelOpenRef.current[panelView] = !panelRef.current.isCollapsed();

    return {
      graph: {
        viewport: hasNodes ? canvas!.getViewport() : state.viewport,
        selected: state.selectedParam || undefined,
        layout: layoutRef.current.layout,
        direction: layoutRef.current.direction,
        dimension: layoutRef.current.dimension,
        animation: layoutRef.current.animation,
        pinned: layoutRef.current.pinned,
        dimmed: layoutRef.current.dimmed,
        expand: layoutRef.current.expand,
        panelOpen: panelOpenRef.current.graph,
        customizing: layoutRef.current.customizingLabel ?? undefined,
      },
      schema: { ...schemaMetaRef.current, panelOpen: panelOpenRef.current.schema },
      chatOpen: layoutRef.current.chatOpen,
    };
  }, [canvasRef]);

  // Puts a captured session back on screen. Nothing here queries: the results,
  // the canvas positions and the viewport all come from the snapshot, so the
  // canvas restores instead of re-running the simulation.
  const restoreGraphSession = useCallback((session: GraphSession) => {
    // Make the restored graph authoritative immediately and supersede anything
    // still in flight for the outgoing one.
    graphNameRef.current = session.graphName;
    activeGraphNameRef.current = session.graphName;
    graphRef.current = session.graph;
    bumpContextGen();
    // The data is already here — nothing may auto-load it.
    pendingAutoLoadRef.current = null;

    setGraphName(session.graphName);
    setGraph(session.graph);
    // GraphInfo travels inside the graph; nudge its consumers to re-read it.
    graphInfoSyncRef.current.bumpVersion();
    graphInfoSyncRef.current.setNodesCount(session.nodesCount);
    graphInfoSyncRef.current.setEdgesCount(session.edgesCount);
    setData({ ...session.graph.Elements });
    setGraphData(session.graphData);
    setViewport(session.viewport);
    setLabels([...session.graph.Labels]);
    setRelationships([...session.graph.Relationships]);
    setCurrentTab(session.view);
    setSelectedParam(session.selectedParam);
    setSearch(session.search);
    setScrollPosition(session.scrollPosition);
    setDiagnostics(null);
    setHistoryQuery(h => ({ ...h, query: session.query, currentQuery: session.currentQuery }));
  }, [bumpContextGen]);

  // Guards the async half of a rebuild: a query that lands after the user has
  // moved on must not paint its viewport over whatever tab is active now.
  const activationSeqRef = useRef(0);

  // With a session in memory we put the previous results straight back — no
  // query, no re-simulation. Without one (a brand-new tab, or one read back from
  // storage after a reload) the context is rebuilt from the tab's serializable
  // fields: re-run its query, then restore its selection and viewport.
  const handleActivateTab = useCallback((tab: GraphTab, session?: GraphSession) => {
    const seq = (activationSeqRef.current += 1);
    const meta = tab.graph ?? {};

    // The schema view reads this when it mounts, and writes back to it as the
    // user works — so hand it the incoming tab's state before it does either.
    schemaMetaRef.current = tab.schema ?? {};
    mirrorSchemaLayout(schemaMetaRef.current);

    // The canvas follows these through ForceGraphContext, so applying them here
    // covers both branches — a restored session carries its positions, not the
    // controls that produced them.
    const tabLayout = normalizeLayout(meta.layout);
    setLayout(tabLayout);
    setDirection(normalizeDirection(tabLayout, meta.direction));
    setDimension(normalizeDimension(meta.dimension));
    // Non-force layouts pin their nodes, so that is the fallback for a tab that
    // never stored the toggle.
    setAnimation(meta.animation ?? false);
    setPinned(meta.pinned ?? tabLayout !== 'force');
    setDimmed(meta.dimmed ?? true);
    setExpandFilter(meta.expand ?? true);
    setChatOpen(tab.chatOpen ?? false);
    // Resolved against the tab's own graph by the info panel, so a label that no
    // longer exists simply falls back to the normal view.
    setCustomizingLabel(meta.customizing ?? null);

    // The info panel has no React state of its own — drive it imperatively,
    // following the view the tab opens on.
    const infoPanel = panelRef.current;
    panelOpenRef.current = {
      graph: meta.panelOpen ?? true,
      schema: tab.schema?.panelOpen ?? true,
    };
    const tabPanelOpen = tab.view === "Schema" ? panelOpenRef.current.schema : panelOpenRef.current.graph;
    if (infoPanel && infoPanel.isCollapsed() === tabPanelOpen) {
      if (tabPanelOpen) infoPanel.expand();
      else infoPanel.collapse();
    }

    if (session) {
      restoreGraphSession(session);
      return;
    }

    // A stored tab can name a graph that has since been dropped. Rebuilding it
    // would query that name, and querying a missing graph makes FalkorDB create
    // it — so drop the name here and keep the tab's query text. A failed list
    // request proves nothing either way: keep the name, but do not run the query.
    const listUnknown = graphNamesLoadedRef.current && !graphNamesKnownRef.current;
    const graphIsGone = !!tab.graphName
      && graphNamesLoadedRef.current
      && !listUnknown
      && !graphNamesRef.current.includes(tab.graphName);
    const holdQuery = tab.awaitingRun || listUnknown;

    // A tab that will not run its query must not keep showing the outgoing
    // tab's results either — treat its graph as a fresh selection, which clears them.
    if (holdQuery && !graphIsGone) {
      // Same graph as the one shown: the reset clears its info and counts, and
      // /graph only refetches those when the name changes — so ask it to.
      if (graphNameRef.current === tab.graphName) setGraphInfoReload(v => v + 1);
      graphNameRef.current = "";
    }
    // Ordering matters: handleSetGraphName clears the editor and the selection,
    // so everything the tab carries has to be applied after it.
    handleSetGraphName(graphIsGone ? "" : tab.graphName);
    setCurrentTab(tab.view);
    // The editor falls back to `currentQuery.text` when it mounts, so the tab's
    // text goes there too — or an editor mounting after this wipes it, and a tab
    // that does not run its query (a share link's) never gets it back.
    setHistoryQuery(h => ({ ...h, query: tab.query, currentQuery: { ...defaultQueryHistory.currentQuery, text: tab.query } }));
    // /graph resolves this against the results once they arrive.
    setSelectedParam(meta.selected ?? "");

    if (graphIsGone || !tab.graphName) return;

    // A share link hands over someone else's query, and an unknown list cannot
    // vouch for the graph: show the query, but leave running it to the user. The
    // graph page holds its info and count polls until a list confirms the graph
    // (`graphNamesUnknown`); the default-query auto-load must not fire, or it
    // would run a query after all and replace the tab's text in the editor.
    if (holdQuery) {
      pendingAutoLoadRef.current = null;
      return;
    }

    if (!tab.query) return;

    // We run the tab's own query, so the default-query auto-load must not fire.
    pendingAutoLoadRef.current = null;
    // A rebuild is not a user asking to run anything — the query text comes from
    // storage, and a ?tab= link can hand it to someone else. Force it read-only
    // whatever the role, so restoring a tab can never write (or create a graph),
    // and swallow the failure: a write query simply restores nothing.
    const rebuild = runQuery(tab.query, tab.graphName, { readOnly: true, silent: true });
    const querySeq = querySeqRef.current;
    const ctx = contextGenRef.current;
    rebuild.then(() => {
      // runQuery drops the viewport when the new results land, so it can only be
      // restored afterwards. The view was set above, and the user may have changed it since.
      if (activationSeqRef.current !== seq) return;
      // Another graph or a newer query took over: the camera is theirs now.
      if (querySeqRef.current !== querySeq || contextGenRef.current !== ctx) return;
      if (meta.viewport) setViewport(meta.viewport);
    });
  }, [handleSetGraphName, restoreGraphSession, runQuery, mirrorSchemaLayout]);

  const liveLayout = useMemo(
    () => ({ graph: { layout, direction }, schema: schemaLayout }),
    [layout, direction, schemaLayout],
  );

  // Rebuilding a tab queries its graph, and querying a graph that has since
  // been dropped would make FalkorDB re-create it — wait for the list. Tabs
  // also wait for the saved timeout, or the rebuild runs with timeout=0, and
  // for tutorial recovery, which may still be removing old samples.
  const tabsReady = areGraphTabsReady({
    tutorialOpen, graphNamesLoaded, timeoutLoaded, tutorialRecoveryReady, graphRead: graphReadGate.capture(),
  });
  const graphTabs = useGraphTabs({
    prefixReady: prefixReady && (activeConnectionId ?? prefixConnectionId) !== null
      && (activeConnectionId === null || activeConnectionId === prefixConnectionId),
    canRestore: tabsReady,
    connectionKey: activeConnectionId ?? prefixConnectionId,
    // The tutorial gets a strip of its own; the user's tabs come back with it.
    tutorialOpen,
    initialTabId: initialTabIdRef.current,
    initialShare: initialShareRef.current,
    graphName,
    query: historyQuery.query,
    view: currentTab,
    liveLayout,
    maxTabs,
    captureSession: captureGraphSession,
    captureMeta: captureTabMeta,
    onActivate: handleActivateTab,
  });

  useLayoutEffect(() => {
    activeCanvasTabRef.current = graphTabs.activeTabId;
  }, [graphTabs.activeTabId]);

  markTabRanRef.current = graphTabs.markRan;

  // Also forget the failure so a retained toast can't start a fix for the old query, whose
  // Insert would then overwrite the edited query or another tab's draft.
  useLayoutEffect(() => {
    editorQueryRef.current = historyQuery.query;
    dismissAiFix();
    setLastFailure(null);
    return dismissAiFix;
  }, [graphTabs.activeTabId, historyQuery.query, dismissAiFix]);

  const graphTabsContext = useMemo(
    () => ({ ...graphTabs, tabsReady, graphNamesReady: graphNamesLoaded, recoveryReady: tutorialRecoveryReady, setSchemaMeta }),
    [graphTabs, graphNamesLoaded, tutorialRecoveryReady, setSchemaMeta, tabsReady],
  );

  useEffect(() => {
    setRelationships([...graph.Relationships]);
    setLabels([...graph.Labels]);
  }, [graph, graph.Labels.length, graph.Relationships.length, graph.Labels, graph.Relationships]);

  // Keep the module-level global in sync with React state on every render.
  // This is intentionally dependency-free so it runs after every render,
  // restoring _activeConnectionId even when Next.js HMR resets the module.
  // A switch sets the global to its target and only updates React state once
  // the JWT agrees, so during that window this effect would write the old id
  // back over the target; skip it until the switch settles, which re-renders
  // via `switchPending` and syncs whichever id won.

  useEffect(() => {
    if (connectionSwitchGate.pending > 0) return;
    // The effects of an earlier render can run after discovery has pinned an id but
    // before React commits it. Undoing the pin here would also bump the epoch, and
    // a rejected sync would then never roll the id back.
    if (isPinAwaitingCommit(discoveryPinOwnerRef.current, activeConnectionId)) return;
    setActiveConnectionIdGlobal(activeConnectionId);
    if (switchOriginRef.current === undefined) return;
    const rolledBack = switchOriginRef.current === activeConnectionId;
    switchOriginRef.current = undefined;
    if (rolledBack && activeConnectionId) renewMountedCanvasSessions(getConnectionEpoch());
  });

  // Keep "Did you mean…?" function suggestions aware of the loaded UDFs.
  useEffect(() => { setFunctionCandidates(udfFunctionNames(udfList)); }, [udfList]);

  useEffect(() => {
    if (status !== "authenticated") return undefined;
    // On first load `activeConnectionId` is still null and the JWT is the only
    // source of truth. After a connection switch it changes *before* the JWT is
    // synced, so pin the requests to the connection this run is for — otherwise
    // the answers describe the previous connection.
    const connectionId = activeConnectionId;
    const headers = connectionId ? { "X-Connection-Id": connectionId } : undefined;
    let cancelled = false;
    tutorialGraphCapabilitiesRef.current = { connectionId, ready: false, failed: false, supportsOffload: false };

    (async () => {
      // Unknown until this connection's probe resolves.
      setLdapProbe(null);

      // An unanswered probe must still resolve, or the UI waits forever for an
      // answer that is never coming. Resolve it closed: the ACL routes reject
      // writes (502) when their own probe fails, so offering user management
      // here would only lead to requests the server refuses.
      const resolveClosed = () => {
        if (!cancelled) {
          if (!tutorialGraphCapabilitiesRef.current.ready) {
            tutorialGraphCapabilitiesRef.current = { connectionId, ready: false, failed: true, supportsOffload: false };
          }
          setLdapProbe({ connectionId, usesLdap: true });
        }
      };

      try {
        const result = await fetch("/api/DBVersion", { method: "GET", headers, signal: AbortSignal.timeout(STUBS_PROBE_TIMEOUT) });
        if (cancelled) return;
        if (!result.ok) {
          setShowMemoryUsage(false);
          setSupportsOffload(false);
          invalidateStubProbes();
          setOffloadStubs(null);
          resolveClosed();
          return;
        }
        const json = await result.json();
        if (cancelled) return;
        const [name, version] = json.result || ["", 0];
        const supportsOffload = json.enterprise === true
          && name === "graph"
          && version >= GRAPH_OFFLOAD_VERSION_THRESHOLD;
        tutorialGraphCapabilitiesRef.current = { connectionId, ready: true, failed: false, supportsOffload };
        setDbVersion(String(version));
        setShowMemoryUsage(name === "graph" && version >= MEMORY_USAGE_VERSION_THRESHOLD);
        // The enterprise module (`falkordbe`) is what adds graph offloading, and
        // the core must be recent enough to report stubs.
        setSupportsOffload(supportsOffload);

        // `falkordbe.ldap_servers` only exists on enterprise deployments, so
        // ask for it only once the module is confirmed. When it is set,
        // FalkorDB defers authentication and authorization to LDAP and the
        // browser must not offer user/role management.
        if (json.enterprise !== true) {
          setLdapProbe({ connectionId, usesLdap: false });
          return;
        }

        const ldapResult = await fetch("/api/ldap", { method: "GET", headers });
        if (cancelled) return;
        if (!ldapResult.ok) {
          resolveClosed();
          return;
        }
        const ldapJson = await ldapResult.json();
        if (cancelled) return;
        setLdapProbe({ connectionId, usesLdap: ldapJson.usesLdap === true });
      } catch {
        resolveClosed();
      }
    })();

    // Stop a response for the previous connection (or a signed-out session) from
    // landing on the current one.
    return () => { cancelled = true; };
  }, [status, activeConnectionId, invalidateStubProbes]);

  useEffect(() => {
    if (status !== "authenticated" || !supportsOffload) {
      // A probe sent while this connection still looked capable can outlive the
      // answer that says it is not, so discard it rather than let it repopulate
      // stubs for a connection that cannot have any.
      invalidateStubProbes();
      setOffloadStubs(null);
      return;
    }

    refreshOffloadedGraphs();
  }, [status, activeConnectionId, supportsOffload, refreshOffloadedGraphs, invalidateStubProbes]);
  // Asked again on every session refresh, because a failover changes the replica role.
  // The previous answers stay until newer ones arrive, unless the connection changed.
  // Depends on the session itself: overlapping refreshes can leave `status` unchanged.
  const [deploymentAnswers] = useState(createConnectionAnswers);
  // Forgets the connection on unmount only: answers to older questions stay valid across refreshes.
  // Before the effect that asks, so a remount connects again after this has run.
  useEffect(() => () => { deploymentAnswers.connect(null); }, [deploymentAnswers]);
  useEffect(() => {
    if (status === "loading") return;

    const connectionId = status === "authenticated" ? activeConnectionId ?? sessionData?.activeConnectionId ?? null : null;
    if (deploymentAnswers.connect(connectionId)) {
      setConnectionType("Detecting");
      setConnectionInfo({});
    }
    if (status !== "authenticated") return;

    const request = deploymentAnswers.start(getActiveConnectionIdGlobal());
    if (!request) return;
    // Not pinned to `connectionId`: the session can still name a removed connection
    // here, and the server answers a request for that one by ending the session.
    const load = async <T,>(url: string): Promise<T> => {
      const response = await securedFetch(url, { method: "GET" }, toast, (value) => {
        if (request.accept("indicator")) setIndicator(value);
      });
      if (!response.ok) throw new Error(`${url} answered ${response.status}`);
      return (await response.json()).result;
    };

    load<string>("/api/info").then((info) => {
      const type = parseConnectionType(info);
      if (request.accept("type")) setConnectionType(type);
    }).catch((err) => {
      if (request.isCurrent()) setConnectionType((previous) => previous === "Detecting" ? "Unknown" : previous);
      console.error("Failed to fetch connection type:", err);
    });
    load<ConnectionInfo>("/api/connection-info").then((info) => {
      if (!request.accept("info")) return;
      // The server leaves the nodes out when it could not list them.
      setConnectionInfo((previous) => ({ ...info, clusterNodes: info.clusterNodes ?? previous.clusterNodes }));
    }).catch((err) => {
      console.error("Failed to fetch connection info:", err);
    });
  }, [status, sessionData, toast, activeConnectionId, deploymentAnswers]);

  // Fetch connections for this session and auto-select the active one
  useEffect(() => {
    if (status !== "authenticated") {
      // Only clear state on a real sign-out (unauthenticated), not during
      // transient "loading" status caused by updateSession() refreshing the JWT.
      if (status === "unauthenticated") {
        graphReadGate.reset();
        if (graphConnectionOwner.current !== null) clearGraphOnUnpinRef.current = true;
        discoveryCoordinator.invalidate();
        connectionUpdateCoordinator.invalidate();
        connectionSelector.invalidate();
        connectionMutationCoordinator.invalidate();
        setConnectionMutationPending(false);
        discoveryAttemptRef.current = null;
        discoveryAttemptedRef.current = false;
        setDiscoveryPending(false);
        setWaitingForPreviousUpdate(false);
        connectionSwitchGate.invalidate();
        setSwitchPending(false);
        switchOriginRef.current = undefined;
        discoveryIdentityRef.current = null;
        connectionList.reset();
        setDiscoveryFailed(false);
        setActiveConnectionId(null);
        setActiveConnectionIdGlobal(null);
        discoveryPinOwnerRef.current = null;
        pendingDiscoveryPinsRef.current.clear();
        discoveryPinRecoveryRef.current = null;
        discoveryAuthCycleRef.current += 1;
        sessionSyncedRef.current = false;
      }
      return;
    }

    const identity = sessionData?.user?.id;
    if (!identity) {
      console.error("Cannot discover connections without a session identity");
      return;
    }
    if (discoveryIdentityRef.current !== null && discoveryIdentityRef.current !== identity) {
      graphReadGate.reset();
      if (graphConnectionOwner.current !== null) clearGraphOnUnpinRef.current = true;
      discoveryCoordinator.invalidate();
      connectionUpdateCoordinator.invalidate();
      connectionSelector.invalidate();
      connectionMutationCoordinator.invalidate();
      setConnectionMutationPending(false);
      discoveryAttemptRef.current = null;
      discoveryAttemptedRef.current = false;
      setDiscoveryPending(false);
      setWaitingForPreviousUpdate(false);
      connectionSwitchGate.invalidate();
      setSwitchPending(false);
      switchOriginRef.current = undefined;
      discoveryAuthCycleRef.current += 1;
      discoveryPinOwnerRef.current = null;
      pendingDiscoveryPinsRef.current.clear();
      discoveryPinRecoveryRef.current = null;
      sameConnectionBootstrapRef.current = null;
      sessionSyncedRef.current = false;
      connectionList.reset();
      setDiscoveryFailed(false);
      setActiveConnectionId(null);
      setActiveConnectionIdGlobal(null);
      bumpContextGen();
      supersedeGraphLists();
    }
    discoveryIdentityRef.current = identity;

    // Only fetch connections once per authentication cycle
    if (!shouldStartDiscovery(
      sessionSyncedRef.current,
      discoveryAttemptRef.current !== null,
      discoveryAttemptedRef.current,
      connectionSwitchGate.pending > 0 || connectionMutationCoordinator.pending,
    )) return;

    const authCycle = discoveryAuthCycleRef.current;
    const discoveryTicket = connectionSwitchGate.ticket;

    // Everything session-derived -- role, host, storage prefix -- comes from the
    // JWT, so a failed sync must not leave the id pinned to a connection the
    // session never learned about. Unpin instead and let the JWT answer. A
    // session that resolves without adopting the id counts as a failure too:
    // the server declined the switch, so the prefix still describes the other
    // connection.
    const pinAndSync = (id: string) => {
      graphConnectionOwner.bootstrap(getActiveConnectionIdGlobal(), sessionConnectionIdRef.current);
      return pinDiscoveryConnection(id, {
        owner: discoveryPinOwnerRef,
        pending: pendingDiscoveryPinsRef,
        recovery: discoveryPinRecoveryRef,
        bootstrap: sameConnectionBootstrapRef,
        getSessionId: () => sessionConnectionIdRef.current,
        getSwitchTicket: () => connectionSwitchGate.ticket,
        getStatus: () => discoveryMountedRef.current && isCurrentConnectionSession(identity, sessionIdentityRef.current, statusRef.current)
          ? statusRef.current : "unauthenticated",
        setActive: setActiveConnectionId,
        invalidate: () => {
          bumpContextGen();
          supersedeGraphLists();
          graphReadGate.invalidate();
        },
        update: target => connectionUpdateCoordinator.select(
          target,
          { authCycle, switchTicket: connectionSwitchGate.ticket, epoch: getConnectionEpoch() },
          updateSessionRef.current,
        ),
      });
    };

    const attempt = discoveryCoordinator.run(identity, async isCurrent => {
      const ownsDiscovery = () => discoveryMountedRef.current && isCurrent()
        && isCurrentConnectionSession(identity, sessionIdentityRef.current, statusRef.current)
        && isCurrentDiscoveryCycle(authCycle, discoveryAuthCycleRef.current, statusRef.current, discoveryTicket, connectionSwitchGate.ticket);
      const guardedToast: ToastFn = (...args) => { if (ownsDiscovery()) toast(...args); };
      const guardedIndicator = (indicator: "online" | "offline") => {
        if (ownsDiscovery()) setIndicator(indicator);
      };
      try {
        if (connectionUpdateCoordinator.pending) {
          if (!await waitForCurrentConnectionUpdate(
            () => connectionUpdateCoordinator.waitForIdle(),
            ownsDiscovery,
            setWaitingForPreviousUpdate,
          )) return;
        }
        const result = await securedFetch("/api/connections", {
          method: "GET",
        }, guardedToast, guardedIndicator);

        if (!ownsDiscovery() || !result.ok) return;

        const json = await result.json();

        if (!ownsDiscovery()) return;

        if (!Array.isArray(json?.connections)) throw new Error("Invalid connection list response");
        {
          const conns: SessionConnection[] = json.connections;
          connectionList.replace(conns);

          // Auto-select: restore the last active connection from localStorage,
          // falling back to the most recently added connection (first in list,
          // since /api/connections returns newest-first order).
          if (conns.length > 0) {
            const lastId = localStorage.getItem("lastActiveConnectionId");
            const target = lastId && conns.find(c => c.id === lastId)
              ? lastId
              : conns[0].id;
            // Sync activeConnectionId into the JWT so session.user reflects
            // the correct connection's role/host/port. The JWT callback looks
            // up the full connection details from Token DB.
            if (ownsDiscovery()) {
              const pinIsCurrent = await pinAndSync(target);
              if (!pinIsCurrent) return;
            }

          } else {
            // Missing connection records require fresh authentication, not
            // reconstruction from potentially revoked cookie fields.
            localStorage.removeItem("lastActiveConnectionId");
            setIndicator("offline");
            const { signOut } = await import("next-auth/react");
            if (ownsDiscovery()) await signOut({ callbackUrl: "/login" });
          }
        }
        if (ownsDiscovery()) {
          sessionSyncedRef.current = true;
        }
      } catch (err) {
        console.error("Failed to fetch connections:", err);
        if (ownsDiscovery()) {
          toast({ title: "Failed to load connections", variant: "destructive" });
        }
      }
    });
    if (discoveryAttemptRef.current !== attempt) {
      discoveryAttemptRef.current = attempt;
      discoveryAttemptedRef.current = true;
      setDiscoveryFailed(false);
      setDiscoveryPending(true);
      const release = () => {
        if (discoveryAttemptRef.current !== attempt) return;
        discoveryAttemptRef.current = null;
        if (discoveryMountedRef.current) {
          setDiscoveryPending(false);
          if (!sessionSyncedRef.current
            && isCurrentConnectionSession(identity, sessionIdentityRef.current, statusRef.current)
            && isCurrentDiscoveryCycle(authCycle, discoveryAuthCycleRef.current, statusRef.current, discoveryTicket, connectionSwitchGate.ticket)) {
            setDiscoveryFailed(true);
          }
        }
      };
      void attempt.then(release, release);
    }
  }, [status, sessionData?.user?.id, toast, bumpContextGen, discoveryCoordinator, connectionUpdateCoordinator, connectionSwitchGate, connectionSelector, connectionMutationCoordinator, connectionList, switchPending, connectionMutationPending, graphConnectionOwner, graphReadGate, discoveryRetryVersion]);

  useEffect(() => {
    if (timeoutInitKey === null) {
      setTimeoutLoadedKey(null);
      return;
    }

    let cancelled = false;
    const controller = new AbortController();
    // Decided before the config fetch below: tutorial recovery and the graph
    // list wait on this decision, so a slow /api/graph/config must not hold them.
    // The tour drives desktop-only chrome (side panels, hover targets, right-click),
    // so it never runs on a phone. Read the width rather than `useIsMobile` — this
    // effect fires before the hook has corrected its server-rendered `false`.
    // A share link is someone asking to see a particular graph, and the tour
    // would swap it out for demo graphs — so it waits for a regular visit
    // instead. It is not marked as seen, so that visit still shows it.
    setTutorialOpen(
      window.innerWidth >= MOBILE_BREAKPOINT
      && localStorage.getItem("tutorial") !== "false"
      && !initialShareRef.current
      && !isReadOnlyRef.current
    );
    setTutorialDecided(true);
    (async () => {
      try {
        const raw: Query[] = JSON.parse(getConnectionItem("query history") || "[]");
        // Migrate old queries that don't have the fav property
        const queries = raw.map(q => ({ ...q, fav: q.fav ?? false }));
        // Persist migrated data so legacy objects are normalized in storage
        setConnectionItem("query history", JSON.stringify(queries));
        setHistoryQuery(prev => ({ ...prev, queries }));
      } catch (error) {
        setHistoryQuery(prev => ({ ...prev, queries: [] }));
        console.error("Failed to parse query history from localStorage", error);
      }
      try {
        setCaptionsKeys(normalizeCaptionKeys(JSON.parse(localStorage.getItem("captionsKeys") || "null")));
      } catch (error) {
        console.error("Failed to parse captions keys from localStorage", error);
        setCaptionsKeys(normalizeCaptionKeys(null));
      }
      const storedTimeout = localStorage.getItem("timeout");
      let timeoutVal: number;
      if (storedTimeout) {
        const parsedStoredTimeout = parseInt(storedTimeout, 10);
        timeoutVal = Number.isFinite(parsedStoredTimeout) && parsedStoredTimeout >= 0
          ? parsedStoredTimeout
          : 60;
      } else {
        // No user-set value: cap the default (60s) with TIMEOUT_MAX from server config.
        // The timeout query param is in seconds (the API multiplies by 1000), so TIMEOUT_MAX (ms) is converted to seconds below.
        let fallback = 60;
        try {
          const configRes = await fetch("/api/graph/config", {
            method: "GET",
            signal: AbortSignal.any([controller.signal, AbortSignal.timeout(TIMEOUT_CONFIG_DEADLINE)]),
          });
          if (configRes.ok) {
            const { configs } = await configRes.json();
            const typedConfigs: [string, string | number][] = Array.isArray(configs)
              ? configs.filter((entry: unknown): entry is [string, string | number] => {
                return (
                  Array.isArray(entry)
                  && entry.length >= 2
                  && typeof entry[0] === "string"
                  && (typeof entry[1] === "string" || typeof entry[1] === "number")
                );
              })
              : [];
            const timeoutMaxEntry = typedConfigs.find((c) => c[0] === "TIMEOUT_MAX");
            if (timeoutMaxEntry) {
              const timeoutMaxMs = Number(timeoutMaxEntry[1]);
              if (timeoutMaxMs > 0) {
                const timeoutMaxSeconds = Math.floor(timeoutMaxMs / 1000);
                if (fallback > timeoutMaxSeconds) {
                  fallback = timeoutMaxSeconds;
                }
              }
            }
          }
        } catch (error) {
          if (cancelled) return;
          // If config fetch fails, use the default as-is
          console.warn("Failed to fetch /api/graph/config for timeout initialization", error);
        }
        timeoutVal = fallback;
      }
      if (cancelled) return;
      setTimeout(timeoutVal);
      setTimeoutLoadedKey(timeoutInitKey);
      const l = parseInt(localStorage.getItem("limit") || "300", 10);
      setLimit(l);
      setLastLimit(l);
      const storedExpansionLimit = parseStoredNodeExpansionLimit(localStorage.getItem("expansionLimit"));
      if (storedExpansionLimit.invalid) {
        console.warn("Invalid saved node expansion limit; resetting it to the default.");
        localStorage.setItem("expansionLimit", storedExpansionLimit.expansionLimit.toString());
      }
      setExpansionLimit(storedExpansionLimit.expansionLimit);
      setNewExpansionLimit(storedExpansionLimit.expansionLimit);
      setDefaultQuery(getDefaultQuery(localStorage.getItem("defaultQuery") || undefined));
      setRunDefaultQuery(localStorage.getItem("runDefaultQuery") !== "false");
      setRefreshInterval(Number(localStorage.getItem("refreshInterval") || 30));
      const loadedMaxTabs = clampMaxTabs(parseInt(localStorage.getItem("maxTabs") || "", 10));
      setMaxTabs(loadedMaxTabs);
      // Seed the settings-form value too, otherwise the form keeps showing the
      // default and reads as "changed" against the value actually in effect.
      setNewMaxTabs(loadedMaxTabs);
      const loadedGraphsSortOrder = normalizeGraphSortOrder(localStorage.getItem("graphsSortOrder"));
      setGraphsSortOrder(loadedGraphsSortOrder);
      setNewGraphsSortOrder(loadedGraphsSortOrder);
      setMaxSavedMessages(parseMaxSavedMessages(localStorage.getItem("maxSavedMessages")));
      setShowPropertyKeyPrefix(localStorage.getItem("showPropertyKeyPrefix") === "true");
      setCypherOnly(localStorage.getItem("cypherOnly") === "true");
      setColumnWidth(parseInt(localStorage.getItem("columnWidth") || "25", 10));
      setRowHeight(parseInt(localStorage.getItem("rowHeight") || "40", 10));
      setRowHeightExpandMultiple(parseInt(localStorage.getItem("rowHeightExpandMultiple") || "3", 10));
      const parsedMaxItems = parseInt(localStorage.getItem("maxItemsForSearch") || "20", 10);
      setMaxItemsForSearch(Number.isFinite(parsedMaxItems) ? Math.min(Math.max(parsedMaxItems, 10), 50) : 20);
      const loadedChatModelSource = normalizeChatModelSource(localStorage.getItem(CHAT_MODEL_SOURCE_STORAGE_KEY));
      const loadedLocalLlmProvider = normalizeLocalProvider(localStorage.getItem(LOCAL_LLM_PROVIDER_STORAGE_KEY));
      const rawEndpoint = localStorage.getItem(LOCAL_LLM_ENDPOINT_STORAGE_KEY);
      const loadedLocalLlmEndpoint = normalizeLocalLlmEndpoint(
        loadedLocalLlmProvider,
        looksServerEncrypted(rawEndpoint ?? "") ? null : rawEndpoint
      );
      setChatModelSource(loadedChatModelSource);
      setNewChatModelSource(loadedChatModelSource);
      setLocalLlmProvider(loadedLocalLlmProvider);
      setNewLocalLlmProvider(loadedLocalLlmProvider);
      setLocalLlmEndpoint(loadedLocalLlmEndpoint);
      setNewLocalLlmEndpoint(loadedLocalLlmEndpoint);
      const rawModel = localStorage.getItem("model") || "";
      const loadedModel = looksServerEncrypted(rawModel) ? "" : rawModel;
      setModel(loadedModel);
      setNewModel(loadedModel);
      try {
        const storedPerSourceModels = localStorage.getItem("perSourceModels");
        if (storedPerSourceModels) setPerSourceModels(sanitizePerSourceModels(JSON.parse(storedPerSourceModels)));
      } catch { /* ignore corrupted data */ }
    })();
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [timeoutInitKey, toast]);

  // Chat API keys are loaded separately from the settings above because they
  // are connection-scoped: /api/encrypt binds each blob to `username@host:port`,
  // so a blob written by one connection is unreadable by another. Storing them
  // under a single global key meant the last connection to save wiped the
  // others, and keeping them out of this effect's dependencies meant a
  // connection switch left the previous connection's decrypted keys in state.
  // `connectionScope` is built with the same helper the storage module uses, so
  // the comparison below cannot drift from the prefix it is checking against.
  const connectionScope = useMemo(
    () => (status === "authenticated" && sessionData?.user
      ? buildConnectionPrefix(sessionData.user.host, sessionData.user.port, sessionData.user.username || "default")
      : ""),
    [status, sessionData?.user]
  );

  useEffect(() => {
    // Drop the previous connection's credentials before anything awaits. The
    // global connection id changes as soon as the switch starts, so a chat sent
    // while this load is still in flight would otherwise carry connection A's
    // key to connection B. Only the React state is cleared -- the stored values
    // stay put under their own prefix and are re-read below. This runs on every
    // identity change, including the one to "" on sign-out.
    setChatApiKeys([]);
    setSelectedChatApiKeyId("");
    setSecretKey("");

    // `connectionScope` and the storage prefix both come from the session,
    // which only catches up once `updateSession` resolves -- while the global
    // connection id every request is tagged with changed at the start of the
    // switch. Reloading against the old identity in that window would republish
    // connection A's key for requests already addressed to B, so wait it out.
    // `endConnectionSwitch` (and the reset effect, which zeroes the counter
    // once React agrees) re-runs this with whichever identity won, so a
    // rolled-back switch restores the keys it just cleared.
    if (switchPending) return undefined;

    if (status !== "authenticated" || !prefixReady || !connectionScope) return undefined;

    // `switchPending` only covers switches that went through
    // `beginConnectionSwitch`. The bootstrap restore does not -- it moves the
    // global connection id straight to the stored one -- so it opens the same
    // window with the flag false: requests are already tagged with connection
    // B while the session, and with it `connectionScope`, still names A.
    // Compare the two ids directly so this load waits for them to agree.
    // A null global is not a disagreement: requests then carry no
    // `X-Connection-Id` and the server resolves the same identity from the JWT.
    // Whichever way the disagreement resolves -- the session catching up, or
    // the bootstrap rolling the id back after a failed sync -- moves a
    // dependency below, so this load is retried rather than abandoned.
    const pinnedConnectionId = getActiveConnectionIdGlobal();
    const pinnedEpoch = getConnectionEpoch();
    const sessionConnectionId = sessionData?.activeConnectionId ?? null;
    if (pinnedConnectionId !== null && pinnedConnectionId !== sessionConnectionId) return undefined;

    // The storage prefix is module-global and every step below awaits the
    // server, so a connection switch mid-flight could publish this
    // connection's keys into the next one's state, or write its ciphertext
    // under the next one's prefix. Nothing commits once the run is superseded.
    // The id being back where it started is not proof it never left: an A→B→A
    // round trip restores it, and anything this run sent while it was at B was
    // answered by B. The epoch counts the departures, so check that too.
    let cancelled = false;
    const stale = () =>
      cancelled ||
      getConnectionPrefix() !== connectionScope ||
      getActiveConnectionIdGlobal() !== pinnedConnectionId ||
      getConnectionEpoch() !== pinnedEpoch;

    (async () => {
      let loadedChatApiKeys: ChatApiKey[] = [];
      let stored = getConnectionItem(CHAT_API_KEYS_STORAGE_KEY) || "";
      // Before scoping, every connection shared one unscoped entry. Two paths
      // out of that, and they differ: ciphertext is owner-bound, so only the
      // connection it decrypts for claims it and the rest hit 403 and leave it
      // alone. Plain text names no owner, so the first connection to load it
      // claims it — and the others, which used to read that same entry, lose
      // it. That is a narrowing of access, not a crossing of a boundary: the
      // entry was readable by every connection in this browser a moment ago.
      // The alternative, leaving it unclaimed, keeps a plaintext secret at rest
      // for everyone forever, and makes every user re-enter their keys to spare
      // the multi-connection minority a re-entry.
      const legacyStored = stored ? "" : localStorage.getItem(CHAT_API_KEYS_STORAGE_KEY) || "";
      let claimingLegacy = false;
      if (legacyStored) {
        stored = legacyStored;
        claimingLegacy = true;
      }

      if (stored) {
        try {
          // Validate format before decrypting - only decrypt if looks server-encrypted
          if (looksServerEncrypted(stored)) {
            const decryptedKeys = await serverDecrypt(stored);
            if (stale()) return;
            loadedChatApiKeys = decryptedKeys ? parseChatApiKeys(decryptedKeys) : [];
          } else {
            // Try to parse directly as plaintext JSON for legacy or test values
            try {
              loadedChatApiKeys = parseChatApiKeys(stored);
            } catch {
              console.warn('Stored API keys format unrecognized, clearing corrupted data');
              if (claimingLegacy) localStorage.removeItem(CHAT_API_KEYS_STORAGE_KEY);
              else removeConnectionItem(CHAT_API_KEYS_STORAGE_KEY);
              claimingLegacy = false;
            }
          }
          if (claimingLegacy) {
            // The unscoped entry predates server encryption, so it may still be
            // plain text. Encrypt it on the way in rather than carrying the
            // plaintext forward until the user happens to edit a key. A failure
            // here throws to the catch below, which leaves the unscoped entry
            // where it is — nothing is lost, the migration just retries later.
            const toStore = looksServerEncrypted(stored) ? stored : await serverEncrypt(stored);
            if (stale()) return;
            if (toStore) {
              setConnectionItem(CHAT_API_KEYS_STORAGE_KEY, toStore);
              localStorage.removeItem(CHAT_API_KEYS_STORAGE_KEY);
            }
          }
        } catch (error) {
          if (stale()) return;
          if (error instanceof ServerDecryptError && error.status === 403) {
            // The value belongs to another connection. Keep it: switching back
            // to that connection restores access.
            console.warn('Stored API keys belong to a different connection, leaving them untouched');
            return;
          } else if (error instanceof ServerDecryptError && error.status === 400) {
            // The only permanent refusal: the value predates owner binding and
            // can never be read again.
            console.error('Stored API keys are unreadable, clearing them:', error);
            if (claimingLegacy) localStorage.removeItem(CHAT_API_KEYS_STORAGE_KEY);
            else removeConnectionItem(CHAT_API_KEYS_STORAGE_KEY);
          } else {
            // A 5xx or a dropped request says nothing about the value itself;
            // deleting on one would destroy a perfectly good key.
            console.error('Failed to decrypt API keys, keeping them for a later attempt:', error);
            // Runtime credentials were cleared before loading. Do not let a
            // failed load wipe the stored selection or run the legacy migration.
            return;
          }
        }
      }

      // Migrate the legacy single-key setting into the new key list.
      const storedSecretKey = localStorage.getItem("secretKey") || "";
      if (loadedChatApiKeys.length === 0 && storedSecretKey) {
        let migratedKey = "";
        // The legacy key is the only way back into `secretKey`, and it is
        // shared rather than connection-scoped. Dropping it the moment the
        // decrypt succeeds would strand the ciphertext if the migration then
        // failed to commit -- or if a connection switch superseded this run
        // before it got the chance. Clear it only once `secretKey` itself is
        // gone, at which point nothing is left for it to open.
        let legacyKeySpent = false;
        if (isLegacyEncrypted(storedSecretKey)) {
          try {
            migratedKey = await legacyDecrypt(storedSecretKey);
            legacyKeySpent = true;
          } catch (error) {
            console.error('Failed to migrate legacy secret key:', error);
          }
          if (stale()) return;
        } else if (looksServerEncrypted(storedSecretKey)) {
          try {
            migratedKey = await serverDecrypt(storedSecretKey);
          } catch (error) {
            // A superseded run must not touch storage, even to delete: the
            // verdict below is acted on, not merely logged.
            if (stale()) return;
            // A refusal must not fall through to treating the ciphertext as the
            // key itself: that would re-encrypt the blob as a bogus API key and
            // delete the original.
            if (error instanceof ServerDecryptError && error.status === 403) {
              console.warn('Legacy secret key belongs to a different connection, leaving it untouched');
            } else if (error instanceof ServerDecryptError && error.status === 400) {
              // The one permanent refusal: predates owner binding, unreadable.
              localStorage.removeItem("secretKey");
            } else {
              console.error('Failed to decrypt legacy secret key, keeping it:', error);
            }
          }
          if (stale()) return;
        } else {
          // Never encrypted — the value is the key.
          migratedKey = storedSecretKey;
        }

        if (migratedKey) {
          const migratedChatApiKeys = [createChatApiKey(migratedKey)];
          // `serverEncrypt` throws on a refusal, and an unhandled rejection
          // here would abandon the run before the keys below are published.
          // A failure says nothing about the value, so leave `secretKey` where
          // it is and let the next run retry the migration.
          let encryptedKeys = "";
          try {
            encryptedKeys = await serverEncrypt(JSON.stringify(migratedChatApiKeys));
          } catch (error) {
            console.error('Failed to encrypt the migrated secret key, keeping it for a later attempt:', error);
          }
          if (stale()) return;
          if (encryptedKeys) {
            loadedChatApiKeys = migratedChatApiKeys;
            setConnectionItem(CHAT_API_KEYS_STORAGE_KEY, encryptedKeys);
            localStorage.removeItem("secretKey");
            if (legacyKeySpent) clearLegacyEncryptionKey();
          }
        } else if (isLegacyEncrypted(storedSecretKey)) {
          localStorage.removeItem("secretKey");
          if (legacyKeySpent) clearLegacyEncryptionKey();
        }
      }

      const storedSelectedId = loadSelectedChatApiKeyId();
      const selectedApiKey = getSelectedChatApiKey(loadedChatApiKeys, storedSelectedId);
      // selectedApiKey.id is a UUID identifier, not the API key value itself
      const selectedId = String(selectedApiKey?.id ?? "");
      if (stale()) return;
      persistSelectedChatApiKeyId(selectedId);
      setChatApiKeys(loadedChatApiKeys);
      setSelectedChatApiKeyId(selectedId);
      setSecretKey(selectedApiKey?.key ?? "");
    })();

    return () => { cancelled = true; };
  }, [status, prefixReady, connectionScope, switchPending, sessionData?.activeConnectionId, activeConnectionId]);

  // Re-check UDF availability whenever the active connection changes so
  // switching back to an admin connection restores the UDF menu.
  useEffect(() => {
    if (status === "unauthenticated") { setShowUDF(false); setUdfList([]); return; }
    if (status !== "authenticated") return;
    // Use plain fetch with no X-Connection-Id — server resolves via JWT.
    (async () => {
      const res = await fetch("/api/udf", { method: "GET" });
      if (!res.ok) { setShowUDF(false); setUdfList([]); return; }

      const json = await res.json();
      setShowUDF(true);
      setUdfList(json.result);

      if (json.result.length > 0) {
        const result = await securedFetch(`/api/udf/${encodeURIComponent(json.result[0][1])}`, {
          method: "GET",
        }, toast, setIndicator);
        if (!result.ok) return;
        const udfData = await result.json();
        setSelectedUdf(prev => prev ?? udfData.result[0]);
      }
    })().catch((error) => console.error("Failed to load UDFs:", error));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [status, activeConnectionId]);

  // A poll may publish unless a newer poll already published or the connection changed.
  const statusStartedRef = useRef(0);
  const statusPublishedRef = useRef(0);
  const checkStatus = useCallback(() => {
    const seq = (statusStartedRef.current += 1);
    const epoch = getConnectionEpoch();
    const setIndicatorIfCurrent = (value: "online" | "offline") => {
      if (seq < statusPublishedRef.current || getConnectionEpoch() !== epoch) return;
      statusPublishedRef.current = seq;
      setIndicator(value);
    };

    securedFetch("/api/status", {
      method: "GET",
    }, toast, setIndicatorIfCurrent).catch(() => setIndicatorIfCurrent("offline"));
  }, [toast]);

  useEffect(() => {
    let interval: NodeJS.Timeout | undefined;

    if (status === "authenticated") {
      checkStatus();

      interval = setInterval(checkStatus, 30000);
    }

    return () => clearInterval(interval);
  }, [checkStatus, status]);

  const handleFetchOptions = useCallback(async (options?: { clear?: boolean }) => {
    // Only connection resets clear the list, even while recovery blocks fetching.
    if (options?.clear) setGraphNames(undefined);
    // Recovery readiness is a dependency, so the fetch effect retries once it settles.
    if (!tutorialRecoveryReady) return;
    if (indicator === "offline" || tutorialOpen) return;
    const graphRead = graphReadGate.capture();
    if (graphRead === null) return;

    const oseq = (optionsSeqRef.current += 1);
    const ctx = contextGenRef.current;
    const cid = getActiveConnectionIdGlobal();
    const epoch = getConnectionEpoch();
    const isSessionOwnerCurrent = captureGraphReadSessionOwner();
    const tutorialActivation = tutorialActivationRef.current;
    // A mutation that happened while this was in flight already published a list
    // it knows to be correct, so this one is stale however recent it is.
    const generation = getGraphListGeneration();
    const isCurrent = () => statusRef.current !== "unauthenticated"
      && tutorialActivationRef.current === tutorialActivation
      && getConnectionEpoch() === epoch
      && isSessionOwnerCurrent()
      && graphReadGate.isCurrent(graphRead)
      && getGraphListGeneration() === generation
      && optionsSeqRef.current === oseq;
    const gToast = ((...a: Parameters<typeof toast>) => { if (isCurrent()) toast(...a); }) as typeof toast;
    const gInd = (i: "online" | "offline") => { if (isCurrent()) setIndicator(i); };

    // securedFetch rejects on a network error and `json()` on a non-JSON body;
    // treat both like a failed refresh so readiness still arrives and the
    // graph page is never left locked.
    pendingGraphListRef.current = isCurrent;
    try {
      const res = await fetchOptions(
        gToast, gInd, indicator, cid,
        () => isSessionOwnerCurrent() && getConnectionEpoch() === epoch && graphReadGate.isCurrent(graphRead),
      ).catch((error: unknown) => {
        console.error("Failed to fetch graphs:", error);
        gToast({ title: "Error", description: "Failed to fetch graphs", variant: "destructive" });
        return null;
      });

      // GRAPH.LIST omits offloaded graphs and the selector merges the stubs back
      // in, so settle the stubs first: publishing the list on its own would take
      // a newly offloaded graph out of the merged list until they land. The probe
      // is pinned to the connection this list was read for, so the two can never
      // describe different servers.
      if (!isCurrent()) return;
      if (res) await refreshOffloadedGraphs(cid);

      // The list is connection-scoped: apply only if this is still the newest
      // refresh for the same connection (a later switch/refresh owns it otherwise).
      if (!isCurrent()) return;
      if (res) {
        setGraphNames(res.opts);
        setGraphNamesUnknown(false);
      } else if (options?.clear) {
        setGraphNames([]);
        setGraphNamesUnknown(true);
      }
      graphNamesPublishedRef.current = true;
      setGraphNamesLoaded(true);
      // Auto-select is graph-scoped: only apply if the graph context is unchanged.
      if (res?.autoSelect && contextGenRef.current === ctx && isCurrent()) handleSetGraphName(res.autoSelect);
    } finally {
      if (pendingGraphListRef.current === isCurrent) pendingGraphListRef.current = null;
    }
  }, [toast, setIndicator, indicator, tutorialOpen, tutorialRecoveryReady, handleSetGraphName, refreshOffloadedGraphs, graphReadGate, captureGraphReadSessionOwner]);

  // A stored tab may name a graph that has since been dropped. Rather than
  // querying it (which would make FalkorDB re-create it), clear the selection
  // once the list is known — the tab keeps its query text either way.
  useEffect(() => {
    if (!graphNamesLoaded || !graphNamesKnown || !graphName) return;
    if (graphNamesRef.current.includes(graphName)) return;

    // Route through handleSetGraphName so any in-flight query for it is
    // superseded (bumps contextGen).
    handleSetGraphName("");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [graphName, graphNamesLoaded, graphNamesKnown]);

  // One-way sync: context state → URL (only while on /graph). The URL names
  // the active tab, and carries its share params so a copied address bar opens
  // for anyone. Debounced: the query changes on every keystroke, and Safari
  // throws once replaceState is called too often.
  const prevPathnameRef = useRef(pathname);

  useEffect(() => {
    prevPathnameRef.current = pathname;

    // Only write URL while on /graph and not during tutorial
    if (pathname !== "/graph" || tutorialOpen) return;

    // The tab strip only settles once the graph list has loaded; writing before
    // then would strip ?tab= before it has been read back.
    if (!tabsReady) return;

    const timer = window.setTimeout(() => {
      syncRouteUrlParams(pathname, { tab: graphTabs.activeTabId, share: graphTabs.activeShareParams });
    }, 300);
    return () => window.clearTimeout(timer);
  }, [pathname, graphTabs.activeTabId, graphTabs.activeShareParams, tutorialOpen, tabsReady]);

  // Reset all graph state when the active connection changes (user switch)
  useEffect(() => {
    const prev = prevActiveConnectionIdRef.current;
    prevActiveConnectionIdRef.current = activeConnectionId;
    const clearUnpinned = clearGraphOnUnpinRef.current;
    clearGraphOnUnpinRef.current = false;
    if (prev === activeConnectionId && !clearUnpinned) return;
    const resetGraph = graphConnectionOwner.transition(activeConnectionId, clearUnpinned);
    const bootstrap = sameConnectionBootstrapRef.current;
    sameConnectionBootstrapRef.current = null;
    if (!resetGraph && prev === null && activeConnectionId === bootstrap?.id && getConnectionEpoch() === bootstrap.epoch) {
      const pending = pendingGraphListRef.current;
      bootstrapGraphListRef.current = pending && pending() ? { ...bootstrap, isCurrent: pending } : null;
      return;
    }
    bootstrapGraphListRef.current = null;
    setGraphNamesLoaded(false);
    graphNamesLoadedRef.current = false;
    graphNamesPublishedRef.current = false;
    setGraphNames(undefined);
    setGraphNamesUnknown(false);
    graphNamesKnownRef.current = false;

    // Keep graph state when it still belongs to the same session connection.
    if (!resetGraph) {
      // A switch that took a gate slot can still land here: a failed bootstrap
      // pin leaves the id null, so the user's next click is a null → B
      // transition. There is no previous connection's state to clear, but the
      // slot still has to be released or graph ops stay blocked until the
      // switch after this one.
      if (activeConnectionId !== null && connectionSwitchGate.pending > 0) {
        connectionSwitchGate.reset();
        setSwitchPending(false);
      }
      return;
    }
    // A removal can clear the old graph before the replacement update settles.
    if (shouldReleaseConnectionSwitchAfterGraphReset(activeConnectionId, connectionSwitchGate.pending)) {
      connectionSwitchGate.reset();
      setSwitchPending(false);
    }

    handleSetGraphName("", true);
    setLabels([]);
    setRelationships([]);

    // An open tutorial is remounted (keyed by its activation) so it loads its
    // own samples here instead of walking the new server through the old ones.
    // The old server's samples stay recorded there for its next recovery.
    if (isTutorialShowing(tutorialActivationRef.current, tutorialClosingActivationRef.current)) {
      tutorialConnectionRef.current = null;
      setUserGraphsBeforeTutorial([]);
      setUserGraphBeforeTutorial("");
      setUrlParamsBeforeTutorial("");
      setTutorialConnectionGen(gen => gen + 1);
    }
  }, [activeConnectionId, status, sessionData?.user?.id, handleSetGraphName, connectionSwitchGate, graphConnectionOwner, unpinVersion]);

  // Run after the reset, including an authenticated bootstrap rollback to null.
  // Offline/tutorial deferrals retry through handleFetchOptions's dependencies;
  // no "already fetched" flag can consume a fetch that never started.
  useEffect(() => {
    if (status !== "authenticated") return;
    const bootstrap = bootstrapGraphListRef.current;
    if (shouldReuseBootstrapGraphList(
      bootstrap, activeConnectionId, getConnectionEpoch(), pendingGraphListRef.current,
      indicator === "online" && !tutorialOpen && tutorialRecoveryReady,
    )) return;
    bootstrapGraphListRef.current = null;
    handleFetchOptions({ clear: !graphNamesPublishedRef.current });
  }, [activeConnectionId, handleFetchOptions, indicator, status, tutorialOpen, tutorialRecoveryReady]);

  const handleCloseTutorial = () => {
    setTutorialOpen(false);
  };

  const fetchTutorialGraphList = useCallback(async (cid: string | null) => {
    try {
      const graphRead = graphReadGate.capture();
      const isSessionOwnerCurrent = captureGraphReadSessionOwner();
      const requireCurrentRead = () => {
        if (!isSessionOwnerCurrent() || !graphReadGate.isCurrent(graphRead)) throw new Error("Tutorial graph read was superseded by a connection change");
      };
      requireCurrentRead();
      // Session synchronization can re-probe this connection while cleanup is in flight.
      const deadline = Date.now() + TUTORIAL_CONNECTION_TIMEOUT_MS;
      let capabilities = tutorialGraphCapabilitiesRef.current;
      while (capabilities.connectionId === cid && !capabilities.ready && !capabilities.failed && Date.now() < deadline) {
        await new Promise(resolve => { window.setTimeout(resolve, TUTORIAL_CONNECTION_POLL_MS); });
        requireCurrentRead();
        capabilities = tutorialGraphCapabilitiesRef.current;
      }
      if (!capabilities.ready || capabilities.connectionId !== cid) {
        throw new Error("Could not verify tutorial graph capabilities for this connection");
      }

      const headers = cid ? { "X-Connection-Id": cid } : undefined;
      const listResponse = await fetch("/api/graph", {
        method: "GET", headers, signal: AbortSignal.timeout(STUBS_PROBE_TIMEOUT),
      });
      requireCurrentRead();
      if (!listResponse.ok) throw new Error("Could not verify graph names before tutorial cleanup");
      const graphList = await listResponse.json() as { opts?: unknown };
      requireCurrentRead();
      if (!Array.isArray(graphList.opts) || !graphList.opts.every((name): name is string => typeof name === "string")) {
        throw new Error("The loaded graph list is invalid");
      }

      let stubs: string[] = [];
      if (capabilities.supportsOffload) {
        const response = await fetch("/api/graph/stubs", {
          method: "GET", headers, signal: AbortSignal.timeout(STUBS_PROBE_TIMEOUT),
        });
        requireCurrentRead();
        if (!response.ok) throw new Error("Could not verify offloaded tutorial graph names");
        const result = await response.json() as Partial<StubsResponse>;
        requireCurrentRead();
        if (!Array.isArray(result.stubs) || !result.stubs.every(name => typeof name === "string")) {
          throw new Error("The offloaded graph list is invalid");
        }
        stubs = result.stubs;
      }

      return {
        opts: graphList.opts,
        names: [...new Set([...graphList.opts, ...stubs])],
      };
    } catch (error) {
      throw new TutorialGraphVerificationError("Could not verify tutorial graphs; retaining ownership for retry", { cause: error });
    }
  }, [graphReadGate, captureGraphReadSessionOwner]);

  const deleteTutorialGraphs = useCallback(async (
    names: string[],
    scope: string,
    cid: string | null,
  ): Promise<string[]> => {
    const requested = [...new Set(names)];
    const graphRead = graphReadGate.capture();
    const isSessionOwnerCurrent = captureGraphReadSessionOwner();
    const requireCurrentRead = () => {
      if (!isSessionOwnerCurrent() || !graphReadGate.isCurrent(graphRead)) throw new Error("Tutorial graph cleanup was superseded by a connection change");
    };
    requireCurrentRead();
    const epoch = getConnectionEpoch();
    const activation = tutorialActivationRef.current;
    const isCurrentConnection = () => isSessionOwnerCurrent() && graphReadGate.isCurrent(graphRead) && tutorialActivationRef.current === activation && getConnectionEpoch() === epoch && getConnectionPrefix() === scope && getActiveConnectionIdGlobal() === cid;
    if (isCurrentConnection() && requested.length > 0) {
      const deleting = new Set(requested);
      supersedeGraphRefreshes();
      if (deleting.has(graphNameRef.current)) handleSetGraphName("");
      setGraphNames(current => current?.filter(name => !deleting.has(name)));
      pruneOffloadedGraphs([...new Set([...graphNamesRef.current, ...offloadedGraphsRef.current])].filter(name => !deleting.has(name)));
    }

    let graphList = await fetchTutorialGraphList(cid);
    const remaining: string[] = [];
    for (const name of requested) {
      requireCurrentRead();
      if (!graphList.names.includes(name)) continue;

      try {
        const response = await fetch(`/api/graph/${prepareArg(name)}`, {
          method: "DELETE",
          headers: cid ? { "X-Connection-Id": cid } : undefined,
          signal: AbortSignal.timeout(STUBS_PROBE_TIMEOUT),
        });
        if (!response.ok) console.error(`Failed to cleanup tutorial graph ${name}: HTTP ${response.status}`);
      } catch (error) {
        console.error(`Failed to cleanup tutorial graph ${name}`, error);
      }

      try {
        graphList = await fetchTutorialGraphList(cid);
        if (!graphList.names.includes(name)) continue;
      } catch (error) {
        console.error(`Could not verify tutorial graph cleanup for ${name}`, error);
        throw error;
      }

      remaining.push(name);
    }

    try {
      const refreshed = await fetchTutorialGraphList(cid);
      if (isCurrentConnection()) {
        await refreshOffloadedGraphs(cid);
        if (!isCurrentConnection()) return remaining;
        supersedeGraphRefreshes();
        if (requested.includes(graphNameRef.current) && !refreshed.names.includes(graphNameRef.current)) handleSetGraphName("");
        // A tutorial still on screen (e.g. retrying a cancelled setup) keeps the
        // user's list deferred; its close, or the refresh after it, publishes it.
        if (!isTutorialShowing(tutorialActivationRef.current, tutorialClosingActivationRef.current)) {
          setGraphNames(refreshed.opts);
          graphNamesPublishedRef.current = true;
          setGraphNamesLoaded(true);
        }
      }
    } catch (error) {
      console.error("Could not publish the refreshed graph list after tutorial cleanup", error);
      if (isCurrentConnection()) {
        toast({
          title: "Tutorial cleanup failed",
          description: "Could not refresh the graph list after cleanup. Reload the app to verify its current state.",
        });
      }
      throw error;
    }

    return remaining;
  }, [fetchTutorialGraphList, graphReadGate, captureGraphReadSessionOwner, handleSetGraphName, pruneOffloadedGraphs, refreshOffloadedGraphs, supersedeGraphRefreshes, toast]);

  const cleanupAndPersistTutorialGraphs = useCallback(async (
    scope: string,
    cid: string | null,
    ownerId: string,
    names: string[],
  ): Promise<string[]> => {
    if (getConnectionPrefix() !== scope) return [...new Set(names)];
    const epoch = getConnectionEpoch();
    const requested = [...new Set(names)];
    const ownership = readTutorialDemoOwnership(scope, ownerId);
    const tracked = requested.filter(name => ownership.names.includes(name));
    const pending = new Set(ownership.pendingNames ?? ownership.names);
    const protectedNames = tracked.filter(name => pending.has(name));
    const attempted = tracked.filter(name => !pending.has(name));
    let remaining: string[];
    try {
      remaining = await deleteTutorialGraphs(attempted, scope, cid);
    } catch (error) {
      if (getConnectionEpoch() !== epoch || getConnectionPrefix() !== scope) {
        console.error("Tutorial graph cleanup failed after switching connections; retaining its ownership record", error);
        return [...protectedNames, ...tracked.filter(name => attempted.includes(name))];
      }
      throw error;
    }
    // The requests are pinned to the original connection. If the user switched
    // connections while they were in flight, leave that scope's record intact
    // for reconciliation when they return to it.
    if (getConnectionEpoch() !== epoch || getConnectionPrefix() !== scope) return [...protectedNames, ...remaining];

    const latestOwnership = readTutorialDemoOwnership(scope, ownerId);
    const attemptedSet = new Set(attempted);
    // Cleanup is not a heartbeat: failed deletes must stay eligible for retry.
    const retainedNames = [
      ...latestOwnership.names.filter(name => !attemptedSet.has(name)),
      ...remaining,
    ];
    const retainedSet = new Set(retainedNames);
    writeTutorialDemoOwnership(
      scope,
      ownerId,
      retainedNames,
      latestOwnership.lastActiveAt,
      (latestOwnership.pendingNames ?? []).filter(name => retainedSet.has(name)),
    );
    return [...protectedNames, ...remaining];
  }, [deleteTutorialGraphs]);

  // The storage prefix follows the session, which lags the pinned connection
  // during a switch or the bootstrap restore. Tutorial graphs are only recorded
  // when both name the same connection, and requests are then pinned to the
  // prefix's connection explicitly so a later session change cannot redirect them.
  const readTutorialConnection = useCallback((requireCapabilities = true): TutorialConnection | null => {
    const scope = getConnectionPrefix();
    if (!scope || !sessionSyncedRef.current || connectionSwitchGate.pending > 0 || graphReadGate.capture() === null) return null;
    const cid = prefixConnectionIdRef.current;
    const capabilities = tutorialGraphCapabilitiesRef.current;
    if (requireCapabilities && (!capabilities.ready || capabilities.connectionId !== cid)) return null;
    const pinned = getActiveConnectionIdGlobal();
    if (pinned !== null && pinned !== cid) return null;
    return { cid, scope };
  }, [connectionSwitchGate, graphReadGate]);

  const isTutorialConnectionCurrent = useCallback((connection: TutorialConnection, epoch: number): boolean => {
    const current = readTutorialConnection();
    return getConnectionEpoch() === epoch
      && current !== null
      && current.scope === connection.scope
      && current.cid === connection.cid;
  }, [readTutorialConnection]);

  const waitForTutorialConnection = useCallback(async (requireCapabilities = true, requireRecovery = false): Promise<TutorialConnection> => {
    const deadline = Date.now() + TUTORIAL_CONNECTION_TIMEOUT_MS;
    for (;;) {
      const connection = readTutorialConnection(requireCapabilities);
      if (connection && (!requireRecovery || tutorialRecoveryReadyRef.current)) return connection;
      const capabilities = tutorialGraphCapabilitiesRef.current;
      if (requireCapabilities && capabilities.failed && capabilities.connectionId === prefixConnectionIdRef.current) {
        throw new Error("Could not verify graph capabilities for tutorial setup or cleanup");
      }
      if (Date.now() >= deadline) throw new Error("The connection did not finish switching in time for the tutorial");
      await new Promise(resolve => { window.setTimeout(resolve, TUTORIAL_CONNECTION_POLL_MS); });
    }
  }, [readTutorialConnection]);

  const notifyPendingTutorialOwnership = useCallback((ownership: TutorialDemoOwnership) => {
    if ((ownership.pendingNames ?? ownership.names).length === 0) return;
    const noticeKey = `${ownership.scope}tutorialPendingOwnershipNotice`;
    if (window.sessionStorage.getItem(noticeKey)) return;
    toast({
      title: "Tutorial samples retained",
      description: "Some earlier tutorial creations could not be confirmed. Their names were retained for manual verification and will not be deleted by the app.",
    });
    window.sessionStorage.setItem(noticeKey, "true");
  }, [toast]);

  const reclaimAbandonedTutorialGraphs = useCallback(async (connection: TutorialConnection, ownerId: string): Promise<number> => {
    const epoch = getConnectionEpoch();
    const isCurrent = () => {
      const current = readTutorialConnection(false);
      return getConnectionEpoch() === epoch && current?.scope === connection.scope && current.cid === connection.cid;
    };
    let reclaimed = 0;
    let cleanupFailed = false;
    for (const otherOwnerId of getOtherTutorialDemoOwnerIds(connection.scope, ownerId)) {
      if (!isCurrent()) break;
      const cleanup = async () => {
        if (!isCurrent()) return;
        const ownership = readTutorialDemoOwnership(connection.scope, otherOwnerId);
        const reclaimable = getTutorialDemoReclaimableNames(ownership);
        notifyPendingTutorialOwnership(ownership);
        if (reclaimable.length === 0) return;

        const remaining = await cleanupAndPersistTutorialGraphs(connection.scope, connection.cid, otherOwnerId, reclaimable);
        reclaimed += reclaimable.length - remaining.length;
        if (remaining.length > 0) cleanupFailed = true;
      };
      try {
        if (canLockTutorialDemoOwners()) {
          await withTutorialDemoOwnerLock(otherOwnerId, cleanup);
        } else {
          const ownership = readTutorialDemoOwnership(connection.scope, otherOwnerId);
          if (ownership.lastActiveAt === undefined) {
            // Give legacy records a full inactivity window rather than guessing
            // whether a page created before heartbeat support is still running.
            writeTutorialDemoOwnership(
              connection.scope,
              otherOwnerId,
              ownership.names,
              Date.now(),
              ownership.pendingNames,
            );
          } else if (isTutorialDemoOwnershipExpired(ownership)) {
            await cleanup();
          }
        }
      } catch (error) {
        cleanupFailed = true;
        console.error(`Failed to reclaim tutorial graphs for owner ${otherOwnerId}`, error);
        if (error instanceof TutorialGraphVerificationError) break;
      }
    }
    if (cleanupFailed) {
      if (isCurrent()) {
        toast({
          title: "Tutorial cleanup failed",
          description: "Some previous tutorial samples could not be verified and were retained for safety. Cleanup will be retried on your next visit.",
        });
      }
    }
    return reclaimed;
  }, [cleanupAndPersistTutorialGraphs, readTutorialConnection, notifyPendingTutorialOwnership, toast]);

  useEffect(() => {
    if (status !== "authenticated" || !prefixReady || switchPending || !tutorialDecided || tutorialRecoveryKey === null) return undefined;
    let cancelled = false;
    const epoch = getConnectionEpoch();
    void (async () => {
      try {
        const earlyScope = getConnectionPrefix();
        const earlyOwnerId = await getTutorialDemoOwnerId();
        if (cancelled) return;
        if (earlyScope && readTutorialDemoOwnership(earlyScope, earlyOwnerId).names.length === 0
          && getOtherTutorialDemoOwnerIds(earlyScope, earlyOwnerId).length === 0
          && !tutorialDemoLoadsRef.current.has(JSON.stringify([earlyScope, earlyOwnerId]))) return;
        const connection = await waitForTutorialConnection(false);
        if (cancelled) return;
        const { scope, cid } = connection;
        const isCurrent = () => !cancelled && getConnectionEpoch() === epoch && getConnectionPrefix() === scope && getActiveConnectionIdGlobal() === cid;
        const recoveryKey = JSON.stringify([scope, cid]);
        await queueTutorialDemoRecovery(tutorialRecoveryLoadsRef.current, recoveryKey, async () => {
          const ownerId = await getTutorialDemoOwnerId();
          if (!isCurrent()) return;
          if (!tutorialOpen) {
            const pendingSetup = tutorialDemoLoadsRef.current.get(JSON.stringify([scope, ownerId]));
            if (pendingSetup) {
              await waitForTutorialDemoLoad(pendingSetup, TUTORIAL_CONNECTION_TIMEOUT_MS);
            }
            if (!isCurrent()) return;
          }
          const ownership = readTutorialDemoOwnership(scope, ownerId);
          notifyPendingTutorialOwnership(ownership);
          if (ownership.names.length === 0 && getOtherTutorialDemoOwnerIds(scope, ownerId).length === 0) return;
          const verified = await waitForTutorialConnection();
          if (!isCurrent() || verified.scope !== scope || verified.cid !== cid) return;
          if (!tutorialOpen) {
            const reclaimable = getTutorialDemoReclaimableNames(ownership);
            if (reclaimable.length > 0) {
              const remaining = await cleanupAndPersistTutorialGraphs(scope, cid, ownerId, reclaimable);
              if (remaining.length > 0 && isCurrent()) {
                toast({
                  title: "Tutorial cleanup failed",
                  description: "Some previous tutorial samples could not be verified and were retained for safety. Cleanup will be retried on your next visit.",
                });
              }
            }
          }
          if (isCurrent()) await reclaimAbandonedTutorialGraphs(connection, ownerId);
        });
      } catch (error) {
        console.error("Failed to reclaim abandoned tutorial graphs", error);
        if (!cancelled && getConnectionEpoch() === epoch) toast({ title: "Tutorial cleanup failed", description: "Could not clean up abandoned tutorial samples. Cleanup will be retried on your next visit." });
      } finally {
        if (!cancelled && getConnectionEpoch() === epoch) setTutorialRecoveredKey(tutorialRecoveryKey);
      }
    })();
    return () => { cancelled = true; };
  }, [status, prefixReady, switchPending, prefixConnectionId, tutorialDecided, tutorialOpen, tutorialRecoveryKey, waitForTutorialConnection, cleanupAndPersistTutorialGraphs, reclaimAbandonedTutorialGraphs, notifyPendingTutorialOwnership, toast]);

  useEffect(() => {
    if (status !== "authenticated" || !prefixReady || switchPending || !tutorialOpen || !tutorialRecoveryReady) return undefined;
    let cancelled = false;
    let heartbeat: number | undefined;
    void (async () => {
      try {
        const ownerId = await getTutorialDemoOwnerId();
        if (cancelled) return;
        // The session sync may still be running; keep renewing once the connection is readable.
        let connection: TutorialConnection | null = null;
        let renewals = 0;
        const renew = () => {
          if (tutorialSampleActivationRef.current !== tutorialActivationRef.current) return;
          const current = readTutorialConnection(false);
          if (!current) return;
          connection ??= current;
          if (current.scope !== connection.scope || current.cid !== connection.cid) return;
          const ownership = readTutorialDemoOwnership(connection.scope, ownerId);
          if (ownership.names.length > 0) writeTutorialDemoOwnership(connection.scope, ownerId, ownership.names);
          // Best effort and not tied to ownership: a missed renewal only lets abandoned graphs expire sooner.
          if (ownership.names.length > 0 && renewals++ % TUTORIAL_DEMO_GRAPH_TTL_REFRESH_EVERY === 0) {
            void refreshTutorialDemoGraphTtl(ownership.names, connection.cid);
          }
        };
        renew();
        heartbeat = window.setInterval(() => {
          try {
            renew();
          } catch (error) {
            console.error("Failed to renew tutorial graph ownership", error);
            toast({ title: "Tutorial cleanup failed", description: "Could not renew ownership of tutorial samples. Please reload the app." });
          }
        }, 60_000);
      } catch (error) {
        console.error("Failed to renew active tutorial ownership", error);
        if (!cancelled) toast({ title: "Tutorial cleanup failed", description: "Could not renew ownership of tutorial samples. Please reload the app." });
      }
    })();
    return () => {
      cancelled = true;
      window.clearInterval(heartbeat);
    };
  }, [status, prefixReady, switchPending, activeConnectionId, prefixConnectionId, tutorialRecoveryKey, tutorialOpen, tutorialRecoveryReady, readTutorialConnection, toast]);

  const handleLoadDemoGraphs = useCallback(async (): Promise<DemoLoadOutcome> => {
    if (isReadOnlyRef.current) return { status: "cancelled" };
    const activation = tutorialActivationRef.current;
    const { cid, scope } = await waitForTutorialConnection(true, true).catch(error => {
      console.error("Could not verify the tutorial connection", error);
      toast({
        title: "Tutorial unavailable",
        description: "Could not verify graph capabilities. Check the connection and permissions before retrying.",
        variant: "destructive",
      });
      throw error;
    });
    const startEpoch = getConnectionEpoch();
    const isCurrent = () => !isReadOnlyRef.current && activation.open && tutorialActivationRef.current === activation && isTutorialConnectionCurrent({ cid, scope }, startEpoch);
    const ownerId = await getTutorialDemoOwnerId();
    if (!isCurrent()) return { status: "cancelled" };
    const loadKey = JSON.stringify([scope, ownerId]);
    const existingLoad = tutorialDemoLoadsRef.current.get(loadKey);
    if (existingLoad) {
      try {
        return await waitForTutorialDemoLoad(existingLoad, TUTORIAL_CONNECTION_TIMEOUT_MS);
      } catch (error) {
        console.error("Tutorial replay could not finish the pending setup", error);
        if (isCurrent()) toast({
          title: "Tutorial unavailable",
          description: "An earlier tutorial setup is still pending. Its ownership was retained; try again after it finishes.",
          variant: "destructive",
        });
        throw error;
      }
    }

    const load = runTutorialDemoLoadOnce(tutorialDemoLoadsRef.current, loadKey, async (): Promise<DemoLoadOutcome> => {
    if (!isCurrent()) return { status: "cancelled" };
    let demoGraphNames: string[] = [];

    // Read once: the failure path has to put this back, and the state setter
    // below is not readable synchronously.
    const urlParams = window.location.search;

    // Pinned to `cid` and exact recorded names: cleanup never infers ownership
    // from a graph-name prefix.
    const dropDemoGraphs = async () => {
      const remaining = await cleanupAndPersistTutorialGraphs(scope, cid, ownerId, demoGraphNames);
      if (demoGraphNamesRef.current === demoGraphNames) demoGraphNamesRef.current = remaining;
      return remaining;
    };

    // Undoes the address bar and the snapshot this attempt took, so whoever
    // comes next reads the URL the user arrived with, not the stripped one.
    const restorePreTutorialState = () => {
      if (getConnectionEpoch() !== startEpoch) return;
      if (urlParams) window.history.replaceState(null, "", `${window.location.pathname}${urlParams}`);
      setUserGraphsBeforeTutorial([]);
      setUserGraphBeforeTutorial("");
      setUrlParamsBeforeTutorial("");
    };

    try {
      let ownership = readTutorialDemoOwnership(scope, ownerId);
      let currentGraphs = await fetchTutorialGraphList(cid);
      if (!isCurrent()) {
        restorePreTutorialState();
        return { status: "cancelled" };
      }

      const reclaimedOwnerships = await reclaimAbandonedTutorialGraphs({ cid, scope }, ownerId);
      if (!isCurrent()) {
        restorePreTutorialState();
        return { status: "cancelled" };
      }
      if (reclaimedOwnerships > 0) {
        currentGraphs = await fetchTutorialGraphList(cid);
        if (!isCurrent()) {
          restorePreTutorialState();
          return { status: "cancelled" };
        }
      }

      if (ownership.names.length > 0) {
        const reclaimable = getTutorialDemoReclaimableNames(ownership);
        if (reclaimable.length > 0) {
          const remaining = await cleanupAndPersistTutorialGraphs(scope, cid, ownerId, reclaimable);
          demoGraphNamesRef.current = remaining;
          if (remaining.length > 0 && isCurrent()) {
            toast({
              title: "Tutorial cleanup failed",
              description: "Some previous tutorial samples could not be removed. Their ownership was retained for retry.",
            });
          }
        }
        if (!isCurrent()) {
          restorePreTutorialState();
          return { status: "cancelled" };
        }
        currentGraphs = await fetchTutorialGraphList(cid);
        if (!isCurrent()) {
          restorePreTutorialState();
          return { status: "cancelled" };
        }
      }

      ownership = readTutorialDemoOwnership(scope, ownerId);
      const recordedTutorialNames = getRecordedTutorialDemoNames(scope, ownerId);
      demoGraphNames = pickTutorialDemoGraphNames(
        makeTutorialDemoGraphSuffix,
        name => currentGraphs.names.includes(name) || recordedTutorialNames.has(name),
      );
      // Old failures must not inherit the new tutorial's heartbeat or lease.
      if (ownership.names.length > 0) {
        const retiredOwnerId = `${ownerId}-retired-${makeTutorialDemoGraphSuffix()}`;
        setConnectionItem(tutorialDemoOwnershipKey(retiredOwnerId), JSON.stringify({ ...ownership, ownerId: retiredOwnerId }));
      }
      writeTutorialDemoOwnership(scope, ownerId, demoGraphNames, Date.now(), demoGraphNames);
      tutorialSampleActivationRef.current = activation;
      demoGraphNamesRef.current = demoGraphNames;
      tutorialConnectionRef.current = { cid, scope };

      // Snapshot the fresh verified list, excluding only exact graphs recorded
      // as tutorial-owned when a prior cleanup could not remove them.
      const userGraphs = currentGraphs.opts.filter(name => !recordedTutorialNames.has(name));
      setUserGraphsBeforeTutorial(userGraphs);
      setUserGraphBeforeTutorial(userGraphs.includes(graphName) ? graphName : "");
      setUrlParamsBeforeTutorial(urlParams);

      // Clear the visible URL params for the tutorial, but push a new history
      // entry (rather than replacing) so the user's pre-tutorial URL stays in
      // the back stack and the browser Back button returns to it.
      window.history.pushState(null, "", window.location.pathname);

      // Reset layout to force for a clean tutorial experience
      setLayout('force');
      setDirection('');

      // Create social demo graph
      const socialQuery = `
        CREATE 
          (alice:Person {name: 'Alice', age: 30, role: 'CEO'}),
          (bob:Person {name: 'Bob', age: 25, role: 'VP Engineering'}),
          (charlie:Person {name: 'Charlie', age: 35, role: 'VP Marketing'}),
          (diana:Person {name: 'Diana', age: 28, role: 'VP Sales'}),
          (eve:Person {name: 'Eve', age: 26, role: 'Developer'}),
          (frank:Person {name: 'Frank', age: 31, role: 'Developer'}),
          (grace:Person {name: 'Grace', age: 29, role: 'Designer'}),
          (heidi:Person {name: 'Heidi', age: 27, role: 'Analyst'}),
          (ivan:Person {name: 'Ivan', age: 33, role: 'Sales Rep'}),
          (alice)-[:MANAGES]->(bob),
          (alice)-[:MANAGES]->(charlie),
          (alice)-[:MANAGES]->(diana),
          (bob)-[:MANAGES]->(eve),
          (bob)-[:MANAGES]->(frank),
          (charlie)-[:MANAGES]->(grace),
          (charlie)-[:MANAGES]->(heidi),
          (diana)-[:MANAGES]->(ivan),
          (alice)-[:KNOWS {since: 2015}]->(bob),
          (alice)-[:KNOWS {since: 2018}]->(charlie),
          (bob)-[:KNOWS {since: 2020}]->(diana),
          (charlie)-[:KNOWS {since: 2017}]->(diana),
          (eve)-[:KNOWS {since: 2021}]->(frank)
      `;

      // Create social-test demo graph
      const socialTestQuery = `
      CREATE 
      (eve:Person {name: 'Eve', age: 32}),
      (frank:Person {name: 'Frank', age: 29}),
      (eve)-[:FOLLOWS]->(frank)
      `;

      // allSettled, not all: a rejection from one load would leave the other
      // still streaming, and in FalkorDB any query re-creates its graph — so a
      // rollback delete issued while that create is in flight gets undone by it.
      // The demo queries are internal setup, so silence the SSE parse detail and
      // report the failure once below.
      const loads = await Promise.allSettled([
        getSSEGraphResult(`/api/graph/${prepareArg(demoGraphNames[0])}?query=${prepareArg(socialQuery)}`, silentToast, setIndicator, { connectionId: cid, method: "POST", allowTutorialCreation: true, ttl: TUTORIAL_DEMO_GRAPH_TTL_SECONDS }),
        getSSEGraphResult(`/api/graph/${prepareArg(demoGraphNames[1])}?query=${prepareArg(socialTestQuery)}`, silentToast, setIndicator, { connectionId: cid, method: "POST", allowTutorialCreation: true, ttl: TUTORIAL_DEMO_GRAPH_TTL_SECONDS })
      ]);

      const failedLoad = loads.find((load): load is PromiseRejectedResult => load.status === "rejected");

      const ownershipKey = `${scope}${tutorialDemoOwnershipKey(ownerId)}`;
      const storedOwnership = window.localStorage.getItem(ownershipKey);
      if (storedOwnership === null) throw new Error("Tutorial setup lost its ownership record");
      // Completion belongs to the validated creation scope, even after switching away.
      ownership = completeTutorialDemoGraphSetup(
        storedOwnership, scope, ownerId,
        demoGraphNames.filter((_, index) => loads[index].status === "fulfilled"),
      );
      window.localStorage.setItem(ownershipKey, JSON.stringify(ownership));

      if (failedLoad) {
        throw failedLoad.reason;
      }

      if (!isCurrent()) {
        // The requests stay pinned to the original connection; do not restore
        // its state into the connection that has since become active.
        await dropDemoGraphs();

        // The retry re-reads window.location.search, which is stripped by now.
        restorePreTutorialState();

        return { status: "cancelled" };
      }

      // A refresh that started before the tutorial opened is exempt from the
      // tutorialOpen guard and would put the user's graphs back in the list.
      supersedeGraphRefreshes();

      // Update graph list to only show demo graphs
      setGraphNames(demoGraphNames);
      handleSetGraphName("");
      setHistoryQuery(prev => ({ ...prev, query: "", currentQuery: defaultQueryHistory.currentQuery }));
      setGraph(Graph.empty());
      setData({ nodes: [], links: [] });

      return { status: "loaded", graphName: demoGraphNames[0] };
    } catch (error) {
      if (!isCurrent()) {
        restorePreTutorialState();
        return { status: "cancelled" };
      }

      console.error("Failed to load demo graphs", error);
      toast({
        title: "Error",
        description: "Failed to load demo graphs",
        variant: "destructive",
      });

      // The tutorial's failure path closes without running handleCleanupDemoGraphs,
      // so the history entry and the snapshot taken above would otherwise strand
      // the user on a stripped URL with a stale pre-tutorial state.
      restorePreTutorialState();

      // The tutorial takes a resolved promise as a loaded dataset and walks the
      // user into steps that query it, so a failure has to reach it.
      if (demoGraphNames.length > 0 && demoGraphNamesRef.current === demoGraphNames) {
        try {
          const remaining = await dropDemoGraphs();
          if (remaining.length > 0) {
            toast({
              title: "Tutorial cleanup failed",
              description: "Some tutorial samples may remain. Their ownership was retained because setup completion could not be verified.",
            });
          }
        } catch (cleanupError) {
          console.error("Failed to roll back tutorial graphs after the original load error", cleanupError);
          toast({ title: "Tutorial cleanup failed", description: "Some tutorial samples may remain. Cleanup will be retried on your next visit." });
        }
      }
      throw error;
    }
    });

    // Bounded like Replay so a stalled CREATE closes the tutorial instead of
    // parking it on step 0; the load stays tracked and a late completion sees
    // the closed activation and drops its samples.
    try {
      return await waitForTutorialDemoLoad(load, TUTORIAL_CONNECTION_TIMEOUT_MS);
    } catch (error) {
      if (error instanceof TutorialDemoLoadPendingError) {
        console.error("Tutorial setup did not finish in time", error);
        if (isCurrent()) toast({
          title: "Tutorial unavailable",
          description: "Tutorial setup is taking too long. Its ownership was retained; try again later.",
          variant: "destructive",
        });
      }
      throw error;
    }
  }, [graphName, toast, supersedeGraphRefreshes, cleanupAndPersistTutorialGraphs, handleSetGraphName, setHistoryQuery, waitForTutorialConnection, isTutorialConnectionCurrent, reclaimAbandonedTutorialGraphs, fetchTutorialGraphList]);

  const cleanupDemoGraphs = useCallback(async (activation: TutorialActivation) => {
    const startEpoch = getConnectionEpoch();
    const connection = tutorialConnectionRef.current;
    tutorialConnectionRef.current = null;
    let restoredGraphs: string[] | undefined;

    // Delete against the pair the graphs were created in. While storage points
    // at another connection the record cannot be verified, so it is left in
    // place for the next tutorial in that scope to reclaim.
    if (connection && getConnectionPrefix() === connection.scope) {
      let hasPendingOwnership = false;
      try {
        const ownerId = await getTutorialDemoOwnerId();
        const ownership = readTutorialDemoOwnership(connection.scope, ownerId);
        const reclaimable = getTutorialDemoReclaimableNames(ownership);
        hasPendingOwnership = (ownership.pendingNames ?? ownership.names).length > 0;
        try {
          notifyPendingTutorialOwnership(ownership);
        } catch (error) {
          console.error("Failed to notify about pending tutorial ownership", error);
        }
        const remaining = await cleanupAndPersistTutorialGraphs(connection.scope, connection.cid, ownerId, reclaimable);
        const reclaimableSet = new Set(reclaimable);
        demoGraphNamesRef.current = [...ownership.names.filter(name => !reclaimableSet.has(name)), ...remaining];
        if (remaining.length > 0) throw new Error("Some tutorial graphs could not be removed");
        await reclaimAbandonedTutorialGraphs(connection, ownerId);
      } catch (error) {
        console.error("Failed to cleanup demo graphs", error);
        toast({
          title: "Tutorial cleanup failed",
          description: hasPendingOwnership
            ? "Some confirmed tutorial samples may remain and cleanup will be retried on your next visit. Unconfirmed samples were retained for manual verification and will not be deleted by the app."
            : "Some tutorial samples may remain. Cleanup will be retried on your next visit.",
        });
      }
      try {
        const ownerId = await getTutorialDemoOwnerId();
        const verified = await fetchTutorialGraphList(connection.cid);
        const recordedTutorialNames = getRecordedTutorialDemoNames(connection.scope, ownerId);
        restoredGraphs = (userGraphsBeforeTutorial ?? [])
          .filter(name => verified.opts.includes(name) && !recordedTutorialNames.has(name));
      } catch (error) {
        console.error("Could not verify the graphs to restore after the tutorial", error);
        toast({
          title: "Tutorial cleanup failed",
          description: hasPendingOwnership
            ? "Could not verify your graph list. It will be refreshed before restoring a selection. Unconfirmed samples were retained for manual verification and will not be deleted by the app."
            : "Could not verify your graph list. It will be refreshed before restoring a selection.",
        });
      }
    } else if (connection) {
      console.error("Tutorial graph cleanup skipped: storage no longer matches the tutorial's connection; retaining its ownership record");
    }

    if (getConnectionEpoch() !== startEpoch || tutorialActivationRef.current !== activation) return;

    // Clear current graph to avoid showing deleted demo graph. Build the empty
    // graph with the real toast/setIndicator callbacks up front so its GraphInfo
    // isn't left with Graph.empty()'s console.error fallbacks (setGraphInfo only
    // mutates the current graph, not this newly queued one).
    setGraph(Graph.empty(undefined, undefined, undefined, GraphInfo.empty(toast, setIndicator)));
    setData({ nodes: [], links: [] });

    if (userGraphBeforeTutorial && restoredGraphs?.includes(userGraphBeforeTutorial)) {
      handleSetGraphName(userGraphBeforeTutorial);
      setHistoryQuery(prev => ({ ...prev, query: "", currentQuery: defaultQueryHistory.currentQuery }));
    } else if (restoredGraphs?.length === 1) {
      const restoredName = restoredGraphs[0];
      handleSetGraphName(restoredName);

      // Run default query for the graph if enabled
      if (runDefaultQuery && defaultQuery) {
        window.setTimeout(() => {
          if (getConnectionEpoch() === startEpoch && tutorialActivationRef.current === activation && graphNameRef.current === restoredName) runQuery(defaultQuery, restoredName, { allowTutorialCreation: false });
        }, 150);
      } else {
        setHistoryQuery(prev => ({ ...prev, query: "", currentQuery: defaultQueryHistory.currentQuery }));
      }
    } else {
      handleSetGraphName("");
      setHistoryQuery(prev => ({ ...prev, query: "", currentQuery: defaultQueryHistory.currentQuery }));
    }

    // The deletes above make every refresh still in flight stale, demo graphs
    // included; this restored list is the confirmed one.
    supersedeGraphRefreshes();

    setGraphNames(restoredGraphs);
    graphNamesPublishedRef.current = restoredGraphs !== undefined;
    setGraphNamesLoaded(restoredGraphs !== undefined);
    setUserGraphsBeforeTutorial([]);
    setUserGraphBeforeTutorial("");

    // Restore URL params that were active before the tutorial
    if (urlParamsBeforeTutorial) {
      window.history.replaceState(null, "", `${window.location.pathname}${urlParamsBeforeTutorial}`);
    }
    setUrlParamsBeforeTutorial("");
  }, [runQuery, runDefaultQuery, defaultQuery, toast, userGraphBeforeTutorial, userGraphsBeforeTutorial, urlParamsBeforeTutorial, supersedeGraphRefreshes, cleanupAndPersistTutorialGraphs, fetchTutorialGraphList, handleSetGraphName, setHistoryQuery, reclaimAbandonedTutorialGraphs, notifyPendingTutorialOwnership]);

  const handleCleanupDemoGraphs = useCallback(async () => {
    const activation = tutorialActivationRef.current;
    tutorialClosingActivationRef.current = activation;
    try {
      await cleanupDemoGraphs(activation);
    } finally {
      if (tutorialClosingActivationRef.current === activation) tutorialClosingActivationRef.current = null;
    }
  }, [cleanupDemoGraphs]);

  return (
    <ThemeProvider attribute="class" storageKey="theme" defaultTheme="system" disableTransitionOnChange nonce={nonce}>
      <LoginVerification>
        <BrowserSettingsContext.Provider value={browserSettingsContext}>
          <GraphContext.Provider value={graphContext}>
            <GraphInfoProvider syncRef={graphInfoSyncRef} pendingRef={graphInfoPendingRef}>
              <HistoryQueryContext.Provider value={historyQueryContext}>
                <IndicatorContext.Provider value={indicatorContext}>
                  <QueryLoadingContext.Provider value={queryLoadingContext}>
                    <DiagnosticsContext.Provider value={diagnosticsContext}>
                      <ForceGraphContext.Provider value={forceGraphContext}>
                        <TableViewContext.Provider value={tableViewContext}>
                          <ConnectionContext.Provider value={connectionContext}>
                            <UDFContext.Provider value={udfContext}>
                              <CypherLanguageContext.Provider value={cypherLanguageContext}>
                                <CsvLoadContext.Provider value={csvLoadContext}>
                                  <AiFixContext.Provider value={aiFixContext}>
                                    <GraphTabsContext.Provider value={graphTabsContext}>
                                      {
                                        viewportResolved
                                          ? <ProviderLayout
                                            panelRef={panelRef}
                                            customizingLabel={customizingLabel}
                                            setCustomizingLabel={setCustomizingLabel}
                                            tutorialOpen={tutorialOpen}
                                            tutorialKey={tutorialActivationRef.current.id}
                                            tutorialDecided={tutorialDecided}
                                            onCloseTutorial={handleCloseTutorial}
                                            onLoadDemoGraphs={handleLoadDemoGraphs}
                                            onCleanupDemoGraphs={handleCleanupDemoGraphs}
                                            showUDF={showUDF}
                                          >
                                            {children}
                                          </ProviderLayout>
                                          : <div className="h-full w-full bg-background" />
                                      }
                                    </GraphTabsContext.Provider>
                                    <AiFixDialogs />
                                  </AiFixContext.Provider>
                                </CsvLoadContext.Provider>
                              </CypherLanguageContext.Provider>
                            </UDFContext.Provider>
                          </ConnectionContext.Provider>
                        </TableViewContext.Provider>
                      </ForceGraphContext.Provider>
                    </DiagnosticsContext.Provider>
                  </QueryLoadingContext.Provider>
                </IndicatorContext.Provider>
              </HistoryQueryContext.Provider>
            </GraphInfoProvider>
          </GraphContext.Provider>
        </BrowserSettingsContext.Provider>
      </LoginVerification>
    </ThemeProvider>
  );
}

export default function NextAuthProvider({ children, nonce }: { children: React.ReactNode; nonce?: string }) {
  return (
    <SessionProvider basePath="/api/auth">
      <Suspense fallback={null}>
        <AppRouterProvider>
          <ProvidersWithSession nonce={nonce}>{children}</ProvidersWithSession>
        </AppRouterProvider>
      </Suspense>
    </SessionProvider>
  );
}
