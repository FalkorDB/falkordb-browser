/* eslint-disable @typescript-eslint/no-explicit-any */
/* eslint-disable no-param-reassign */
// eslint-disable-next-line import/prefer-default-export

"use client";

import { type ClassValue, clsx } from "clsx";
import { protectTutorialGraphRead } from "./tutorialDemoGraphs.ts";
import { twMerge } from "tailwind-merge";
import React, { type RefObject } from "react";
import type { FalkorDBCanvas, Data as CanvasData, NodeShape } from "@falkordb/canvas";
import { signOut } from "next-auth/react";
import { getCypherErrorHint, SYNTAX_ERROR_HINT, parseSyntaxError, enrichSyntaxMessage, type SyntaxErrorInfo, type HintLink, type CypherErrorHint } from "./cypherErrors.ts";
import { suggestForError, findFuncArgTypo } from "./cypherSuggestions.ts";
import { quoteCypherIdentifier } from "./cypher.ts";
import { connectionDispatchGate, getActiveConnectionIdGlobal, getConnectionEpoch } from "./active-connection.ts";
import {
  clearPendingPasswordChange,
  getPendingPasswordChangeDelay,
  markPendingPasswordChange,
  PENDING_PASSWORD_CHANGE_KEY,
} from "./pending-password-change.ts";
import {
  getPasswordChangeLogoutTarget,
  getPasswordChangeSignOutTarget,
} from "./password-change-notice.ts";
import type { QueryStatistics } from "falkordb";
import type { PropertyValue } from "./graphValues.ts";

export { parseSyntaxError };
export type { SyntaxErrorInfo };

export type ToastArguments = {
  title: string;
  description: React.ReactNode;
  variant: "destructive" | "default";
  rawMessage?: string;
  hint?: string;
  hintLink?: HintLink;
  hintAction?: CypherErrorHint["action"];
  query?: string;
};

export type ToastFn = (args: ToastArguments) => void;

export const screenSize = {
  sm: 640,
  md: 768,
  lg: 1024,
  xl: 1280,
  "2xl": 1536,
};


/**
 * Every type FalkorDB can persist as a property value. Aliased so the editor
 * and the parsing/validation layer cannot drift apart.
 */
export type Value = PropertyValue;

export type HistoryQuery = {
  queries: Query[];
  currentQuery: Query;
  query: string;
  counter: number;
  /** Advances whenever `query` is replaced from outside the editors; see settleQueryUpdate. */
  revision?: number;
  /** Set by an editor's own write so it does not advance `revision`. Never stored. */
  fromEditor?: boolean;
};

export type Query = {
  text: string;
  /** The query's statistics, see `getStatsLines` and `getExecutionTime` */
  stats?: QueryStatistics;
  /** Raw statistic lines, kept by queries saved before `stats` existed */
  metadata?: string[];
  explain: string[];
  profile: string[];
  graphName: string;
  timestamp: number;
  status: "Success" | "Failed" | "Empty";
  elementsCount: number;
  fav: boolean;
  name?: string;
  errorMessage?: string;
};

export type Node = {
  id: number;
  labels: string[];
  color: string;
  visible: boolean;
  expand: boolean;
  collapsed: boolean;
  size?: number;
  data: {
    [key: string]: any;
  };
};

export type Link = {
  id: number;
  relationship: string;
  color: string;
  source: number;
  target: number;
  visible: boolean;
  expand: boolean;
  collapsed: boolean;
  width?: number;
  fontSize?: number;
  arrowSize?: number;
  data: {
    [key: string]: any;
  };
};

export type GraphData = {
  nodes: Node[];
  links: Link[];
};

export type NodeCell = {
  id: number;
  labels: string[];
  properties: {
    [key: string]: any;
  };
};

export type LinkCell = {
  id: number;
  relationshipType: string;
  sourceId: number;
  destinationId: number;
  properties: {
    [key: string]: any;
  };
};

export type PathCell = {
  nodes: NodeCell[];
  edges?: LinkCell[];
};

export type DataCell = NodeCell | LinkCell | PathCell | NodeCell[] | LinkCell[] | PathCell[] | number | string | null;

export type DataRow = {
  [key: string]: DataCell;
};

export type Data = DataRow[];

export type MemoryValue = number | Map<string, MemoryValue>;

export interface BaseStyle {
  color: string;
}

export interface LinkStyle extends BaseStyle {
  /** Link line width (defaults to the canvas LINK_WIDTH) */
  width?: number;
  /** Relationship-type caption font size (defaults to the canvas LINK_FONT_SIZE) */
  fontSize?: number;
  /** Arrowhead length (defaults to the canvas ARROW_SIZE) */
  arrowSize?: number;
}

export interface LabelStyle extends BaseStyle {
  size?: number;
}

export interface InfoLabel {
  name: string;
  style: LabelStyle;
  show: boolean;
  count: number;
}

export interface Label extends Omit<InfoLabel, "count"> {
  elements: Node[];
  textWidth?: number;
  textHeight?: number;
  style: LabelStyle;
}

export interface InfoRelationship {
  name: string;
  style: LinkStyle;
  show: boolean;
  count: number;
}

export interface Relationship extends Omit<InfoRelationship, "count"> {
  elements: Link[];
  textWidth?: number;
  textHeight?: number;
  textAscent?: number;
  textDescent?: number;
}

/**
 * Identifies the item whose style panel is open. Only the kind and name are
 * held, so the styles rendered always come from the current graph info.
 */
export type CustomizingRef = { kind: "node" | "edge"; name: string };

/** Item currently open in the Customize Style panel, resolved from a `CustomizingRef`. */
export type CustomizingItem =
  | { kind: "node"; item: InfoLabel }
  | { kind: "edge"; item: InfoRelationship };

export type GraphRef = RefObject<FalkorDBCanvas | null>;

export type Panel = "data" | "add" | undefined;

export type SelectCell = {
  value: string;
  type: "select";
  options: string[];
  selectType: "Role";
  onChange: (value: string) => Promise<boolean>;
};

export type ObjectCell = {
  value: DataCell;
  type: "object";
};

export type TextCell = {
  value: string;
  type: "text";
  onChange: (value: string) => Promise<boolean>;
};

export type Tab = "Graph" | "Table" | "Metadata" | "Schema";

/**
 * The tab ids, as values. Ownership checks (who drives the legend, which
 * selection is live) key off these instead of spelling the id out inline, so a
 * rename stays a single edit and can never be confused with a display label.
 */
export const TAB = {
  Graph: "Graph",
  Table: "Table",
  Metadata: "Metadata",
  Schema: "Schema",
} as const satisfies Record<Tab, Tab>;

/**
 * One observed placement of a relationship type: the source label, the
 * relationship type and the target label of at least one real edge.
 * Unlabeled endpoints are reported as the empty string, matching the synthetic
 * "" label `GraphInfo` uses for them.
 */
export type SchemaEdge = {
  source: string;
  relationship: string;
  target: string;
};

/**
 * The property keys one label or relationship type carries, mapped to the value
 * type(s) observed for them. FalkorDB enforces no schema, so the same key can
 * hold different types on different elements; those are joined (`"Integer | String"`).
 * Discovered from a sample of the elements, not from all of them.
 */
export type SchemaPropertyKeys = Record<string, string>;

/**
 * What the graph itself declares about one property, as opposed to what a
 * sample of the elements happens to hold. Unlike the property keys these are
 * exact: they are read off the index and constraint definitions.
 */
export type SchemaPropertyRules = {
  /**
   * The index types covering the property, lower-cased at ingest so every
   * reader shows the same form: `"range"`, `"fulltext"`, `"vector"`. Empty
   * when the property is not indexed.
   */
  indexes: string[];
  /** No two elements of the type may hold the same value. */
  unique: boolean;
  /** Every element of the type has to carry the property. */
  mandatory: boolean;
};

/** The rules of each property of one label or relationship type. */
export type SchemaPropertyRulesMap = Record<string, SchemaPropertyRules>;

/** Everything the Schema view draws, discovered with read-only queries. */
export type SchemaSnapshot = {
  edges: SchemaEdge[];
  /** Keyed by label; unlabeled nodes are under `""`. */
  labelKeys: Record<string, SchemaPropertyKeys>;
  /** Keyed by relationship type. */
  relationshipKeys: Record<string, SchemaPropertyKeys>;
  /** Keyed by label. Only the properties that carry a rule appear. */
  labelRules: Record<string, SchemaPropertyRulesMap>;
  /** Keyed by relationship type. Only the properties that carry a rule appear. */
  relationshipRules: Record<string, SchemaPropertyRulesMap>;
};

/**
 * The canvas captions an element from its `data`, so a schema element carries
 * its name there next to its property keys. The key is reserved rather than
 * "label" so a real property of that name cannot be shadowed by it, and the
 * data panel knows which entry to leave out.
 */
export const SCHEMA_CAPTION_KEY = "__schemaCaption";

/**
 * Where a schema element carries its `SchemaPropertyRulesMap`, for the same
 * reason the caption travels in `data`: that is all the details panel is given.
 */
export const SCHEMA_RULES_KEY = "__schemaRules";

/** True for the entries of a schema element's `data` that are not properties of it. */
export const isSchemaReservedKey = (key: string) => key === SCHEMA_CAPTION_KEY || key === SCHEMA_RULES_KEY;

export type ReadOnlyCell = {
  value: string;
  type: "readonly";
};

export type LazyCell = {
  value?: string;
  loadCell: () => Promise<string>;
  type: "readonly";
};

export type Message = {
  role: "user" | "assistant";
  content: string;
  type:
  | "Text"
  | "Result"
  | "Error"
  | "Status"
  | "CypherQuery"
  | "CypherResult";
  confidence?: number;
  tokenUsage?: number;
};

// [library_name, type, 'functions', function_names[]]
export type UDFEntry = [string, string, string, string[]];

// [...UDFEntry, library_code, code]
export type UDFEntryWithCode = [...UDFEntry, string, string];

export type UserFriendlyMessage = {
  title: string;
  description: React.ReactNode;
  rawMessage?: string;
  hint?: string;
  hintLink?: HintLink;
  hintAction?: CypherErrorHint["action"];
  syntaxError?: SyntaxErrorInfo;
};

export type ConnectionType = "Standalone" | "Cluster" | "Sentinel";

export interface ClusterNodeInfo {
  host: string;
  port: number;
  role: string;
  slots?: string;
}

export interface ConnectionInfo {
  sentinelRole?: string;
  sentinelReplicas?: number;
  sentinelMasterHost?: string;
  sentinelMasterPort?: number;
  clusterNodes?: ClusterNodeInfo[];
}

export type Cell = SelectCell | TextCell | ObjectCell | ReadOnlyCell | LazyCell;

export interface Row {
  cells: Cell[];
  name: string;
  checked?: boolean;
}

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

export async function getSSEGraphResult(
  url: string,
  toast: ToastFn,
  setIndicator: (indicator: "online" | "offline") => void,
  options?: { query?: string; signal?: AbortSignal; connectionId?: string | null; method?: "POST"; allowTutorialCreation?: boolean; ttl?: number; onConfirmedResult?: () => void }
): Promise<unknown> {
  const signal = options?.signal;
  // Already superseded before we even open the stream.
  if (signal?.aborted) return Promise.reject(createAbortError());
  const ownsWork = captureConnectionWork(toast);
  if (!ownsWork) return Promise.reject(createAbortError());

  return new Promise((resolve, reject) => {
    let settled = false;
    let closeEventSource: (() => void) | undefined;

    const onAbort = () => {
      finishReject(createAbortError());
    };

    function cleanup() {
      if (signal) signal.removeEventListener("abort", onAbort);
      closeEventSource?.();
    }
    function finishResolve(value: unknown) {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(value);
    }
    function finishReject(error: Error) {
      if (settled) return;
      settled = true;
      cleanup();
      reject(error);
    }
    function isCurrent() {
      if (settled) return false;
      if (ownsWork?.() && !signal?.aborted) return true;
      finishReject(createAbortError());
      return false;
    }

    if (signal) signal.addEventListener("abort", onAbort);

    // Route through an explicit connection id when provided, so every request in
    // a batch targets the same connection even if the global changes mid-flight.
    const connId = options?.connectionId !== undefined ? options.connectionId : getActiveConnectionIdGlobal();
    const invalidationOwner = { ...currentInvalidationOwner(), id: connId };
    const canInvalidateSession = connId !== null || getActiveConnectionIdGlobal() === null;

    // EventSource doesn't support headers — inject connectionId as a query param.
    let effectiveUrl = protectTutorialGraphRead(normalizeApiUrl(url), options?.allowTutorialCreation);
    if (connId) {
      const sep = effectiveUrl.includes("?") ? "&" : "?";
      effectiveUrl += `${sep}connectionId=${encodeURIComponent(connId)}`;
    }

    if (options?.method === "POST") {
      const requestUrl = new URL(effectiveUrl, window.location.href);
      const query = requestUrl.searchParams.get("query");
      const timeout = requestUrl.searchParams.get("timeout");
      requestUrl.searchParams.delete("query");
      requestUrl.searchParams.delete("timeout");

      const reportError = (payloadText: string, defaultStatus: number) => {
        let rawMessage: unknown = "";
        let status = defaultStatus;
        let code: string | undefined;
        try {
          const payload = JSON.parse(payloadText) as { message?: unknown; status?: unknown; code?: string };
          rawMessage = payload.message;
          status = Number(payload.status) || defaultStatus;
          code = payload.code;
        } catch {
          rawMessage = extractResponseErrorMessage(payloadText);
        }

        const message = normalizeErrorMessage(rawMessage) || "Request failed";
        if (status === 401 && code === "SESSION_INVALID") {
          if (canInvalidateSession && triggerSessionInvalidationSignOut(invalidationOwner)) setIndicator("offline");
          return new Error(message);
        }

        const friendly = toUserFriendlyMessage(message, status, options?.query ? { query: options.query, executedQuery: query ?? undefined } : undefined);
        toast({ title: friendly.title, description: friendly.description, variant: "destructive", rawMessage: friendly.rawMessage, hint: friendly.hint, hintLink: friendly.hintLink, hintAction: friendly.hintAction, query: options?.query });
        if (status === 401 || status >= 500) setIndicator("offline");
        return new Error(message);
      };

      fetch(requestUrl.toString(), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ query, timeout: timeout ?? 0, ...(options.ttl === undefined ? {} : { ttl: options.ttl }) }),
        signal,
        credentials: "same-origin",
      }).then(async (response) => {
        const responseText = await response.text();
        // A confirmed tutorial creation still needs ownership bookkeeping after a switch.
        if (!options.onConfirmedResult && !isCurrent()) return;
        if (settled || signal?.aborted) return;
        const events = responseText.split(/\r?\n\r?\n/);
        for (const rawEvent of events) {
          let eventName = "";
          const data: string[] = [];
          for (const line of rawEvent.split(/\r?\n/)) {
            if (line.startsWith("event:")) eventName = line.slice(6).trim();
            else if (line.startsWith("data:")) data.push(line.slice(5).trimStart());
          }
          if (eventName === "result") {
            let result: unknown;
            try {
              result = JSON.parse(data.join("\n"));
            } catch (error) {
              if (!isCurrent()) return;
              console.error("Failed to parse SSE result event:", error);
              setIndicator("offline");
              finishReject(reportError("Invalid server response", response.status));
              return;
            }
            options.onConfirmedResult?.();
            if (!isCurrent()) return;
            setIndicator("online");
            finishResolve(result);
            return;
          }
          if (eventName === "error") {
            if (!isCurrent()) return;
            finishReject(reportError(data.join("\n"), response.status));
            return;
          }
        }
        if (!isCurrent()) return;
        if (!response.ok) {
          finishReject(reportError(responseText, response.status));
          return;
        }
        setIndicator("offline");
        finishReject(reportError("Invalid server response", response.status));
      }).catch((error: unknown) => {
        if (!isCurrent()) return;
        toast({ title: "Error", description: "Network or server error", variant: "destructive" });
        setIndicator("offline");
        finishReject(error instanceof Error ? error : new Error("Network or server error"));
      });

      return;
    }

    const evtSource = new EventSource(effectiveUrl);
    closeEventSource = () => evtSource.close();

    evtSource.addEventListener("result", (event: MessageEvent) => {
      if (!isCurrent()) return;
      const payloadText = typeof event.data === "string" ? event.data : "";

      try {
        const result = JSON.parse(payloadText);
        setIndicator("online");
        finishResolve(result);
      } catch (error) {
        console.error("Failed to parse SSE result event:", error);
        setIndicator("offline");
        finishReject(new Error("Invalid server response"));
      }
    });

    evtSource.addEventListener("error", (event: MessageEvent) => {
      if (!isCurrent()) return;

      const eventData = typeof (event as { data?: unknown }).data === "string"
        ? (event as { data?: string }).data
        : "";

      // A native EventSource "error" (network/connection failure) carries no
      // data — leave it for evtSource.onerror below so it surfaces as an
      // offline/network error instead of a generic "Request failed".
      if (!eventData) return;

      let rawMessage: unknown = "";
      let rawStatus: unknown = 0;
      let code: string | undefined;

      try {
        const payload = JSON.parse(eventData) as {
          message?: unknown;
          status?: unknown;
          code?: string;
        };
        rawMessage = payload.message;
        rawStatus = payload.status;
        code = payload.code;
      } catch (error) {
        rawMessage = extractResponseErrorMessage(eventData);
        console.error("Failed to parse SSE error event:", error);
      }

      if (!rawMessage) {
        rawMessage = (event as { message?: unknown }).message;
      }

      const message = normalizeErrorMessage(rawMessage) || "Request failed";
      const parsedStatus = Number(rawStatus);
      const status = Number.isFinite(parsedStatus) ? parsedStatus : 0;

      if (status === 401 && code === "SESSION_INVALID") {
        if (canInvalidateSession && triggerSessionInvalidationSignOut(invalidationOwner)) setIndicator("offline");
        finishReject(new Error(message));
        return;
      }

      const executedQuery = options?.query ? new URL(effectiveUrl, "http://localhost").searchParams.get("query") : null;
      const friendly = toUserFriendlyMessage(message, status, options?.query ? { query: options.query, executedQuery: executedQuery ?? undefined } : undefined);
      toast({ title: friendly.title, description: friendly.description, variant: "destructive", rawMessage: friendly.rawMessage, hint: friendly.hint, hintLink: friendly.hintLink, hintAction: friendly.hintAction, query: options?.query });

      if (status === 401 || status >= 500) setIndicator("offline");

      finishReject(new Error(message));
    });

    evtSource.onerror = () => {
      if (!isCurrent()) return;

      toast({
        title: "Error",
        description: "Network or server error",
        variant: "destructive",
      });
      setIndicator("offline");
      finishReject(new Error("Network or server error"));
    };
  });
}

// Builds a React element that highlights the error position in the query snippet.
// Clamps contextOffset to valid range to prevent blank/incorrect highlights.
export function formatSyntaxError(
  message: string,
  context: string,
  contextOffset: number
): React.ReactNode {
  const safeOffset = context.length > 0
    ? Math.max(0, Math.min(contextOffset, context.length - 1))
    : 0;
  const before = context.slice(0, safeOffset);
  const errorChar = context[safeOffset] || "";
  const after = context.slice(safeOffset + 1);

  const enriched = enrichSyntaxMessage(message, context, contextOffset);

  // When the error char is whitespace, step back and highlight the preceding word.
  let wordStart = safeOffset;
  while (wordStart > 0 && !/\s/.test(context[wordStart - 1])) wordStart -= 1;
  let wordEnd = safeOffset;
  while (wordEnd < context.length && !/\s/.test(context[wordEnd])) wordEnd += 1;
  const errorWord = context.slice(wordStart, wordEnd);

  const isWhitespaceError = !errorChar || /\s/.test(errorChar);
  if (isWhitespaceError && errorWord.length > 1) {
    return React.createElement("div", { className: "flex flex-col gap-1" },
      React.createElement("span", null, enriched),
      React.createElement("code", {
        className: "mt-1 block rounded px-2 py-1 text-xs font-mono whitespace-pre-wrap break-words"
      },
        context.slice(0, wordStart),
        React.createElement("span", {
          className: "font-bold text-xl underline mx-1"
        }, errorWord),
        context.slice(safeOffset) // space + rest
      )
    );
  }

  return React.createElement("div", { className: "flex flex-col gap-1" },
    React.createElement("span", null, enriched),
    React.createElement("code", {
      className: "mt-1 block rounded px-2 py-1 text-xs font-mono whitespace-pre-wrap break-words"
    },
      before,
      React.createElement("span", {
        className: "font-bold text-xl underline mx-1"
      }, errorChar || " "),
      after
    )
  );
}

export function normalizeErrorMessage(raw: unknown): string {
  if (typeof raw === "string") return raw;
  if (raw instanceof Error) return raw.message;
  if (raw == null) return "";

  try {
    return JSON.stringify(raw);
  } catch {
    return String(raw);
  }
}

function extractResponseErrorMessage(bodyText: string): string {
  if (!bodyText) return "";

  try {
    const parsed = JSON.parse(bodyText) as unknown;

    if (typeof parsed === "string") return parsed;

    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      const body = parsed as Record<string, unknown>;
      const message = normalizeErrorMessage(body.message || body.error || body.detail);

      if (message) return message;

      if (body.status === "offline") return "Database is offline.";
    }
  } catch {
    // bodyText is already plain text
  }

  return bodyText;
}

const USER_READABLE_ERROR_PATTERNS = [
  /^profile only supports\b/i,
  /\bunknown function\b/i,
  /\bnot defined\b/i,
  /\balready exists\b/i,
  /\bmissing parameter\b/i,
  /\bempty query\b/i,
  /\btype mismatch\b/i,
  /\bdivision by zero\b/i,
  /\binvalid (?:cypher only|entity|graph name|host|input|json|messages|model|password|port|replace|role|type|url|username|value)\b/i,
  /\b(?:api key|attribute name|attribute value|code|graph name|key|label|messages|model|name|password|role|source name|type|username|value) (?:is required|cannot be empty)\b/i,
  /\bselected nodes are required\b/i,
  /^validation failed$/i,
  /^database is offline\.$/i,
  /^graph not found\b/i,
  /^your graph is empty\b/i,
  /^model\/api key mismatch\b/i,
  /^model ".+" not found\b/i,
  /^ollama model ".+" not found\b/i,
  /^invalid .*api key\b/i,
  /^api key error\b/i,
  /^cannot connect to ollama\b/i,
  /^network error\b/i,
  /^request timed out\b/i,
  /^could not generate\b/i,
  /^unable to generate\b/i,
  /^no messages provided$/i,
  /^no user messages found$/i,
  // Connection errors from /api/connections
  /^cannot connect to falkordb\b/i,
  /^authentication failed\b/i,
  /^this database requires credentials\. please enter your username and password\.$/i,
  /^invalid credentials\. please check your username and password\.$/i,
  /^could not connect to the database\. please check your connection settings and server logs\.$/i,
  /^connection timed out\b/i,
  // Data ingestion / file upload (app/api/upload, app/api/graph/[graph]/upload).
  // These messages are authored for end users, so show them verbatim.
  /\brequires a (?:\.dump|\.csv|\.txt|\.cypher)\b/i,
  /\bbatch files can be executed\b/i,
  /\brequires a query\b/i,
  /^invalid upload mode\b/i,
  /\btemporarily disabled\b/i,
  /^invalid request body\b/i,
  /^(?:invalid|unsupported) file (?:type|name|contents)\b/i,
  /^file is too large\b/i,
  /^no file uploaded\b/i,
  /^request body is missing\b/i,
  /^failed to parse upload\b/i,
  /^malformed multipart body\b/i,
  /^expected multipart\/form-data with a boundary\.?$/i,
  /^uploaded file not found\b/i,
  /^mode and fileId are required\b/i,
  /^you do not have permission\b/i,
  /\bmust be a single cypher statement\b/i,
  /^the csv query is empty\b/i,
  /\bis not a valid identifier\b/i,
  /^duplicate csv column\b/i,
  /\bfailed to (?:restore the graph dump|process csv rows?|process the csv file|execute cypher statement|execute the cypher batch)\b/i,
  /\bcan only fetch csv files over https\b/i,
  /^the csv storage produced an invalid url\b/i,
];

function isAllowlistedUserError(message: string): boolean {
  return USER_READABLE_ERROR_PATTERNS.some(pattern => pattern.test(message));
}

// Maps raw server/Redis/FalkorDB error messages to user-friendly descriptions.
// Syntax errors are parsed and displayed with the error position highlighted.
export function toUserFriendlyMessage(raw: unknown, status: number, ctx?: { query?: string; executedQuery?: string }): UserFriendlyMessage {
  const rawMessage = normalizeErrorMessage(raw).trim();
  if (!rawMessage) {
    if (status === 401) return { title: "Error", description: "Your session has expired. Please sign in again." };
    if (status >= 500) return { title: "Error", description: "Something went wrong on the server. Please try again later." };
    return { title: "Error", description: "An unexpected error occurred. Please try again." };
  }

  const parsed = ctx?.executedQuery
    ? parseSyntaxError(rawMessage, ctx.executedQuery, { exactContext: true })
    : parseSyntaxError(rawMessage, ctx?.query);
  const catalog = getCypherErrorHint(parsed?.message ?? rawMessage, { query: ctx?.query });
  if (parsed) {
    let { message, context, contextOffset } = parsed;
    // If a function-arg typo is the root cause, point the toast highlight at the typo.
    const typo = ctx?.query ? findFuncArgTypo(ctx.query) : undefined;
    if (typo) {
      const re = new RegExp(`\\b${typo.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`);
      const m = re.exec(context);
      if (m) {
        contextOffset = m.index;
        message = `'${typo}' not defined`;
      }
    }
    return { title: "Syntax Error", description: formatSyntaxError(message, context, contextOffset), syntaxError: parsed, rawMessage, hint: catalog?.hint ?? SYNTAX_ERROR_HINT, hintLink: catalog?.link, hintAction: catalog?.action };
  }

  // "Did you mean…?" is more specific than the catalog tip, so it takes precedence.
  const hint = suggestForError(rawMessage, { query: ctx?.query }) ?? catalog?.hint;
  const hintLink = catalog?.link;

  // For user-readable errors, description IS the raw message — skip rawMessage
  // to avoid a duplicate "See more" section.
  if (isAllowlistedUserError(rawMessage) || hint) {
    return { title: "Error", description: rawMessage, hint, hintLink, hintAction: catalog?.action };
  }

  const lower = rawMessage.toLowerCase();

  if (lower.includes("connection refused") || lower.includes("econnrefused")) {
    return { title: "Error", description: "Unable to connect to the database. Please check your connection settings.", rawMessage, hint, hintLink };
  }

  if (lower.includes("noauth") || lower.includes("wrongpass")) {
    return { title: "Error", description: "Database authentication failed. Please check your credentials.", rawMessage, hint, hintLink };
  }

  if (lower.includes("loading") && lower.includes("dataset")) {
    return { title: "Error", description: "The database is still loading. Please wait a moment and try again.", rawMessage, hint, hintLink };
  }

  if (lower.includes("oom") || lower.includes("out of memory")) {
    return { title: "Error", description: "The server is running low on memory. Please try again later.", rawMessage, hint, hintLink };
  }

  if (lower.includes("timeout") || lower.includes("timed out")) {
    return { title: "Error", description: "The request timed out. Please try a simpler query or try again later.", rawMessage, hint, hintLink };
  }

  if (lower.includes("readonly") && lower.includes("replica")) {
    return { title: "Error", description: "This operation cannot be performed on a read-only replica.", rawMessage, hint, hintLink };
  }

  if (status === 401) {
    return { title: "Error", description: "Your session has expired. Please sign in again.", rawMessage, hint, hintLink };
  }

  if (status >= 500) {
    return { title: "Error", description: "Something went wrong on the server. Please try again later.", rawMessage, hint, hintLink };
  }

  return { title: "Error", description: "An unexpected error occurred. Please try again.", rawMessage, hint, hintLink };
}

// Guards against concurrent signOut calls when multiple in-flight requests hit an invalidated session.
let sessionInvalidationInFlight: symbol | null = null;
const sessionInvalidationDeferrals = new Map<symbol, string>();
let unpinnedInvalidationGeneration = 0;
type InvalidationOwner = { id: string | null; epoch: number; generation: number };
let deferredSessionInvalidation: InvalidationOwner | undefined;
let sessionInvalidationSignOutSuppressed = false;
let stopWatchingOtherTabPasswordChange: (() => void) | undefined;

export function resetSessionInvalidationAfterLogout(): void {
  sessionInvalidationSignOutSuppressed = false;
  sessionInvalidationInFlight = null;
  deferredSessionInvalidation = undefined;
  stopWatchingOtherTabPasswordChange?.();
  for (const id of sessionInvalidationDeferrals.values()) clearPasswordChangeMarker(id);
  sessionInvalidationDeferrals.clear();
}

function currentInvalidationOwner(): InvalidationOwner {
  return { id: getActiveConnectionIdGlobal(), epoch: getConnectionEpoch(), generation: unpinnedInvalidationGeneration };
}

export function supersedeUnpinnedSessionInvalidations(): void {
  unpinnedInvalidationGeneration += 1;
}

function isCurrentInvalidationOwner(owner: InvalidationOwner): boolean {
  const current = currentInvalidationOwner();
  return owner.epoch === current.epoch && (owner.id === null
    ? owner.generation === current.generation
    : owner.id === current.id);
}

export function suppressSessionInvalidationSignOut(): void {
  sessionInvalidationSignOutSuppressed = true;
  deferredSessionInvalidation = undefined;
  stopWatchingOtherTabPasswordChange?.();
}

function clearPasswordChangeMarker(id: string): void {
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      clearPendingPasswordChange(window.localStorage, id);
    }
  } catch (error) {
    console.error("Failed to clear the pending password change for other tabs:", error);
  }
}

export function deferSessionInvalidationSignOut(): (discardPending?: boolean) => void {
  const owner = currentInvalidationOwner();
  const pendingChangeId = `${Date.now()}-${Math.random()}`;
  const deferral = Symbol("password change");
  sessionInvalidationDeferrals.set(deferral, pendingChangeId);
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      markPendingPasswordChange(window.localStorage, pendingChangeId, Date.now());
    }
  } catch (error) {
    console.error("Failed to share the pending password change with other tabs:", error);
  }
  return (discardPending = false) => {
    if (!sessionInvalidationDeferrals.delete(deferral)) return;
    clearPasswordChangeMarker(pendingChangeId);
    if (discardPending && deferredSessionInvalidation
      && deferredSessionInvalidation.id === owner.id && deferredSessionInvalidation.epoch === owner.epoch
      && deferredSessionInvalidation.generation === owner.generation) {
      deferredSessionInvalidation = undefined;
      stopWatchingOtherTabPasswordChange?.();
    }
    if (sessionInvalidationDeferrals.size !== 0 || !deferredSessionInvalidation) return;

    const pending = deferredSessionInvalidation;
    deferredSessionInvalidation = undefined;
    if (isCurrentInvalidationOwner(pending)) triggerSessionInvalidationSignOut(pending);
  };
}

function getOtherTabPasswordChangeDelay(): number {
  try {
    return getPendingPasswordChangeDelay(typeof window === "undefined" ? undefined : window.localStorage, Date.now());
  } catch (error) {
    console.error("Failed to read a pending password change from other tabs:", error);
    return 0;
  }
}

function watchOtherTabPasswordChange(browserWindow: Window, delay: number): void {
  if (stopWatchingOtherTabPasswordChange) return;
  const resume = () => {
    stopWatchingOtherTabPasswordChange?.();
    if (!deferredSessionInvalidation) return;
    const pending = deferredSessionInvalidation;
    deferredSessionInvalidation = undefined;
    if (isCurrentInvalidationOwner(pending)) triggerSessionInvalidationSignOut(pending);
  };
  const onStorage = (event: StorageEvent) => {
    if (event.key === null || event.key.startsWith(PENDING_PASSWORD_CHANGE_KEY)) resume();
  };
  const timer = setTimeout(resume, delay);
  browserWindow.addEventListener("storage", onStorage);
  stopWatchingOtherTabPasswordChange = () => {
    clearTimeout(timer);
    browserWindow.removeEventListener("storage", onStorage);
    stopWatchingOtherTabPasswordChange = undefined;
  };
}

function triggerSessionInvalidationSignOut(owner = currentInvalidationOwner()): boolean {
  if (sessionInvalidationSignOutSuppressed || !isCurrentInvalidationOwner(owner)) return false;
  if (sessionInvalidationDeferrals.size > 0) {
    deferredSessionInvalidation = owner;
    return true;
  }
  const otherTabDelay = getOtherTabPasswordChangeDelay();
  if (otherTabDelay > 0) {
    deferredSessionInvalidation = owner;
    watchOtherTabPasswordChange(window, otherTabDelay);
    return true;
  }
  if (sessionInvalidationInFlight) return true;
  const signOutOwner = Symbol("session invalidation sign-out");
  sessionInvalidationInFlight = signOutOwner;
  const releaseSignOut = () => {
    if (sessionInvalidationInFlight === signOutOwner) sessionInvalidationInFlight = null;
  };
  let callbackUrl = "/login";
  let passwordChangeLogoutTarget: string | undefined;
  const browserWindow = typeof window !== "undefined" ? window : undefined;
  if (browserWindow) {
    passwordChangeLogoutTarget = getPasswordChangeLogoutTarget(browserWindow.location.origin);
    callbackUrl = passwordChangeLogoutTarget ?? callbackUrl;
  }

  if (!browserWindow || !passwordChangeLogoutTarget) {
    signOut({ callbackUrl }).catch(error => {
      console.error("Failed to sign out after session invalidation:", error);
      releaseSignOut();
    });
    return true;
  }

  signOut({ redirect: false, redirectTo: callbackUrl }).then(response => {
    const signOutTarget = getPasswordChangeSignOutTarget(
      response?.url,
      passwordChangeLogoutTarget,
      browserWindow.location.href,
    );
    if (!signOutTarget) {
      console.error("Session invalidation sign-out did not confirm the password-change redirect");
      releaseSignOut();
      return;
    }
    releaseSignOut();
  }).catch(error => {
    console.error("Failed to complete password reauthentication sign-out:", error);
    releaseSignOut();
  });
  return true;
}

export function captureSessionInvalidationSignOut(): () => boolean {
  const owner = currentInvalidationOwner();
  return () => triggerSessionInvalidationSignOut(owner);
}

function notifyConnectionUnavailable(toast: ToastFn): string {
  const message = "The active connection could not be verified. Select a connection to retry.";
  toast({ title: "Connection unavailable", description: message, variant: "destructive" });
  return message;
}

export function captureConnectionWork(toast: ToastFn): (() => boolean) | null {
  const ownsDispatch = connectionDispatchGate.capture();
  if (!ownsDispatch) {
    notifyConnectionUnavailable(toast);
    return null;
  }
  const owner = currentInvalidationOwner();
  return () => ownsDispatch() && isCurrentInvalidationOwner(owner);
}

// Active connection ID — injected into every outgoing request as X-Connection-Id.
// Lives in its own module so helpers that cannot pull in this one can still pin
// a request to a connection.
export {
  setActiveConnectionIdGlobal,
  getActiveConnectionIdGlobal,
  getConnectionEpoch,
} from "./active-connection.ts";

// Monotonic counter bumped whenever a mutation (create/delete/rename/duplicate)
// hands back a graph list it knows to be correct. The graph list has more than
// one publisher, and a refresh read before the mutation would otherwise land
// after it and undo it, so every publisher captures this before fetching and
// re-checks it before applying. Module-level rather than a ref because the
// mutation and the refresh it supersedes do not share a component.
let _graphListGeneration = 0;

export function supersedeGraphLists(): void {
  _graphListGeneration += 1;
}

export function getGraphListGeneration(): number {
  return _graphListGeneration;
}

/** Error thrown when an in-flight request is superseded (e.g. a graph/connection
 *  switch aborts its AbortSignal). Callers should treat it as a no-op, not a
 *  failure — it must never surface a toast. */
export function createAbortError(): Error {
  const err = new Error("The operation was aborted.");
  err.name = "AbortError";
  return err;
}

/** True when the given error is an abort (from createAbortError or a native
 *  fetch/AbortController abort). Native aborts reject with a DOMException named
 *  "AbortError", which is NOT an `instanceof Error` in browsers — so match on
 *  the `name` of any object rather than the Error prototype. */
export function isAbortError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    (error as { name?: unknown }).name === "AbortError"
  );
}

function normalizeApiUrl(input: string): string {
  if (/^[a-zA-Z][a-zA-Z\d+\-.]*:/.test(input) || input.startsWith("//") || input.startsWith("/")) {
    return input;
  }

  return `/${input}`;
}

export async function securedFetch(
  input: string,
  init: RequestInit,
  toast: ToastFn,
  setIndicator: (indicator: "online" | "offline") => void,
  // Pin the request to a specific connection. `undefined` falls back to the
  // active global connection (default behaviour); an explicit `null` forces
  // "no connection", so a poll that captured null at start can't be silently
  // re-pinned to whatever connection later becomes active.
  connectionId?: string | null,
  purpose?: "connection-recovery" | "password-change",
): Promise<Response> {
  const ownsDispatch = purpose === "connection-recovery" ? undefined : connectionDispatchGate.capture();
  if (ownsDispatch === null) {
    const message = notifyConnectionUnavailable(toast);
    return Response.json({ message }, { status: 409 });
  }
  // Callers that set X-Connection-Id explicitly take priority over the global.
  const effectiveInit = { ...init };
  const existingHeaders = new Headers(effectiveInit.headers);
  const effectiveConnId = connectionId !== undefined ? connectionId : getActiveConnectionIdGlobal();
  if (effectiveConnId && !existingHeaders.has("X-Connection-Id")) {
    existingHeaders.set("X-Connection-Id", effectiveConnId);
  }
  const owner = {
    id: existingHeaders.get("X-Connection-Id"),
    epoch: getConnectionEpoch(),
    generation: unpinnedInvalidationGeneration,
  };
  effectiveInit.headers = existingHeaders;

  const response = await fetch(normalizeApiUrl(input), effectiveInit);
  if (ownsDispatch && !ownsDispatch()) {
    return purpose === "password-change" ? response : Response.json({ message: "Connection changed while the request was in flight." }, { status: 409 });
  }
  const { status } = response;

  // Sign out only on an explicit X-Session-Invalid signal, not on all 401s.
  if (status === 401 && response.headers.get("X-Session-Invalid") === "1") {
    if (triggerSessionInvalidationSignOut(owner)) setIndicator("offline");
    return response;
  }

  if (status >= 300) {
    const message = extractResponseErrorMessage(await response.clone().text());
    if (ownsDispatch && !ownsDispatch()) {
      return purpose === "password-change" ? response : Response.json({ message: "Connection changed while the request was in flight." }, { status: 409 });
    }

    const friendly = toUserFriendlyMessage(message, status);
    toast({
      title: friendly.title,
      description: friendly.description,
      variant: "destructive",
      rawMessage: friendly.rawMessage,
      hint: friendly.hint,
      hintLink: friendly.hintLink,
      hintAction: friendly.hintAction,
    });

    if (status === 401 || status >= 500) {
      setIndicator("offline");
    }
  } else {
    setIndicator("online");
  }
  return response;
}

export function prepareArg(arg: string) {
  return encodeURIComponent(arg);
}

/**
 * Reads a panel width back out of storage, which anything can have written to.
 * The size is applied in an animation frame, where a throw is swallowed and the
 * panel would silently keep the wrong width, so a value that is not a usable
 * percentage — anything outside `(0, 100]` — yields `undefined` and the caller
 * falls back to its default.
 */
export function parsePanelSizePercent(stored: string | null | undefined): number | undefined {
  if (!stored) return undefined;

  try {
    const parsed: unknown = JSON.parse(stored);

    return typeof parsed === "number" && Number.isFinite(parsed) && parsed > 0 && parsed <= 100 ? parsed : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Upload a single file via XHR so the caller can render real request-body upload
 * progress (the fetch API can't report it). Mirrors securedFetch's behaviour:
 * injects X-Connection-Id, surfaces a friendly error toast, and drives the
 * online/offline indicator. Resolves (never rejects) with the raw response.
 */
export function uploadFileWithProgress(
  input: string,
  file: File,
  toast: ToastFn,
  setIndicator: (indicator: "online" | "offline") => void,
  onProgress?: (percent: number) => void,
  // Optional cancellation. Aborting rejects the (never-thrown) promise with an
  // ok:false result so a stalled/long upload can be cancelled instead of hanging.
  signal?: AbortSignal,
): Promise<{ ok: boolean; status: number; body: string }> {
  return new Promise((resolve) => {
    if (signal?.aborted) {
      // A pre-aborted signal is a local cancellation/supersession, not an outage.
      resolve({ ok: false, status: 0, body: "" });
      return;
    }
    const ownsWork = captureConnectionWork(toast);
    if (!ownsWork) {
      resolve({ ok: false, status: 409, body: "The active connection could not be verified." });
      return;
    }

    const xhr = new XMLHttpRequest();
    xhr.open("POST", normalizeApiUrl(input));

    const activeConnId = getActiveConnectionIdGlobal();
    if (activeConnId) {
      xhr.setRequestHeader("X-Connection-Id", activeConnId);
    }

    const onAbort = () => xhr.abort();
    const cleanupSignal = () => signal?.removeEventListener("abort", onAbort);
    const rejectStale = () => {
      if (ownsWork()) return false;
      resolve({ ok: false, status: 409, body: "Connection changed while the upload was in flight." });
      return true;
    };
    signal?.addEventListener("abort", onAbort);

    xhr.upload.onprogress = (event) => {
      if (ownsWork() && onProgress && event.lengthComputable) {
        onProgress(Math.round((event.loaded / event.total) * 100));
      }
    };

    xhr.onload = () => {
      cleanupSignal();
      if (rejectStale()) return;
      const { status, responseText: body } = xhr;

      if (status === 401 && xhr.getResponseHeader("X-Session-Invalid") === "1") {
        triggerSessionInvalidationSignOut();
        setIndicator("offline");
        resolve({ ok: false, status, body });
        return;
      }

      if (status >= 300) {
        const friendly = toUserFriendlyMessage(extractResponseErrorMessage(body), status);
        toast({
          title: friendly.title,
          description: friendly.description,
          variant: "destructive",
          rawMessage: friendly.rawMessage,
          hint: friendly.hint,
          hintLink: friendly.hintLink,
          hintAction: friendly.hintAction,
        });
        if (status === 401 || status >= 500) setIndicator("offline");
        resolve({ ok: false, status, body });
        return;
      }

      setIndicator("online");
      resolve({ ok: true, status, body });
    };

    xhr.onerror = () => {
      cleanupSignal();
      if (rejectStale()) return;
      toast({
        title: "Error",
        description: "Network error while uploading the file. Please try again.",
        variant: "destructive",
      });
      setIndicator("offline");
      resolve({ ok: false, status: 0, body: "" });
    };

    xhr.onabort = () => {
      cleanupSignal();
      // Abort is a local cancellation/supersession, not a server outage — settle
      // silently without flipping the indicator offline.
      resolve({ ok: false, status: 0, body: "" });
    };

    xhr.ontimeout = () => {
      cleanupSignal();
      if (rejectStale()) return;
      toast({
        title: "Error",
        description: "Upload timed out. Please try again.",
        variant: "destructive",
      });
      setIndicator("offline");
      resolve({ ok: false, status: 0, body: "" });
    };

    const formData = new FormData();
    formData.append("file", file);
    xhr.send(formData);
  });
}

export const between = (hash: number, from: number, to: number) => {
  if (to <= from) return from;
  return (Math.abs(hash) % (to - from)) + from;
};

export const getDefaultQuery = (q?: string) =>
  q || "MATCH (n) OPTIONAL MATCH (n)-[e]-(m) RETURN * LIMIT 100";

// GET is the always read-only transport: GRAPH.QUERY on a graph deleted meanwhile would recreate it.
export const getPropertyKeys = async (
  name: string,
  toast: ToastFn,
  setIndicator: (indicator: "online" | "offline") => void,
  options?: { signal?: AbortSignal; connectionId?: string | null },
): Promise<string[]> => {
  if (!name) return [];

  const q = "CALL db.propertyKeys() YIELD propertyKey RETURN propertyKey AS info";
  const result = await getSSEGraphResult(
    `/api/graph/${prepareArg(name)}?query=${encodeURIComponent(q)}`,
    toast,
    setIndicator,
    options,
  ) as { data?: unknown };

  if (!Array.isArray(result?.data)) return [];

  return result.data
    .map((entry: { info?: unknown } | null) => entry?.info)
    .filter((value): value is string => typeof value === "string");
};

export const getMetaStats = async (
  name: string,
  toast: ToastFn,
  setIndicator: (indicator: "online" | "offline") => void,
  isReadOnly?: boolean,
  options?: { signal?: AbortSignal; connectionId?: string | null },
) => {
  if (!name) return undefined;

  const q = "CALL db.meta.stats() YIELD labels, relTypes RETURN labels, relTypes as relationships";
  const readOnlyParam = isReadOnly ? '&readOnly=true' : '';

  try {
    const result = await getSSEGraphResult(
      `/api/graph/${prepareArg(name)}?query=${encodeURIComponent(q)}${readOnlyParam}`,
      toast,
      setIndicator,
      { signal: options?.signal, connectionId: options?.connectionId },
    ) as { data: { labels: { [key: string]: number }, relationships: { [key: string]: number } }[] };

    if (!result) return undefined;

    const row = result.data?.[0];
    if (!row || typeof row !== "object" || Array.isArray(row)) return undefined;

    const { labels, relationships } = row;
    if (
      !labels || typeof labels !== "object" || Array.isArray(labels) ||
      !relationships || typeof relationships !== "object" || Array.isArray(relationships)
    ) return undefined;

    const l = Object.entries(labels);
    const r = Object.entries(relationships);

    return [l, r];
  } catch (error) {
    // A superseded request (graph/connection switch) is not a real failure.
    if (isAbortError(error)) return undefined;
    console.error("Failed to fetch meta stats:", error);
    return undefined;
  }
};

/**
 * Folds a discovered `(owner, key, type)` row into an accumulator, joining the
 * types a key was seen with. A graph without an enforced schema can hold, say,
 * a `port` that is an Integer on one node and a String on another.
 */
const addSchemaPropertyKey = (
  into: Record<string, SchemaPropertyKeys>,
  owner: string,
  key: string,
  type: string,
) => {
  const keys = into[owner] ?? {};
  const seen = keys[key];

  keys[key] = !seen || seen === type
    ? type
    : [...new Set([...seen.split(" | "), type])].sort().join(" | ");

  into[owner] = keys;
};

/** Orders owners and their keys so that two equal snapshots serialize equally. */
const sortSchemaKeys = <T>(records: Record<string, Record<string, T>>): Record<string, Record<string, T>> =>
  Object.fromEntries(
    Object.entries(records)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([owner, keys]) => [
        owner,
        Object.fromEntries(Object.entries(keys).sort(([a], [b]) => a.localeCompare(b))),
      ]),
  );

/**
 * How many elements of a label or relationship type are inspected for property
 * keys. FalkorDB enforces no schema, so this is a sample rather than the truth:
 * a key only the eleventh node of a label carries is not reported. Scanning
 * every element of a large graph to find that out costs far more than it is
 * worth, and a per-label scan stops after this many rows.
 */
const SCHEMA_KEY_SAMPLE_SIZE = 10;

/**
 * How many labels or relationship types one query covers. The query travels in
 * the URL, so it is split into batches rather than sent as one huge UNION.
 */
const SCHEMA_KEY_BATCH_SIZE = 20;

/** Quotes a label or relationship type for use as a pattern in a query. */
const quoteSchemaName = quoteCypherIdentifier;

/** Quotes a label or relationship type for use as a returned string literal. */
const schemaNameLiteral = (name: string) => `'${name.replace(/\\/g, "\\\\").replace(/'/g, "\\'")}'`;

/** The rules recorded for one property, created on first mention. */
const schemaRuleFor = (
  into: Record<string, SchemaPropertyRulesMap>,
  owner: string,
  key: string,
) => {
  const keys = into[owner] ?? {};
  const rule = keys[key] ?? { indexes: [], unique: false, mandatory: false };

  keys[key] = rule;
  into[owner] = keys;

  return rule;
};

/**
 * Discovers everything the Schema view draws:
 * - every placement a relationship type has, i.e. which
 *   (source label)-[type]->(target label) triples actually occur;
 * - the property keys each label and each relationship type carries, with the
 *   value type(s) they hold;
 * - the indexes and constraints declared on those properties.
 *
 * Placements are exact: that query aggregates server-side and returns only the
 * distinct combinations, so no edges are ever transferred. Property keys are
 * sampled per label and per relationship type — see `SCHEMA_KEY_SAMPLE_SIZE`.
 *
 * Always issued read-only: schema discovery must never (re)create a graph.
 */
export const getSchema = async (
  name: string,
  toast: ToastFn,
  setIndicator: (indicator: "online" | "offline") => void,
  options?: { signal?: AbortSignal; connectionId?: string | null },
): Promise<SchemaSnapshot | undefined> => {
  if (!name) return undefined;

  // Unlabeled endpoints are folded into the "" label so they line up with the
  // synthetic "Empty" label the graph info panel shows.
  const edgesQuery = `MATCH (a)-[e]->(b)
UNWIND (CASE WHEN size(labels(a)) = 0 THEN [''] ELSE labels(a) END) AS source
UNWIND (CASE WHEN size(labels(b)) = 0 THEN [''] ELSE labels(b) END) AS target
RETURN DISTINCT source, type(e) AS relationship, target`;

  const run = (query: string, reportErrors: boolean = true) => getSSEGraphResult(
    `/api/graph/${prepareArg(name)}?query=${encodeURIComponent(query)}&readOnly=true`,
    reportErrors ? toast : () => {},
    setIndicator,
    { signal: options?.signal, connectionId: options?.connectionId, query },
  ) as Promise<{ data?: unknown[] } | undefined>;

  /**
   * Index and constraint rules are detail on top of a schema, not the schema
   * itself: a server that does not expose the procedures, or a user not allowed
   * to call them, still gets the view. An abort is not a failed query, so it
   * still propagates.
   */
  const runOptional = (query: string) => run(query, false).catch((error: unknown) => {
    if (isAbortError(error)) throw error;

    return undefined;
  });

  const [edgeResult, labelsResult, indexesResult, constraintsResult] = await Promise.all([
    run(edgesQuery),
    // Labels that carry no edge still get a node in the view, so they cannot be
    // read off the placements.
    run("CALL db.labels() YIELD label RETURN label"),
    // `types` maps every indexed property to the index types covering it, so
    // the property list adds nothing on top of it.
    runOptional("CALL db.indexes() YIELD label, types, entitytype RETURN label, types, entitytype"),
    runOptional("CALL db.constraints() YIELD type, label, properties, entitytype, status"
      + " RETURN type, label, properties, entitytype, status"),
  ]);

  if (!edgeResult || !Array.isArray(edgeResult.data)) return undefined;

  const edges: SchemaEdge[] = [];
  const seenEdges = new Set<string>();

  edgeResult.data.forEach((row) => {
    if (!row || typeof row !== "object" || Array.isArray(row)) return;

    const { source, relationship, target } = row as Record<string, unknown>;

    if (
      typeof source !== "string"
      || typeof relationship !== "string"
      || typeof target !== "string"
    ) return;

    const placement = `${source}\u0000${relationship}\u0000${target}`;

    if (seenEdges.has(placement)) return;

    seenEdges.add(placement);
    edges.push({ source, relationship, target });
  });

  const labelNames = new Set<string>(
    (Array.isArray(labelsResult?.data) ? labelsResult.data : [])
      .map((row) => (row && typeof row === "object" && !Array.isArray(row)
        ? (row as Record<string, unknown>).label
        : undefined))
      .filter((label): label is string => typeof label === "string"),
  );

  // Nodes with no labels are their own group, which `db.labels()` does not
  // report. There is no index to scan for them, but the scan stops as soon as
  // the sample is full and costs ~20ms on a graph of 100k labeled nodes.
  labelNames.add("");

  /**
   * Runs one sampling branch per owner, batched into a handful of queries, and
   * folds the rows into the accumulator every caller expects.
   */
  const collectKeys = async (owners: string[], branch: (owner: string) => string) => {
    const into: Record<string, SchemaPropertyKeys> = {};
    const batches: string[][] = [];

    for (let i = 0; i < owners.length; i += SCHEMA_KEY_BATCH_SIZE) {
      batches.push(owners.slice(i, i + SCHEMA_KEY_BATCH_SIZE));
    }

    const results = await Promise.all(
      batches.map((batch) => run(batch.map(branch).join("\nUNION\n"))),
    );

    results.forEach((result) => {
      if (!result || !Array.isArray(result.data)) return;

      result.data.forEach((row) => {
        if (!row || typeof row !== "object" || Array.isArray(row)) return;

        const { owner, key, keyType } = row as Record<string, unknown>;

        if (typeof owner !== "string" || typeof key !== "string" || typeof keyType !== "string") return;

        addSchemaPropertyKey(into, owner, key, keyType);
      });
    });

    return into;
  };

  const [labelKeys, relationshipKeys] = await Promise.all([
    collectKeys([...labelNames], (label) => {
      const match = label === ""
        ? "MATCH (n) WHERE size(labels(n)) = 0"
        : `MATCH (n:${quoteSchemaName(label)})`;

      return `${match} WITH n LIMIT ${SCHEMA_KEY_SAMPLE_SIZE} UNWIND keys(n) AS key`
        + ` RETURN DISTINCT ${schemaNameLiteral(label)} AS owner, key, typeOf(n[key]) AS keyType`;
    }),
    collectKeys([...new Set(edges.map(({ relationship }) => relationship))], (relationship) => (
      `MATCH ()-[e:${quoteSchemaName(relationship)}]->() WITH e LIMIT ${SCHEMA_KEY_SAMPLE_SIZE} UNWIND keys(e) AS key`
      + ` RETURN DISTINCT ${schemaNameLiteral(relationship)} AS owner, key, typeOf(e[key]) AS keyType`
    )),
  ]);

  const labelRules: Record<string, SchemaPropertyRulesMap> = {};
  const relationshipRules: Record<string, SchemaPropertyRulesMap> = {};

  /** Which side an index or constraint belongs to, or nothing when unreadable. */
  const rulesOf = (entityType: unknown) => {
    if (entityType === "NODE") return labelRules;
    if (entityType === "RELATIONSHIP") return relationshipRules;

    return undefined;
  };

  const procedureRows = (result: { data?: unknown[] } | undefined) => (
    (Array.isArray(result?.data) ? result.data : []).filter(
      (row): row is Record<string, unknown> => !!row && typeof row === "object" && !Array.isArray(row),
    )
  );

  procedureRows(indexesResult).forEach(({ label, types, entitytype }) => {
    const into = rulesOf(entitytype);

    if (!into || typeof label !== "string" || !types || typeof types !== "object" || Array.isArray(types)) return;

    Object.entries(types as Record<string, unknown>).forEach(([key, indexTypes]) => {
      const reported = Array.isArray(indexTypes)
        ? indexTypes.filter((type): type is string => typeof type === "string").map((type) => type.toLowerCase())
        : [];
      const rule = schemaRuleFor(into, label, key);

      rule.indexes = [...new Set([...rule.indexes, ...reported])].sort();
    });
  });

  procedureRows(constraintsResult).forEach(({ type, label, properties, entitytype, status }) => {
    const into = rulesOf(entitytype);

    // A constraint that is still building or has failed is not enforced, so
    // reporting it would promise more than the graph delivers.
    if (!into || status !== "OPERATIONAL" || typeof label !== "string" || !Array.isArray(properties)) return;
    if (type !== "UNIQUE" && type !== "MANDATORY") return;
    // A unique constraint over several properties makes the combination
    // unique, not any of them on its own, so it is not a per-property flag.
    // A mandatory one does require each listed property, so it still is.
    if (type === "UNIQUE" && properties.length > 1) return;

    properties.forEach((property) => {
      if (typeof property !== "string") return;

      const rule = schemaRuleFor(into, label, property);

      if (type === "UNIQUE") {
        rule.unique = true;
      } else {
        rule.mandatory = true;
      }
    });
  });

  // FalkorDB returns the rows in no guaranteed order, so the snapshot is
  // canonicalized: two runs over an unchanged graph have to compare equal,
  // otherwise a refresh would look like a change and re-lay-out the view.
  edges.sort((a, b) => (
    a.source.localeCompare(b.source)
    || a.relationship.localeCompare(b.relationship)
    || a.target.localeCompare(b.target)
  ));

  return {
    edges,
    labelKeys: sortSchemaKeys(labelKeys),
    relationshipKeys: sortSchemaKeys(relationshipKeys),
    labelRules: sortSchemaKeys(labelRules),
    relationshipRules: sortSchemaKeys(relationshipRules),
  };
};

export function rgbToHSL(hex: string): string {
  // Remove the # if present
  const formattedHex = hex.replace(/^#/, "");

  // Convert hex to RGB
  const r = parseInt(formattedHex.slice(0, 2), 16) / 255;
  const g = parseInt(formattedHex.slice(2, 4), 16) / 255;
  const b = parseInt(formattedHex.slice(4, 6), 16) / 255;

  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  let h = 0;
  let s = 0;
  const l = (max + min) / 2;

  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);

    switch (max) {
      case r:
        h = (g - b) / d + (g < b ? 6 : 0);
        break;
      case g:
        h = (b - r) / d + 2;
        break;
      case b:
        h = (r - g) / d + 4;
        break;
      default:
        h = 0;
        break;
    }
    h /= 6;
  }

  // Convert to degrees and percentages
  const hDeg = Math.round(h * 360);
  const sPct = Math.round(s * 100);
  const lPct = Math.round(l * 100);

  return `hsl(${hDeg}, ${sPct}%, ${lPct}%)`;
}

type MemoryValueType = (string | number | MemoryValueType)[];

const processEntries = (arr: MemoryValueType): Map<string, MemoryValue> => {
  const entries: [string, MemoryValue][] = [];

  for (let i = 0; i < arr.length; i += 2) {
    const key = arr[i] as string;
    const value = arr[i + 1];

    // If the value is an array, recursively process it
    if (Array.isArray(value)) {
      entries.push([key, processEntries(value)]);
    } else {
      entries.push([key, value as number]);
    }
  }

  return new Map(entries);
};

export const getMemoryUsage = async (
  name: string,
  toast: ToastFn,
  setIndicator: (indicator: "online" | "offline") => void,
  // Pass activeConnectionId explicitly from React context/closure.
  // This avoids relying on the module-level global active connection id
  // which can be reset to null by Next.js HMR between renders.
  connectionId?: string | null,
  signal?: AbortSignal,
): Promise<Map<string, MemoryValue>> => {
  // Use plain fetch (not securedFetch) so NOPERM / version-too-low 400 errors
  // from restricted users don't produce error toasts — memory usage is an
  // optional admin-only feature and missing it is not an error worth surfacing.
  try {
    const effectiveConnId = connectionId !== undefined ? connectionId : getActiveConnectionIdGlobal();
    const headers = new Headers();
    if (effectiveConnId) {
      headers.set("X-Connection-Id", effectiveConnId);
    }
    const result = await fetch(`/api/graph/${prepareArg(name)}/memory`, { headers, signal });
    if (!result.ok) return new Map();
    const json = await result.json();
    return processEntries(json.result);
  } catch {
    // Includes AbortError when superseded — treat as "no memory info".
    return new Map();
  }
};

/**
 * Builds a nested object from an array of keys, where each element becomes a nested property.
 *
 * @param arr - Ordered list of keys; each successive element becomes a child object of the previous key
 * @returns An object where each string in `arr` is a nested key (an empty array returns `{}`)
 */
export function createNestedObject(arr: string[]): object {
  if (arr.length === 0) return {};

  const [first, ...rest] = arr;
  return { [first]: createNestedObject(rest) };
}

/**
 * Finds the index of the closing brace that matches the opening brace at startIndex.
 * Properly handles nested braces in Cypher queries (e.g., map literals, nested CALL blocks).
 * Also handles braces inside string literals (single or double quoted).
 * 
 * @param str - The string to search in
 * @param startIndex - The index of the opening brace
 * @returns The index of the matching closing brace, or -1 if not found
 */
function findMatchingBrace(str: string, startIndex: number): number {
  let depth = 0;
  let inSingleQuote = false;
  let inDoubleQuote = false;

  for (let i = startIndex; i < str.length; i += 1) {
    const char = str[i];
    const prevChar = i > 0 ? str[i - 1] : '';

    // Toggle quote state (ignore escaped quotes)
    if (char === "'" && prevChar !== '\\') {
      inSingleQuote = !inSingleQuote;
    } else if (char === '"' && prevChar !== '\\') {
      inDoubleQuote = !inDoubleQuote;
    }

    // Only count braces when not inside a string literal
    if (!inSingleQuote && !inDoubleQuote) {
      if (char === '{') {
        depth += 1;
      } else if (char === '}') {
        depth -= 1;
        if (depth === 0) {
          return i;
        }
      }
    }
  }
  return -1;
}

/**
 * Checks if query contains any CALL block followed by RETURN without LIMIT.
 * Handles nested braces correctly (e.g., map literals like {key: "val"}).
 * Only matches if RETURN immediately follows the CALL block (before other clauses).
 * Iterates through ALL CALL blocks to handle multiple subqueries (e.g., UNION queries).
 * 
 * @param query - The Cypher query to check
 * @returns true if any CALL block with RETURN but no LIMIT is found
 */
function hasCallBlockWithReturnNoLimit(query: string): boolean {
  let searchStart = 0;

  // Iterate through all CALL blocks in the query
  while (searchStart < query.length) {
    const callMatch = /\bCALL\s*\{/i.exec(query.substring(searchStart));
    if (!callMatch) break;

    const absoluteIndex = searchStart + callMatch.index;
    const openBraceIndex = absoluteIndex + callMatch[0].indexOf('{');
    const closeBraceIndex = findMatchingBrace(query, openBraceIndex);

    if (closeBraceIndex !== -1) {
      // Check only the immediate continuation after this CALL block
      // Stop at the next major clause (UNION, WITH, MATCH, CALL, etc.) or end of query
      const afterCallBlock = query.substring(closeBraceIndex + 1);
      const nextClauseMatch = afterCallBlock.match(/\b(UNION|WITH|MATCH|CALL|CREATE|MERGE|DELETE|SET|REMOVE)\b/i);
      const relevantPart = nextClauseMatch
        ? afterCallBlock.substring(0, nextClauseMatch.index)
        : afterCallBlock;

      // Check if this immediate part has RETURN without LIMIT
      if (/\bRETURN\b/i.test(relevantPart) && !/\bLIMIT\b/i.test(relevantPart)) {
        return true;
      }

      // Move search position past this CALL block
      searchStart = closeBraceIndex + 1;
    } else {
      // If no matching brace found, move past the opening brace and continue
      searchStart = openBraceIndex + 1;
    }
  }

  return false;
}

function skipCypherTrivia(query: string, start: number): number {
  let index = start;
  while (index < query.length) {
    if (/\s/.test(query[index])) {
      index += 1;
    } else if (query.startsWith("//", index)) {
      while (index < query.length && query[index] !== "\n" && query[index] !== "\r") index += 1;
    } else if (query.startsWith("/*", index)) {
      const end = query.indexOf("*/", index + 2);
      index = end === -1 ? query.length : end + 2;
    } else {
      break;
    }
  }
  return index;
}

function readCypherIdentifierEnd(query: string, start: number): number {
  const index = skipCypherTrivia(query, start);
  if (query[index] === "`") {
    let end = index + 1;
    while (end < query.length) {
      if (query[end] === "`") {
        if (query[end + 1] === "`") {
          end += 2;
        } else {
          return end + 1;
        }
      } else {
        end += 1;
      }
    }
    return -1;
  }

  const match = /^[\p{ID_Start}\p{Pc}][\p{ID_Continue}\p{Sc}]*/u.exec(query.slice(index));
  return match ? index + match[0].length : -1;
}

function hasCallTarget(query: string, start: number): boolean {
  let index = skipCypherTrivia(query, start);
  if (query[index] === "{") return true;

  index = readCypherIdentifierEnd(query, index);
  if (index === -1) return false;
  index = skipCypherTrivia(query, index);

  while (query[index] === ".") {
    index = readCypherIdentifierEnd(query, index + 1);
    if (index === -1) return false;
    index = skipCypherTrivia(query, index);
  }

  return query[index] === "(";
}

const UNION_PRECEDING_KEYWORDS = new Set(["AS", "WITH", "RETURN", "YIELD", "DISTINCT", "WHERE", "NOT", "AND", "OR", "XOR", "IN", "WHEN", "THEN", "ELSE"]);

// Comments are whitespace between CALL and its target. Reject expression
// contexts such as labels, properties and map projections (`RETURN call {.x}`)
// before checking for a target.
function hasCallClause(query: string, code: string, quotedTokenEnds: number[]): boolean {
  const callKeyword = /(?<![\p{ID_Continue}\p{Sc}])CALL(?![\p{ID_Continue}\p{Sc}])/giu;
  let scanned = 0;
  let depth = 0;
  let match = callKeyword.exec(code);
  while (match) {
    for (; scanned < match.index; scanned += 1) {
      if ("([{".includes(code[scanned])) depth += 1;
      else if (")]}".includes(code[scanned])) depth -= 1;
    }
    const before = code.slice(0, match.index).trimEnd();
    const previousWord = /[\p{ID_Continue}\p{Sc}]+$/u.exec(before)?.[0].toUpperCase() ?? "";
    const callStart = match.index;
    const afterQuoted = quotedTokenEnds.some(end => end <= callStart && /^\s*$/.test(code.slice(end, callStart)));
    const tokenBeforeWord = /(?:[\p{ID_Continue}\p{Sc}]+|\S)$/u.exec(before.slice(0, before.length - previousWord.length).trimEnd())?.[0].toUpperCase() ?? "";
    const keywordNamedVariable = tokenBeforeWord === "AS" || /^[.:$,+*/%^=<>~-]$/.test(tokenBeforeWord);
    const expressionContext = /[.:$,+*/%<>=|&^-]$/.test(before) ||
      ((UNION_PRECEDING_KEYWORDS.has(previousWord) || previousWord === "BY") && !keywordNamedVariable);
    if (depth === 0 && (afterQuoted || !expressionContext) && hasCallTarget(query, match.index + match[0].length)) return true;
    match = callKeyword.exec(code);
  }
  return false;
}

// Strings, comments and backtick identifiers are replaced with spaces in
// `code` (newlines kept) so keyword checks only see actual Cypher tokens.
function analyzeCypher(query: string): {
  code: string;
  lastCodeEnd: number;
  lastNonTerminatorEnd: number;
  quotedTokenEnds: number[];
} {
  const code = query.split("");
  let lastCodeEnd = 0;
  let lastNonTerminatorEnd = 0;
  const quotedTokenEnds: number[] = [];
  let i = 0;

  const maskRange = (target: string[], start: number, end: number) => {
    for (let index = start; index < end; index += 1) {
      if (target[index] !== "\n" && target[index] !== "\r") target[index] = " ";
    }
  };

  while (i < query.length) {
    const char = query[i];
    const next = query[i + 1];

    if (char === "/" && next === "/") {
      const start = i;
      i += 2;
      while (i < query.length && query[i] !== "\n" && query[i] !== "\r") i += 1;
      maskRange(code, start, i);
      continue;
    }

    if (char === "/" && next === "*") {
      const start = i;
      i += 2;
      while (i < query.length && !(query[i] === "*" && query[i + 1] === "/")) i += 1;
      i = Math.min(query.length, i + 2);
      maskRange(code, start, i);
      continue;
    }

    if (char === "'" || char === '"' || char === "`") {
      const quote = char;
      const start = i;
      i += 1;
      while (i < query.length) {
        if (quote !== "`" && query[i] === "\\") {
          i += 2;
          continue;
        }
        if (query[i] === quote) {
          if (query[i + 1] === quote) {
            i += 2;
            continue;
          }
          i += 1;
          break;
        }
        i += 1;
      }
      i = Math.min(query.length, i);
      maskRange(code, start, i);
      lastCodeEnd = i;
      lastNonTerminatorEnd = i;
      quotedTokenEnds.push(i);
      continue;
    }

    if (!/\s/.test(char)) {
      lastCodeEnd = i + 1;
      if (char !== ";") lastNonTerminatorEnd = i + 1;
    }
    i += 1;
  }

  return { code: code.join(""), lastCodeEnd, lastNonTerminatorEnd, quotedTokenEnds };
}

function insertLimit(query: string, analysis: { code: string; lastCodeEnd: number }, limit: number): string {
  const insertAt = analysis.lastCodeEnd;
  return `${query.slice(0, insertAt)} LIMIT ${limit}${query.slice(insertAt)}`;
}

function withoutTrailingSemicolons(query: string, analysis: ReturnType<typeof analyzeCypher>): string {
  let result = "";
  for (let index = 0; index < query.length; index += 1) {
    if (
      index >= analysis.lastNonTerminatorEnd &&
      index < analysis.lastCodeEnd &&
      analysis.code[index] === ";"
    ) {
      continue;
    }
    result += query[index];
  }
  return result;
}

// One pass over the masked code. A UNION is a clause only inside a top-level
// RETURN, which ends every branch, so a variable named `union` that ends any
// other clause (`ORDER BY union`, `DELETE union`, ...) is never a clause.
function findUnionClauses(analysis: ReturnType<typeof analyzeCypher>, bodyStart: number): number[] {
  const { code, quotedTokenEnds } = analysis;
  const quoted = "'";
  const token = /[\p{ID_Continue}\p{Sc}]+|\S/gu;
  const nextClause = /\s+(?:ALL\s+)?(?:OPTIONAL\s+MATCH|MATCH|RETURN|WITH|CALL|UNWIND|CREATE|MERGE|LOAD|FOREACH)\b/iy;
  const clauses: number[] = [];
  token.lastIndex = bodyStart;
  let quotedIndex = quotedTokenEnds.findIndex(end => end > bodyStart);
  if (quotedIndex === -1) quotedIndex = quotedTokenEnds.length;
  let depth = 0;
  let inReturn = false;
  let previous = "";
  let beforePrevious = "";
  let thirdPrevious = "";
  const push = (text: string) => {
    thirdPrevious = beforePrevious;
    beforePrevious = previous;
    previous = text;
  };
  for (const { 0: text, index } of code.matchAll(token)) {
    for (; quotedIndex < quotedTokenEnds.length && quotedTokenEnds[quotedIndex] <= index; quotedIndex += 1) push(quoted);
    const word = text.toUpperCase();
    const afterReturn = beforePrevious === "RETURN" || (beforePrevious === "DISTINCT" && thirdPrevious === "RETURN");
    if (word === "UNION" && depth === 0 && inReturn) {
      const afterQuoted = previous === quoted;
      const wildcardProjection = previous === "*" && afterReturn;
      const keywordIdentifier = UNION_PRECEDING_KEYWORDS.has(previous) &&
        (/^[.:$,+*/%^=<>~-]$/.test(beforePrevious) || ["AS", "AND", "OR", "XOR", "NOT", "IN", "CONTAINS"].includes(beforePrevious) ||
          (beforePrevious === "WITH" && (thirdPrevious === "STARTS" || thirdPrevious === "ENDS")) || afterReturn);
      nextClause.lastIndex = index + text.length;
      if (
        (afterQuoted || wildcardProjection || !/^[.:$,([{/*+%<>=|&^-]$/.test(previous)) &&
        (afterQuoted || keywordIdentifier || !UNION_PRECEDING_KEYWORDS.has(previous)) &&
        nextClause.test(code)
      ) {
        clauses.push(index + text.length);
        inReturn = false;
      }
    } else if (word === "RETURN" && depth === 0 && previous !== "." && previous !== ":" && previous !== "AS") {
      inReturn = true;
    } else if ("([{".includes(text)) {
      depth += 1;
    } else if (")]}".includes(text)) {
      depth -= 1;
    }
    push(word);
  }
  return clauses;
}

function hasTopLevelLimit(code: string, quotedTokenEnds: number[]): boolean {
  let depth = 0;
  let quotedIndex = 0;
  let previousQuoteEnd = -1;
  for (let index = 0; index < code.length; index += 1) {
    while (quotedIndex < quotedTokenEnds.length && quotedTokenEnds[quotedIndex] <= index) {
      previousQuoteEnd = quotedTokenEnds[quotedIndex++];
    }
    const char = code[index];
    if ("([{".includes(char)) depth += 1;
    else if (")]}".includes(char)) depth -= 1;
    else if (depth === 0 && (char === "L" || char === "l") &&
      /^LIMIT(?![\p{ID_Continue}\p{Sc}])/iu.test(code.slice(index, index + 7))) {
      const before = code.slice(0, index).trimEnd();
      const afterQuotedValue = previousQuoteEnd !== -1 && /^\s*$/.test(code.slice(previousQuoteEnd, index));
      if (!/[\p{ID_Continue}\p{Sc}]$/u.test(code.slice(Math.max(0, index - 2), index)) &&
        (afterQuotedValue || !/[.:$]$/.test(before))) return true;
    }
  }
  return false;
}

// Finds where the query body starts after an optional CYPHER parameter
// header. The body is not wrappable in CALL {} after EXPLAIN or PROFILE.
function findCypherBody(analysis: ReturnType<typeof analyzeCypher>): { start: number; wrappable: boolean } {
  const { code, quotedTokenEnds } = analysis;
  const explainOrProfile = /(?<![\p{ID_Continue}\p{Sc}])(?:EXPLAIN|PROFILE)$/iu;
  const header = /^\s*CYPHER\b/i.exec(code);
  if (!header) return { start: 0, wrappable: !/^\s*(?:EXPLAIN|PROFILE)(?![\p{ID_Continue}\p{Sc}])/iu.test(code) };

  const clause = /(?<![\p{ID_Continue}\p{Sc}])(?:OPTIONAL\s+MATCH|MATCH|RETURN|WITH|CALL|UNWIND|CREATE|MERGE|LOAD\s+CSV|FOREACH|DELETE|SET|REMOVE)(?![\p{ID_Continue}\p{Sc}])/giu;
  clause.lastIndex = header[0].length;
  let depth = 0;
  let scanned = header[0].length;
  let quotedIndex = 0;
  let previousQuoteEnd = -1;
  let match = clause.exec(code);
  while (match) {
    for (; scanned < match.index; scanned += 1) {
      if ("([{".includes(code[scanned])) depth += 1;
      else if (")]}".includes(code[scanned])) depth -= 1;
    }
    while (quotedIndex < quotedTokenEnds.length && quotedTokenEnds[quotedIndex] <= match.index) {
      previousQuoteEnd = quotedTokenEnds[quotedIndex++];
    }
    const before = code.slice(header[0].length, match.index).trimEnd();
    const after = code.slice(match.index + match[0].length);
    const afterQuotedValue = previousQuoteEnd !== -1 && /^\s*$/.test(code.slice(previousQuoteEnd, match.index));
    if (depth === 0 && !/^\s*=/.test(after) &&
      (afterQuotedValue || (!/[.:$=,([{/*+%<>\-|&^]$/.test(before) &&
        !/\b(?:AND|OR|XOR|NOT|IN|WHEN|THEN|ELSE|AS)\s*$/i.test(before)))) {
      return { start: match.index, wrappable: !explainOrProfile.test(before) };
    }
    match = clause.exec(code);
  }
  return { start: code.length, wrappable: false };
}

// Linear equivalent of /\bRETURN\b(?!\s.+?\bCALL\b)[^;]*?\bLIMIT\s+(\d+)/is: the
// first LIMIT after a RETURN with no later CALL and no `;` in between.
function findFinalReturnLimit(code: string): number | undefined {
  let lastCallStart = -1;
  for (const match of code.matchAll(/\bCALL\b/gi)) lastCallStart = match.index;
  const limitOrSemicolon = /;|\bLIMIT\s+(\d+)/gi;
  let searchedTo = 0;
  for (const match of code.matchAll(/\bRETURN\b/gi)) {
    const returnEnd = match.index + match[0].length;
    if (returnEnd < searchedTo || (/\s/.test(code[returnEnd] ?? "") && lastCallStart >= returnEnd + 2)) continue;
    limitOrSemicolon.lastIndex = returnEnd;
    const found = limitOrSemicolon.exec(code);
    if (!found) return undefined;
    if (found[1] !== undefined) return parseInt(found[1], 10);
    searchedTo = limitOrSemicolon.lastIndex;
  }
  return undefined;
}

// FalkorDB reads a WITH that opens a CALL {} branch as an import, so an empty
// `WITH *` import is placed before each branch that starts with WITH.
function wrapUnionQuery(query: string, code: string, bodyStart: number, unionClauses: number[], limit: number): string {
  const leadingWith = /\s*(?:ALL\s+)?(?=WITH(?![\p{ID_Continue}\p{Sc}]))/iuy;
  let body = "";
  let copied = bodyStart;
  for (const branchStart of [bodyStart, ...unionClauses]) {
    leadingWith.lastIndex = branchStart;
    if (leadingWith.exec(code)) {
      body += `${query.slice(copied, leadingWith.lastIndex)}WITH * `;
      copied = leadingWith.lastIndex;
    }
  }
  return `${query.slice(0, bodyStart)}CALL { ${body}${query.slice(copied)}\n} RETURN * LIMIT ${limit}`;
}

export function getQueryWithLimit(
  query: string,
  limit: number
): [string, number] {
  const initialAnalysis = analyzeCypher(query);
  const withoutTerminators = withoutTrailingSemicolons(query, initialAnalysis);
  const analysis = withoutTerminators === query ? initialAnalysis : analyzeCypher(withoutTerminators);
  query = withoutTerminators;
  let existingLimit = 0;
  const body = findCypherBody(analysis);
  const bodyCode = analysis.code.slice(body.start);

  const finalReturnLimit = findFinalReturnLimit(bodyCode);
  if (finalReturnLimit !== undefined) {
    existingLimit = finalReturnLimit;
  }

  if (limit === 0) return [query, existingLimit];

  const unionClauses = findUnionClauses(analysis, body.start);
  if (unionClauses.length > 0) {
    if (body.wrappable && !hasCallClause(query.slice(body.start), bodyCode,
      analysis.quotedTokenEnds.filter(end => end > body.start).map(end => end - body.start))) {
      return [wrapUnionQuery(query, analysis.code, body.start, unionClauses, limit), limit];
    }

    const finalBranchStart = unionClauses[unionClauses.length - 1];
    if (hasCallBlockWithReturnNoLimit(analysis.code) &&
      !hasTopLevelLimit(analysis.code.slice(finalBranchStart),
        analysis.quotedTokenEnds.filter(end => end > finalBranchStart).map(end => end - finalBranchStart))) {
      return [insertLimit(query, analysis, limit), limit];
    }
  }

  if (bodyCode.match(/\bRETURN\b(?![^;]*\bLIMIT\b)/i)) {
    return [insertLimit(query, analysis, limit), limit];
  }

  return [query, existingLimit];
}

export const convertToCanvasData = (graphData: GraphData, shape?: NodeShape): CanvasData => ({
    nodes: graphData.nodes.map(({ id, labels, color, visible, size, data, expand }) => ({
        id,
        labels,
        color,
        visible,
        size,
        expand,
        shape,
        data
    })),
    links: graphData.links.map(({ id, relationship, color, visible, source, target, width, fontSize, arrowSize, data }) => ({
        id,
        relationship,
        color,
        visible,
        source,
        target,
        width,
        fontSize,
        arrowSize,
        data
    }))
});

/** A node's settled coordinates on the canvas. */
export type CanvasNodePosition = { id: number, x: number, y: number };

/**
 * A canvas snapshot: the graph structure plus the node coordinates that the
 * canvas's own `Data` type deliberately leaves out.
 */
export type CanvasLayout = { data: CanvasData, positions: CanvasNodePosition[] };

/**
 * How long to wait before re-applying a viewport after `setData`.
 *
 * `setData` schedules its own `zoomToFit` on an internal ~50ms timer and offers
 * no callback for it, so a viewport restored before that fires gets overwritten.
 * We re-apply once the timer has comfortably passed.
 */
export const CANVAS_AUTO_ZOOM_DELAY = 150;

/**
 * Snapshot the canvas so it can later be put back exactly as it looks now.
 *
 * `getData()` strips x/y (see `graphDataToData` in @falkordb/canvas), so a
 * snapshot taken from it alone always re-runs the layout on restore. The settled
 * coordinates live only on the internal nodes from `getGraphData()`, and they
 * must be COPIED out: the canvas reuses node objects between updates, so holding
 * references would let a later simulation mutate the snapshot from under us.
 */
export const captureCanvasLayout = (canvas: FalkorDBCanvas): CanvasLayout | undefined => {
    const data = canvas.getData();

    if (data.nodes.length === 0) return undefined;

    return {
        data,
        positions: canvas.getGraphData().nodes
            .filter(({ x, y }) => x !== undefined && y !== undefined)
            .map(({ id, x, y }) => ({ id, x: x!, y: y! }))
    };
};

/**
 * Restore a snapshot without laying the graph out again.
 *
 * The canvas has no API to seed positions — `setData` resets x/y on every node
 * it hasn't seen and lays them out from scratch — so we set the structure first
 * and then write the saved coordinates onto the live nodes. Pinning them (fx/fy)
 * is what makes it stick: `setData` kicks off an async force warmup that would
 * otherwise drag them off the restored layout before it settles. That matches
 * the steady state anyway, since the canvas pins every node once the engine
 * stops while animation is off.
 *
 * Once the 3D view is on screen the graph is laid out again instead: the
 * snapshot has no depth, and nodes pinned flat would collapse the 3D layout onto
 * a plane. That is decided by the renderer in place — the 2D one is what
 * `getGraph()` returns — not by `getDimension()`, which already reports a
 * requested 3D while its renderer is still loading and the canvas is 2D.
 */
export const applyCanvasLayout = (canvas: FalkorDBCanvas, layout: CanvasLayout): void => {
    canvas.setData(layout.data);

    if (!canvas.getGraph()) return;

    const positions = new Map(layout.positions.map(position => [position.id, position]));

    canvas.getGraphData().nodes.forEach(node => {
        const position = positions.get(node.id);

        if (!position) return;

        node.x = position.x;
        node.y = position.y;
        node.fx = position.x;
        node.fy = position.y;
        node.vx = 0;
        node.vy = 0;
        node.initialPositionCalculated = true;
    });

    canvas.refresh();
};

export const formatName = (newGraphName: string) =>
  newGraphName === '""' ? "" : newGraphName;

export async function fetchOptions(
  toast: ToastFn,
  setIndicator: (indicator: "online" | "offline") => void,
  indicator: "online" | "offline",
  connectionId?: string | null,
): Promise<{ opts: string[]; autoSelect: string | null } | null> {
  if (indicator === "offline") return null;

  const result = await securedFetch(
    `/api/graph`,
    {
      method: "GET",
    },
    toast,
    setIndicator,
    connectionId,
  );

  if (!result.ok) return null;

  const { opts } = (await result.json()) as { opts: string[] };

  // Return the data so callers can apply it under their own ownership guard
  // (a stale refresh must not overwrite the list/selection after a switch).
  return { opts, autoSelect: opts.length === 1 ? formatName(opts[0]) : null };
}

export const areCaptionKeysEqual = (left: [string, boolean][], right: [string, boolean][]) =>
  left.length === right.length && left.every((key, index) => key[0] === right[index][0] && key[1] === right[index][1]);

export function getTheme(theme: string | undefined) {
  let currentTheme = theme;

  if (currentTheme === "system")
    currentTheme = window.matchMedia("(prefers-color-scheme: dark)").matches
      ? "dark"
      : "light";

  return {
    background: currentTheme === "dark" ? "#1A1A1A" : "#FFFFFF",
    foreground: currentTheme === "dark" ? "#FFFFFF" : "#1A1A1A",
    secondary: currentTheme === "dark" ? "#242424" : "#E6E6E6",
    currentTheme,
  };
}

// Type guard: runtime check that proves elements is [Node, Node]
export function isTwoNodes(elements: (Node | Link)[]): elements is [Node, Node] {
  return elements.length === 2 &&
    elements.every((e): e is Node => "labels" in e);
}
