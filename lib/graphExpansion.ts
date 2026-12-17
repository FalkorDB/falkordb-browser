import { parseInfoField } from "./connectionInfo.ts";

const NEIGHBOR_QUERY = "MATCH (n)-[e]-(m)\nWHERE ID(n) = $id\nRETURN *";

export const DEFAULT_NODE_EXPANSION_LIMIT = 300;

export type NodeExpansionCompleteness =
  | "complete"
  | "truncated"
  | "possibly-truncated"
  | "unknown";

export function getNodeExpansionWarning(
  completeness: NodeExpansionCompleteness,
  expansionLimit: number
): { title: string; description: string } | undefined {
  if (completeness === "complete") return undefined;
  if (completeness === "truncated") {
    return {
      title: "Expansion limited",
      description: `Expansion was limited to ${expansionLimit} results. Additional matching results were not added to the canvas.`,
    };
  }
  if (completeness === "possibly-truncated") {
    return {
      title: "Expansion may be incomplete",
      description: "The database returned its RESULTSET_SIZE cap; additional neighbors may be hidden.",
    };
  }
  return {
    title: "Expansion completeness unknown",
    description: "The database result cap could not be verified, so additional neighbors may be hidden.",
  };
}

function isValidLimit(limit: number): boolean {
  return Number.isSafeInteger(limit) && limit >= 0 && limit < Number.MAX_SAFE_INTEGER;
}

function assertLimit(limit: number): void {
  if (!isValidLimit(limit)) {
    throw new RangeError("Node expansion limit must be a non-negative safe integer.");
  }
}

function parseLimit(value: string): number | undefined {
  if (!/^\d+$/.test(value)) return undefined;
  const limit = Number(value);
  return isValidLimit(limit) ? limit : undefined;
}

export function parseNodeExpansionLimit(value: string | null): number {
  if (value === null) return DEFAULT_NODE_EXPANSION_LIMIT;
  const limit = parseLimit(value);
  if (limit === undefined) {
    throw new RangeError("Node expansion limit must be a non-negative safe integer.");
  }
  return limit;
}

export function parseStoredNodeExpansionLimit(
  value: string | null
): { expansionLimit: number; invalid: boolean } {
  if (value === null) {
    return { expansionLimit: DEFAULT_NODE_EXPANSION_LIMIT, invalid: false };
  }
  const limit = parseLimit(value);
  return limit === undefined
    ? { expansionLimit: DEFAULT_NODE_EXPANSION_LIMIT, invalid: true }
    : { expansionLimit: limit, invalid: false };
}

export function buildNodeExpansionQuery(limit: number): string {
  assertLimit(limit);
  return limit === 0 ? NEIGHBOR_QUERY : `${NEIGHBOR_QUERY} LIMIT ${limit + 1}`;
}

export function parseServerResultSetLimit(config: unknown, serverInfo?: string): number | null {
  if (serverInfo !== undefined) {
    const mode = parseInfoField(serverInfo, "redis_mode") ?? parseInfoField(serverInfo, "server_mode");
    if (mode !== "standalone") return null;
  }
  if (!Array.isArray(config)) return null;
  const pair = Array.isArray(config[0]) ? config[0] : config;
  if (pair.length !== 2 || pair[0] !== "RESULTSET_SIZE") return null;

  const rawValue = pair[1];
  if (
    typeof rawValue !== "number" &&
    (typeof rawValue !== "string" || !/^\d+$/.test(rawValue))
  ) {
    return null;
  }
  const limit = Number(rawValue);
  return Number.isSafeInteger(limit) && limit >= 0 ? limit : null;
}

export function getNodeExpansionCompleteness(
  rowCount: number,
  browserLimit: number,
  serverLimit: number | null,
  serverLimitAfter: number | null = serverLimit
): NodeExpansionCompleteness {
  if (!Number.isSafeInteger(rowCount) || rowCount < 0) {
    throw new RangeError("Node expansion row count must be a non-negative safe integer.");
  }
  assertLimit(browserLimit);
  if (serverLimit !== null && (!Number.isSafeInteger(serverLimit) || serverLimit < 0)) {
    throw new RangeError("Server result-set limit must be a non-negative safe integer.");
  }
  if (
    serverLimitAfter !== null &&
    (!Number.isSafeInteger(serverLimitAfter) || serverLimitAfter < 0)
  ) {
    throw new RangeError("Server result-set limit must be a non-negative safe integer.");
  }

  if (browserLimit > 0 && rowCount > browserLimit) return "truncated";
  if (
    serverLimit === null ||
    serverLimitAfter === null ||
    serverLimit === 0 ||
    serverLimit !== serverLimitAfter
  ) {
    return "unknown";
  }
  if (rowCount >= serverLimit) return "possibly-truncated";
  return "complete";
}

export function limitNodeExpansionResult<T extends { data?: unknown[] }>(
  result: T,
  limit: number
): { result: T; truncated: boolean } {
  assertLimit(limit);
  const data = result.data;
  if (!Array.isArray(data)) {
    throw new TypeError("Node expansion query returned invalid result data.");
  }
  if (limit === 0 || data.length <= limit) {
    return { result, truncated: false };
  }

  return {
    result: { ...result, data: data.slice(0, limit) },
    truncated: true,
  };
}
