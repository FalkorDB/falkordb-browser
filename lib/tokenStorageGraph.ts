/**
 * The graph that holds API token records when tokens are stored in FalkorDB
 * (`API_TOKEN_FALKORDB_URL` or `PAT_FALKORDB_HOST`). If that FalkorDB is also one users
 * connect to, the graph is reachable like any other: every user could read all token
 * records, and a Read-Write user could change or delete them. The browser therefore
 * hides it from the graph list and refuses it on every graph route. It only knows the
 * name, not which database holds the tokens, so the name is reserved on every connection.
 *
 * That only covers access through the browser: anyone with database credentials can still
 * reach it with another client. `sharedTokenStoreWarning` tells operators to keep the token
 * store on a database users cannot connect to.
 *
 * Framework-free so `proxy.ts`, routes and `node --test` can all import it.
 */
import { isDestinationAllowed, parseAllowedHosts, type Destination } from "./connectionHostPolicy.ts";

type Env = Record<string, string | undefined>;

/** Whether API tokens are stored in FalkorDB rather than in a local file. */
export function usesFalkorDBTokenStorage(env: Env = process.env): boolean {
    return Boolean(env.API_TOKEN_FALKORDB_URL || env.PAT_FALKORDB_HOST);
}

/** The name of the graph that holds token records in FalkorDB token storage. */
export function tokenGraphName(env: Env = process.env): string {
    return env.PAT_FALKORDB_GRAPH_NAME || "token_management";
}

/** Whether `name` is the token graph and FalkorDB token storage is in use. */
export function isTokenStorageGraph(name: string, env: Env = process.env): boolean {
    return usesFalkorDBTokenStorage(env) && name === tokenGraphName(env);
}

/**
 * Fixed routes under `/api/graph` and how many path segments follow their name:
 * `/config`, `/config/<name>` and `/stubs` are not graph routes. Deeper paths such as
 * `/config/count/nodes` do reach the graph routes, so they stay checked. Next.js matches
 * these names against the raw path, so `/%63onfig/count` is a graph route too.
 */
const FIXED_GRAPH_ROUTES: Record<string, number> = { config: 1, stubs: 0 };

/** Whether an `/api/graph/<graph>/…` path names the token graph. */
export function isTokenStorageGraphPath(pathname: string, env: Env = process.env): boolean {
    const [, api, graphs, segment, ...rest] = pathname.split("/");
    if (api !== "api" || graphs !== "graph" || !segment) return false;
    let name = segment;
    try {
        name = decodeURIComponent(segment);
    } catch {
        // Malformed escapes: compare the raw segment; the route rejects it anyway.
    }
    if (Object.hasOwn(FIXED_GRAPH_ROUTES, segment) && rest.filter(Boolean).length <= FIXED_GRAPH_ROUTES[segment]) return false;
    return isTokenStorageGraph(name, env);
}

/** The response for a request that names the token graph: as if it did not exist. */
export const TOKEN_GRAPH_NOT_FOUND = { message: "Graph not found" } as const;

/**
 * A startup warning when users may connect to the FalkorDB that holds the token graph,
 * or null when they cannot: `FALKORDB_ALLOWED_HOSTS` excludes it, or is malformed (then
 * every connection is refused).
 */
export function sharedTokenStoreWarning(store: Destination, env: Env = process.env): string | null {
    let allowed;
    try {
        allowed = parseAllowedHosts(env.FALKORDB_ALLOWED_HOSTS);
    } catch {
        return null;
    }
    if (!isDestinationAllowed(store, allowed)) return null;
    return `API tokens are stored in the FalkorDB at ${store.host}:${store.port}, which users can also connect to. `
        + `The browser hides the "${tokenGraphName(env)}" graph, but anyone with credentials for that database `
        + "can read or change token records with another client. Store tokens in a FalkorDB users cannot reach, "
        + "or leave it out of FALKORDB_ALLOWED_HOSTS.";
}
