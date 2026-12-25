/** Size limits for API request bodies, enforced in `proxy.ts` for every route at once. */

const MB = 1024 * 1024;
/**
 * A Cypher query. `proxyClientMaxBodySize` in `next.config.js` must stay above it: Next.js
 * silently cuts a longer body there, and a cut body looks like invalid JSON.
 */
export const QUERY_BODY_LIMIT = 10 * MB;
export const DEFAULT_BODY_LIMIT = MB;
/** "Fix with AI" and "Optimize"; their routes enforce the same limit. */
export const CHAT_HELPER_BODY_LIMIT = 64 * 1024;

/** File uploads: these routes stream the body and enforce their own limits. */
const UPLOAD_PATH = /^\/api\/(?:upload|csv-temp)\/?$/;
// `/api/graph/config/{name}` is the server configuration, not a graph.
const QUERY_PATH = /^\/api\/graph\/(?!config\/)[^/]+(?:\/profile)?\/?$/;
const CHAT_HELPER_PATH = /^\/api\/chat\/(?:fix|optimize)\/?$/;

/** The most bytes a request may carry, or null when its route decides. */
export function requestBodyLimit(method: string, pathname: string): number | null {
    if (UPLOAD_PATH.test(pathname)) return null;
    if (CHAT_HELPER_PATH.test(pathname)) return CHAT_HELPER_BODY_LIMIT;
    return method === "POST" && QUERY_PATH.test(pathname) ? QUERY_BODY_LIMIT : DEFAULT_BODY_LIMIT;
}

/**
 * Whether the body is larger than `limit`. `Content-Length` settles it without reading;
 * a chunked body has none, so it is counted.
 */
export async function isBodyOverLimit(request: Pick<Request, "headers" | "body">, limit: number): Promise<boolean> {
    const length = request.headers.get("content-length");
    if (length !== null) return Number(length) > limit;

    const reader = request.body?.getReader();
    if (!reader) return false;
    let received = 0;
    for (;;) {
        const { done, value } = await reader.read();
        if (done) return false;
        received += value.byteLength;
        if (received > limit) {
            await reader.cancel();
            return true;
        }
    }
}

export const bodyTooLargeMessage = (limit: number) => 
    `The request is too large. The limit is ${limit < MB ? `${limit / 1024} KB` : `${limit / MB} MB`}.`;
