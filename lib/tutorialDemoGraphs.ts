// The tutorial creates its own uniquely named graphs and only ever deletes
// names it recorded as created, so a user's own graphs (e.g. "social-demo")
// are never matched, wiped or dropped by it.
export const DEMO_GRAPH_PREFIX = "tutorial-social-";
export const TUTORIAL_DEMO_OWNERSHIP_KEY_PREFIX = "tutorialDemoGraphOwnership:";
export const TUTORIAL_DEMO_OWNER_TTL_MS = 24 * 60 * 60 * 1000;
// The demo graphs expire on the server unless an open tutorial keeps renewing them, so
// graphs abandoned by a closed tab are removed even when no browser remembers them.
export const TUTORIAL_DEMO_GRAPH_TTL_SECONDS = 30 * 60;
// Renewed on every 5th ownership heartbeat (one per minute), well inside the expiry.
export const TUTORIAL_DEMO_GRAPH_TTL_REFRESH_EVERY = 5;
const TUTORIAL_DEMO_GRAPH_TTL_MIN_SECONDS = 60;
const TUTORIAL_DEMO_GRAPH_TTL_MAX_SECONDS = 24 * 60 * 60;

export type TutorialDemoOwnership = {
  scope: string;
  ownerId: string;
  names: string[];
  pendingNames?: string[];
  lastActiveAt?: number;
};

export function isTutorialDemoGraphName(name: unknown): name is string {
  const escapedPrefix = DEMO_GRAPH_PREFIX.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return typeof name === "string" && new RegExp(`^${escapedPrefix}(?:demo|test)-[a-zA-Z0-9-]+$`).test(name);
}

export function parseTutorialDemoGraphTtl(value: unknown): number | null {
  return typeof value === "number" && Number.isInteger(value)
    && value >= TUTORIAL_DEMO_GRAPH_TTL_MIN_SECONDS && value <= TUTORIAL_DEMO_GRAPH_TTL_MAX_SECONDS
    ? value
    : null;
}

// Renews the expiry of the given demo graphs on `cid`'s connection and returns the names
// that could not be renewed (already expired, deleted, or the request failed).
export async function refreshTutorialDemoGraphTtl(
  names: string[],
  cid: string | null,
  request: typeof fetch = fetch,
): Promise<string[]> {
  const headers: Record<string, string> = { "Content-Type": "application/json", ...(cid ? { "X-Connection-Id": cid } : {}) };
  const body = JSON.stringify({ ttl: TUTORIAL_DEMO_GRAPH_TTL_SECONDS });
  const unique = [...new Set(names.filter(isTutorialDemoGraphName))];
  const results = await Promise.all(unique.map(async name => {
    try {
      const response = await request(`/api/graph/${encodeURIComponent(name)}/expire`, { method: "POST", headers, body });
      return response.ok;
    } catch {
      return false;
    }
  }));
  return unique.filter((_, index) => !results[index]);
}

export function protectTutorialGraphRead(url: string, allowCreation = false): string {
  const parsed = new URL(url, "http://localhost");
  const match = /^\/api\/graph\/([^/]+)(?:\/|$)/.exec(parsed.pathname);
  if (!allowCreation && match && isTutorialDemoGraphName(decodeURIComponent(match[1]))) {
    parsed.searchParams.set("readOnly", "true");
    return `${parsed.pathname}${parsed.search}`;
  }
  return url;
}

export function isTutorialDemoOwnerId(ownerId: string): boolean {
  return /^[a-zA-Z0-9-]+$/.test(ownerId);
}

export function tutorialDemoOwnershipKey(ownerId: string): string {
  if (!isTutorialDemoOwnerId(ownerId)) throw new Error("Tutorial graph owner ID is invalid");
  return `${TUTORIAL_DEMO_OWNERSHIP_KEY_PREFIX}${ownerId}`;
}

export function parseTutorialDemoOwnership(stored: string, scope: string, ownerId: string): TutorialDemoOwnership & { pendingNames: string[] } {
  const parsed: unknown = JSON.parse(stored);
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error("Stored tutorial graph ownership is invalid; refusing to delete unverified graphs");
  }

  const record = parsed as Record<string, unknown>;
  const names = record.names;
  // Records written before setup completion was tracked are conservatively
  // treated as pending: an interrupted create may still finish on the server.
  const pendingNames = "pendingNames" in record ? record.pendingNames : names;
  if (
    record.scope !== scope ||
    record.ownerId !== ownerId ||
    !Array.isArray(names) ||
    !names.every(isTutorialDemoGraphName) ||
    !Array.isArray(pendingNames) ||
    !pendingNames.every(isTutorialDemoGraphName) ||
    pendingNames.some(name => !names.includes(name)) ||
    ("lastActiveAt" in record && (typeof record.lastActiveAt !== "number" || !Number.isFinite(record.lastActiveAt) || record.lastActiveAt < 0))
  ) {
    throw new Error("Stored tutorial graph ownership is invalid; refusing to delete unverified graphs");
  }

  return {
    scope,
    ownerId,
    names: [...new Set(names)],
    pendingNames: [...new Set(pendingNames)],
    ...("lastActiveAt" in record && typeof record.lastActiveAt === "number" ? { lastActiveAt: record.lastActiveAt } : {}),
  };
}

export function getTutorialDemoReclaimableNames(ownership: TutorialDemoOwnership): string[] {
  const pending = new Set(ownership.pendingNames ?? ownership.names);
  return ownership.names.filter(name => !pending.has(name));
}

export function completeTutorialDemoGraphSetup(
  stored: string,
  scope: string,
  ownerId: string,
  completedNames: string[],
): TutorialDemoOwnership {
  const ownership = parseTutorialDemoOwnership(stored, scope, ownerId);
  if (completedNames.some(name => !ownership.names.includes(name))) {
    throw new Error("Tutorial setup completion does not match its ownership record");
  }
  const completed = new Set(completedNames);
  return {
    ...ownership,
    pendingNames: ownership.pendingNames.filter(name => !completed.has(name)),
  };
}

export function runTutorialDemoLoadOnce<T>(
  loads: Map<string, Promise<T>>,
  key: string,
  load: () => Promise<T>,
): Promise<T> {
  const existing = loads.get(key);
  if (existing) return existing;

  const pending = Promise.resolve().then(load);
  loads.set(key, pending);
  const clear = () => {
    if (loads.get(key) === pending) loads.delete(key);
  };
  void pending.then(clear, clear);
  return pending;
}

export function queueTutorialDemoRecovery(
  recoveries: Map<string, Promise<void>>,
  key: string,
  recover: () => Promise<void>,
): Promise<void> {
  const previous = recoveries.get(key) ?? Promise.resolve();
  const pending = previous.then(recover, recover);
  recoveries.set(key, pending);
  const clear = () => {
    if (recoveries.get(key) === pending) recoveries.delete(key);
  };
  void pending.then(clear, clear);
  return pending;
}

export class TutorialDemoLoadPendingError extends Error {
  constructor() {
    super("Tutorial setup is still pending; retaining its ownership for later recovery");
  }
}

export async function waitForTutorialDemoLoad<T>(pending: Promise<T>, timeout: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      pending,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new TutorialDemoLoadPendingError()), timeout);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

export function isTutorialDemoOwnershipExpired(ownership: TutorialDemoOwnership, now = Date.now()): boolean {
  return ownership.lastActiveAt !== undefined && now - ownership.lastActiveAt >= TUTORIAL_DEMO_OWNER_TTL_MS;
}

// Returns a demo/test name pair that `isTaken` rejects for neither name.
export function pickTutorialDemoGraphNames(makeSuffix: () => string, isTaken: (name: string) => boolean): [string, string] {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    const suffix = makeSuffix();
    const names: [string, string] = [`${DEMO_GRAPH_PREFIX}demo-${suffix}`, `${DEMO_GRAPH_PREFIX}test-${suffix}`];
    if (!names.some(isTaken)) return names;
  }
  throw new Error("Could not allocate unused tutorial graph names after 50 attempts");
}

// An open tutorial lists only its own samples; once it starts closing, its
// cleanup hands the graph list back to the user.
export function isTutorialShowing<T extends { open: boolean }>(activation: T, closing: T | null): boolean {
  return activation.open && closing !== activation;
}
