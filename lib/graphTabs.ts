import type { CanvasDimension, HierarchyDirection, LayoutMode, RadialDirection, TwoDViewportState } from "@falkordb/canvas";
import type { CustomizingRef, Tab } from "./utils";

/**
 * The parts of a canvas view that live on the canvas rather than in React
 * state, so they have to be sampled at write time instead of mirrored on every
 * render. The graph view and the schema view each keep their own copy.
 */
export type ViewTabMeta = {
    /** Zoom and center, so a rebuilt view lands where the user left it. */
    viewport?: TwoDViewportState;
    /** The picked element, in whatever form the view can resolve it again. */
    selected?: string;
    /** Canvas layout mode, and the direction it is arranged in. */
    layout?: string;
    direction?: string;
    /** Whether the canvas shows the graph in 2D or 3D. */
    dimension?: string;
    /** Canvas view toggles: simulation, pin-on-drag and focus mode. */
    animation?: boolean;
    pinned?: boolean;
    dimmed?: boolean;
    /** Toolbar search/filter panel open. */
    expand?: boolean;
    /** Side panel (graph info / selected element) expanded. */
    panelOpen?: boolean;
};

/** What only the graph view has. */
export type GraphViewMeta = ViewTabMeta & {
    /** Kind and name of the label or relationship whose style panel is open inside the graph info panel. */
    customizing?: CustomizingRef;
};

/**
 * The schema view is derived from the graph, so it has no query, no results and
 * no graph info of its own — only the view state it shares with the graph.
 */
export type SchemaViewMeta = ViewTabMeta;

/** Everything a tab remembers, split by the view it belongs to. */
export type GraphTabMeta = {
    graph: GraphViewMeta;
    schema: SchemaViewMeta;
    /**
     * Chat panel open. It belongs to the tab rather than to either view: its
     * messages are keyed by tab id + graph name, not by view.
     */
    chatOpen?: boolean;
};
/**
 * The serializable part of a working context — what the tab strip shows and
 * what survives a page reload. Enough to rebuild the context from scratch:
 * re-run `query` against `graphName`, then restore the metadata around it.
 */
export type GraphTab = GraphTabMeta & {
    id: string;
    graphName: string;
    query: string;
    view: Tab;
    /** User-supplied label. Falls back to the graph name when unset. */
    name?: string;
    /**
     * Opened from a share link and not run since. Rebuilding the tab loads its
     * graph and query text but leaves running it to the user: a link must not
     * execute someone else's query on open, nor on every reload after. Cleared
     * by the first query the user runs in the tab.
     */
    awaitingRun?: true;
};

export type TabsState = {
    tabs: GraphTab[];
    activeTabId: string;
};

/** Connection-scoped key the whole strip is stored under. */
export const TABS_STORAGE_KEY = "graph-tabs";

/**
 * Namespace for connection-scoped keys that belong to a single tab, e.g.
 * `tab-<id>-chat-<graphName>`. Closing the tab wipes the whole namespace.
 */
export const TAB_SCOPE_PREFIX = "tab-";

/** Builds the scoped storage key for `key` within `tabId`'s namespace. */
export const tabScopedKey = (tabId: string, key: string) => `${TAB_SCOPE_PREFIX}${tabId}-${key}`;

/**
 * Bounds for the "Max Tabs" user-experience setting. The floor keeps the strip
 * useful, the ceiling keeps each tab wide enough to read its label.
 */
export const MIN_GRAPH_TABS = 4;
export const MAX_GRAPH_TABS = 10;
export const DEFAULT_GRAPH_TABS = 8;

/** Keeps a stored or user-supplied limit inside the supported range. */
export const clampMaxTabs = (value: number): number => (
    Number.isFinite(value)
        ? Math.min(Math.max(Math.round(value), MIN_GRAPH_TABS), MAX_GRAPH_TABS)
        : DEFAULT_GRAPH_TABS
);

const VALID_LAYOUTS: LayoutMode[] = ["force", "tree", "radial"];
const HIERARCHY_DIRECTION_VALUES: HierarchyDirection[] = ["td", "bu", "lr", "rl"];
const RADIAL_DIRECTION_VALUES: RadialDirection[] = ["out", "in"];

/** Falls back to the force layout for anything the canvas would not accept. */
export const normalizeLayout = (value: string | null | undefined): LayoutMode =>
    (value && VALID_LAYOUTS.includes(value as LayoutMode) ? (value as LayoutMode) : "force");

/**
 * Normalizes a stored direction against the resolved layout, so an incompatible
 * combination (e.g. `radial` + `td`) falls back to that layout's own default.
 * The force layout has no direction at all, hence the empty string.
 */
export const normalizeDirection = (layout: LayoutMode, value: string | null | undefined): string => {
    if (layout === "tree") {
        return value && HIERARCHY_DIRECTION_VALUES.includes(value as HierarchyDirection) ? value : "td";
    }
    if (layout === "radial") {
        return value && RADIAL_DIRECTION_VALUES.includes(value as RadialDirection) ? value : "out";
    }
    return "";
};

/** Falls back to 2D for anything the canvas would not accept. */
export const normalizeDimension = (value: string | null | undefined): CanvasDimension =>
    (value === "3d" ? "3d" : "2d");

/** `gap-1` on the tab strip, and the add button's 16px icon inside `p-1`. */
const STRIP_GAP = 4;
const ADD_BUTTON_WIDTH = 24;

/**
 * CSS width cap for a single tab pill. A full strip has to fit `maxTabs` pills,
 * the add button and the gap that precedes each of them. Percentages resolve
 * against the content box, so the strip's own padding is already excluded.
 */
export const tabStripItemWidth = (maxTabs: number): string => {
    const limit = clampMaxTabs(maxTabs);
    return `calc((100% - ${ADD_BUTTON_WIDTH + STRIP_GAP * limit}px) / ${limit})`;
};

/**
 * Id of the placeholder tab that is rendered before the stored strip is read
 * back. Fixed rather than random because the tab id reaches the DOM (test ids),
 * and `crypto.randomUUID()` there is a guaranteed hydration mismatch. The
 * restore effect replaces this tab on mount, so it is never persisted.
 */
export const INITIAL_TAB_ID = "initial";

export const createTab = (): GraphTab => ({
    id: typeof crypto !== "undefined" && crypto.randomUUID
        ? crypto.randomUUID()
        : `tab-${Date.now()}-${Math.random().toString(36).slice(2)}`,
    graphName: "",
    query: "",
    view: "Graph",
    graph: {},
    schema: {},
});

/**
 * Strips the parts of a tab that only make sense while the session is alive.
 *
 * `customizing` names the label or relationship whose style panel is open. That
 * is worth carrying when the user flips between tabs, but not across a reload:
 * the panel renders in place of the graph info label list, so restoring it hides
 * that list behind a panel for an item the reloaded graph may not even have.
 */
export const forStorage = ({ graph, ...tab }: GraphTab): GraphTab => {
    const { customizing, ...rest } = graph;
    return { ...tab, graph: rest };
};

const isViewport = (value: unknown): value is TwoDViewportState => {
    if (typeof value !== "object" || value === null) return false;
    const viewport = value as Record<string, unknown>;
    return typeof viewport.centerX === "number"
        && typeof viewport.centerY === "number"
        && typeof viewport.zoom === "number";
};

const isView = (value: unknown): value is Tab =>
    value === "Graph" || value === "Table" || value === "Metadata" || value === "Schema";

const isGraphTab = (value: unknown): value is GraphTab => {
    if (typeof value !== "object" || value === null) return false;
    const tab = value as Partial<GraphTab>;
    return typeof tab.id === "string"
        && typeof tab.graphName === "string"
        && typeof tab.query === "string"
        && isView(tab.view);
};

const asString = (value: unknown): string | undefined => (typeof value === "string" ? value : undefined);

const asBoolean = (value: unknown): boolean | undefined => (typeof value === "boolean" ? value : undefined);

/** Drops view metadata that did not survive storage intact. */
const normalizeViewMeta = (value: unknown): ViewTabMeta => {
    const meta = (typeof value === "object" && value !== null ? value : {}) as Partial<ViewTabMeta>;

    return {
        viewport: isViewport(meta.viewport) ? meta.viewport : undefined,
        selected: asString(meta.selected),
        layout: asString(meta.layout),
        direction: asString(meta.direction),
        dimension: asString(meta.dimension),
        animation: asBoolean(meta.animation),
        pinned: asBoolean(meta.pinned),
        dimmed: asBoolean(meta.dimmed),
        expand: asBoolean(meta.expand),
        panelOpen: asBoolean(meta.panelOpen),
    };
};

const asCustomizing = (value: unknown): CustomizingRef | undefined => {
    if (typeof value !== "object" || value === null) return undefined;
    const ref = value as Partial<CustomizingRef>;
    if (ref.kind !== "node" && ref.kind !== "edge") return undefined;
    return typeof ref.name === "string" ? { kind: ref.kind, name: ref.name } : undefined;
};

/**
 * Drops metadata that did not survive storage intact, keeping the tab usable.
 * A strip written before the metadata was split per view is flat, so the tab
 * itself doubles as the graph view's metadata.
 */
const normalizeTab = (tab: GraphTab): GraphTab => {
    const graph = (tab.graph ?? tab) as Partial<GraphViewMeta & { chatOpen?: boolean }>;

    return {
        id: tab.id,
        graphName: tab.graphName,
        query: tab.query,
        view: tab.view,
        name: asString(tab.name),
        ...(tab.awaitingRun === true && { awaitingRun: true as const }),
        // Chat used to be stored inside the graph view's metadata.
        chatOpen: asBoolean(tab.chatOpen) ?? asBoolean(graph.chatOpen),
        graph: {
            ...normalizeViewMeta(graph),
            customizing: asCustomizing(graph.customizing),
        },
        schema: normalizeViewMeta(tab.schema),
    };
};

/**
 * Reads a stored strip back, dropping entries that are not usable tabs and
 * metadata that did not survive storage. Returns null when nothing is left,
 * which is the caller's cue to start from a single blank tab.
 */
export const parseStoredTabs = (raw: string | null): TabsState | null => {
    if (!raw) return null;

    try {
        const parsed = JSON.parse(raw) as Partial<TabsState>;
        const tabs = Array.isArray(parsed?.tabs)
            ? parsed.tabs.filter(isGraphTab).map(normalizeTab)
            : [];
        if (tabs.length === 0) return null;

        return { tabs, activeTabId: asString(parsed.activeTabId) ?? "" };
    } catch {
        return null;
    }
};

/**
 * URL params a share link carries. Only what means the same thing on someone
 * else's machine: which graph, which query, which view, and how it is laid
 * out. Viewport, selection and panel state belong to one screen and one
 * session, so they stay behind.
 */
export const SHARE_PARAM_KEYS = ["graph", "query", "view", "layout", "direction"] as const;

/**
 * Longest query, URL-encoded, the address bar carries. The query is the live
 * editor text, so a long script would push the URL past what proxies and Node
 * accept on reload (414/431), and spill a draft into history and logs. Past
 * this the link names the graph and view only.
 */
export const MAX_SHARED_QUERY_LENGTH = 2000;

/**
 * Length of `query` as the address bar carries it. Measured with the same
 * serializer `setUrlParam` writes with — URLSearchParams encodes differently
 * from encodeURIComponent (spaces as `+`, `!'()~` escaped) — which also never
 * throws: a lone surrogate becomes U+FFFD instead of a URIError.
 */
const encodedQueryLength = (query: string) => new URLSearchParams({ query }).toString().length - "query=".length;

/** The portable part of a tab, as a share link hands it over. */
export type SharedTab = Pick<GraphTab, "graphName" | "query" | "view"> & {
    layout?: string;
    direction?: string;
};

/** The view metadata a tab's layout lives in — the schema view keeps its own. */
const layoutMeta = (tab: Pick<GraphTab, "view" | "graph" | "schema">): ViewTabMeta =>
    (tab.view === "Schema" ? tab.schema : tab.graph);

/**
 * The share params for `tab`, one per `SHARE_PARAM_KEYS` entry, `undefined`
 * where the tab has nothing to say — all of them for a tab without a graph,
 * which has nothing to open. The address bar carries these next to
 * `?tab=`, so a URL copied straight out of it opens for anyone. A link with
 * the params and no `?tab=` works too — `parseSharedTab` reads either. A
 * query longer than `MAX_SHARED_QUERY_LENGTH` stays behind.
 */
export const shareParams = (tab: GraphTab): Record<(typeof SHARE_PARAM_KEYS)[number], string | undefined> => {
    if (!tab.graphName) {
        return { graph: undefined, query: undefined, view: undefined, layout: undefined, direction: undefined };
    }
    const { layout, direction } = layoutMeta(tab);
    return {
        graph: tab.graphName,
        query: tab.query && encodedQueryLength(tab.query) <= MAX_SHARED_QUERY_LENGTH ? tab.query : undefined,
        view: tab.view,
        layout: layout || undefined,
        direction: direction || undefined,
    };
};

/** Layout and direction of each view as the canvas shows them right now. */
export type LiveLayout = Record<"graph" | "schema", Pick<ViewTabMeta, "layout" | "direction">>;

/**
 * `tab` with its layout and direction taken from the live canvas. The tab's
 * own copy is only refreshed when the strip is saved and read back, so the
 * address bar would otherwise keep sharing the layout the tab was opened with.
 * A view that reports nothing yet keeps what the tab has.
 */
export const withLiveLayout = (tab: GraphTab, live: LiveLayout): GraphTab => {
    const merge = (meta: ViewTabMeta, { layout, direction }: LiveLayout["graph"]): ViewTabMeta => ({
        ...meta,
        layout: layout ?? meta.layout,
        direction: direction ?? meta.direction,
    });
    return { ...tab, graph: merge(tab.graph, live.graph), schema: merge(tab.schema, live.schema) };
};

/**
 * Reads a share link back. Null unless it names a graph — without one there is
 * nothing to open. An unknown view falls back to the graph view.
 */
export const parseSharedTab = (search: string): SharedTab | null => {
    const params = new URLSearchParams(search);
    const graphName = params.get("graph");
    if (!graphName) return null;

    const view = params.get("view");

    return {
        graphName,
        query: params.get("query") ?? "",
        view: isView(view) ? view : "Graph",
        layout: params.get("layout") ?? undefined,
        direction: params.get("direction") ?? undefined,
    };
};

/** A tab the user has put nothing into — no graph, no query, no name — so nothing is lost by filling it. */
const isBlank = (tab: GraphTab) => !tab.graphName && !tab.query && !tab.name;

/**
 * Opens a shared tab on top of the stored strip. A tab that already holds the
 * same graph and query is reused — opening your own link must not duplicate
 * it. Failing that, a blank tab takes the shared context, the active one first:
 * a strip is never empty, so a visitor who has not done anything yet would
 * otherwise land on the link next to a leftover "New tab". Only then does the
 * shared context get a tab of its own (`fresh` supplies the id), even past the
 * tab limit: the user asked for it explicitly, and the strip already copes with
 * sitting above the cap. A tab the shared context lands in waits for the
 * user to run it (see `awaitingRun`); a reused tab is the user's own.
 */
export const withSharedTab = (stored: TabsState | null, shared: SharedTab, fresh: GraphTab): TabsState => {
    const tabs = stored?.tabs ?? [];
    const existing = tabs.find(t => t.graphName === shared.graphName && t.query === shared.query);
    if (existing) return { tabs, activeTabId: existing.id };

    const blank = tabs.find(t => t.id === stored?.activeTabId && isBlank(t)) ?? tabs.find(isBlank);

    const { layout, direction, ...rest } = shared;
    const meta: ViewTabMeta = layout ? { layout, direction } : {};
    const tab: GraphTab = {
        ...(blank ?? fresh),
        ...rest,
        awaitingRun: true,
        graph: shared.view === "Schema" ? {} : meta,
        schema: shared.view === "Schema" ? meta : {},
    };

    return {
        tabs: blank ? tabs.map(t => (t.id === blank.id ? tab : t)) : [...tabs, tab],
        activeTabId: tab.id,
    };
};

/**
 * Picks the strip to open on entry. A `?tab=` naming one of the user's own
 * tabs wins: the address bar always carries the active tab's share params
 * too, and a reload must not let that snapshot override the tab. The share
 * params open as a shared tab when the id is unknown here — a URL copied out
 * of someone else's address bar — or names a blank tab, which has nothing to
 * lose by taking them. Null when there is nothing to restore and nothing shared.
 */
export const resolveEntryTabs = (
    stored: TabsState | null,
    urlTabId: string,
    shared: SharedTab | null,
    fresh: GraphTab,
): TabsState | null => {
    const own = urlTabId ? stored?.tabs.find(t => t.id === urlTabId) : undefined;
    if (stored && own && !(shared && isBlank(own))) {
        return { tabs: stored.tabs, activeTabId: own.id };
    }
    if (shared) return withSharedTab(stored, shared, fresh);
    if (!stored) return null;

    const active = stored.tabs.some(t => t.id === stored.activeTabId) ? stored.activeTabId : stored.tabs[0].id;
    return { tabs: stored.tabs, activeTabId: active };
};

/**
 * Whether a selected graph must not be queried yet. Graph queries on a
 * writable connection re-create a graph that was dropped, so they wait while
 * the graph list is unknown (a failed list) and stop once a known, loaded list
 * omits the graph — the provider then clears the selection.
 */
export const isGraphUnconfirmed = (
    name: string,
    graphNames: string[] | undefined,
    listUnknown: boolean,
    listLoaded: boolean,
): boolean => {
    if (!name || graphNames?.includes(name)) return false;
    return listUnknown || (listLoaded && graphNames !== undefined);
};
