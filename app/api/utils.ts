import { NextResponse, type NextRequest } from "next/server.js";
import { isTutorialDemoGraphName } from "../../lib/tutorialDemoGraphs.ts";
import { endStream } from "./sse.ts";
export { runQuery } from "./run-query.ts";

const AUTO_NEXTAUTH_URL = "auto";
const UNTRUSTED_REQUEST_ORIGIN_MESSAGE = "Untrusted request origin";
const TRUST_PROXY_HEADERS = "true";

/**
 * Determine whether a request must use read-only queries.
 * Returns true when the frontend sends `readOnly=true` OR
 * when the authenticated user's role is "Read-Only".
 * This prevents NOPERM errors caused by stale frontend state.
 */
export function resolveReadOnly(request: NextRequest, userRole?: string): boolean {
    return request.nextUrl.searchParams.get("readOnly") === "true"
        || userRole === "Read-Only";
}

// Background reads must not recreate a removed sample; explicit mutations use resolveReadOnly.
export function resolveGraphReadOnly(request: NextRequest, userRole: string | undefined, graphId: string): boolean {
    return isTutorialDemoGraphName(graphId) || resolveReadOnly(request, userRole);
}

/**
 * Build FalkorDB connection URL from user session
 * Handles URL, authentication credentials, TLS, and default falkor:// protocol
 */
export function buildFalkorDBConnection(user: {
    host: string;
    port: number;
    url?: string;
    username?: string;
    password?: string;
    tls?: boolean;
    ca?: string;
    cert?: string;
    key?: string;
}): string {
    // Use URL if provided
    if (user.url) {
        return user.url;
    }

    // Build falkor:// or falkors:// URL from host and port
    const protocol = user.tls ? "falkors://" : "falkor://";
    const auth = user.username && user.password
        ? `${encodeURIComponent(user.username)}:${encodeURIComponent(user.password)}@`
        : "";
    const host = user.host.includes(":") && !user.host.startsWith("[")
        ? `[${user.host}]`
        : user.host;
    return `${protocol}${auth}${host}:${user.port}`;
}

function normalizeOrigin(origin: string): string | null {
    try {
        const parsed = new URL(origin);

        if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
            return null;
        }

        return parsed.origin;
    } catch {
        return null;
    }
}

function firstHeaderValue(value: string | null): string | null {
    return value?.split(",")[0]?.trim() || null;
}

function getHeaderOrigin(request: Request): string | null {
    const origin = request.headers.get("origin");
    return origin ? normalizeOrigin(origin) : null;
}

function isSafeHost(host: string): boolean {
    return Boolean(host)
        && !host.includes("/")
        && !host.includes("\\")
        && !host.includes("@")
        && !/\s/.test(host);
}

function shouldTrustProxyHeaders(): boolean {
    return process.env.TRUST_PROXY_HEADERS === TRUST_PROXY_HEADERS;
}

function isSameOriginBrowserRequest(request: Request): boolean {
    return request.headers.get("sec-fetch-site") === "same-origin";
}

export function isAutoNextAuthUrl(): boolean {
    return process.env.NEXTAUTH_URL === AUTO_NEXTAUTH_URL;
}

export function enableAutoNextAuthUrl(): void {
    if (isAutoNextAuthUrl()) {
        process.env.AUTH_TRUST_HOST ??= "true";
    }
}

export function getRequestOrigin(request?: Request): string | null {
    if (!request) {
        return null;
    }

    const trustProxyHeaders = shouldTrustProxyHeaders();
    const forwardedHost = trustProxyHeaders
        ? firstHeaderValue(request.headers.get("x-forwarded-host"))
        : null;
    const host = forwardedHost ?? request.headers.get("host");

    if (!host || !isSafeHost(host)) {
        return null;
    }

    const forwardedProto = trustProxyHeaders
        ? firstHeaderValue(request.headers.get("x-forwarded-proto"))
        : null;
    if (forwardedProto && forwardedProto !== "https" && forwardedProto !== "http") {
        return null;
    }

    const requestProtocol = (() => {
        try {
            return new URL(request.url).protocol.replace(":", "");
        } catch {
            return null;
        }
    })();
    const protocol = forwardedProto ?? requestProtocol;

    if (protocol !== "https" && protocol !== "http") {
        return null;
    }

    return normalizeOrigin(`${protocol}://${host}`);
}

type OriginEnv = Record<string, string | undefined>;

/**
 * Caller origins trusted besides the request's own: `ALLOWED_ORIGINS` plus the configured
 * (non-`auto`) AUTH_URL / NEXTAUTH_URL origin, which a proxy that rewrites Host still serves.
 */
export function resolveAllowedOrigins(env: OriginEnv = process.env): string[] {
    const origins = (env.ALLOWED_ORIGINS ?? "")
        .split(",")
        .map(origin => normalizeOrigin(origin.trim()))
        .filter((origin): origin is string => Boolean(origin));
    const appUrl = env.AUTH_URL ?? env.NEXTAUTH_URL;
    const appOrigin = appUrl && appUrl !== AUTO_NEXTAUTH_URL && env.NEXTAUTH_URL !== AUTO_NEXTAUTH_URL
        ? normalizeOrigin(appUrl)
        : null;
    return appOrigin && !origins.includes(appOrigin) ? [...origins, appOrigin] : origins;
}

export function isOriginAllowed(requestOrigin?: string | null, request?: Request): boolean {
    if (!requestOrigin) {
        return false;
    }

    const origin = normalizeOrigin(requestOrigin);
    if (!origin) {
        return false;
    }

    if (resolveAllowedOrigins().includes(origin)) {
        return true;
    }

    if (!process.env.ALLOWED_ORIGINS) {
        return origin === getRequestOrigin(request);
    }

    return false;
}

export function isRequestOriginTrusted(request: Request): boolean {
    const requestOrigin = getRequestOrigin(request);
    const callerOrigin = getHeaderOrigin(request);
    if (request.headers.has("origin") && !callerOrigin) return false;
    if (callerOrigin) {
        return Boolean(requestOrigin) &&
            isOriginAllowed(callerOrigin, request);
    }

    if (["GET", "HEAD", "OPTIONS"].includes(request.method.toUpperCase())) {
        return true;
    }

    return request.headers.get("authorization")?.startsWith("Bearer ") === true
        || isSameOriginBrowserRequest(request);
}

export function shouldUseSecureCookies(request: Request): boolean {
    const nextAuthUrl = process.env.AUTH_URL ?? process.env.NEXTAUTH_URL;
    if (nextAuthUrl && !isAutoNextAuthUrl()) {
        return nextAuthUrl.startsWith("https://");
    }

    return getRequestOrigin(request)?.startsWith("https://") ?? false;
}

/**
 * Generate CORS headers with origin validation
 * @param requestOrigin - The origin from the request headers
 * @returns CORS headers object
 */
export function corsHeaders(requestOrigin?: string | null): Record<string, string> {
    const headers: Record<string, string> = {
        'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, PATCH, OPTIONS',
        // `securedFetch` puts the active connection on every request as
        // `X-Connection-Id`; leaving it out fails the cross-origin preflight.
        'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Connection-Id',
        'Vary': 'Origin',
    };

    const origin = requestOrigin ? normalizeOrigin(requestOrigin) : null;
    if (origin && resolveAllowedOrigins().includes(origin)) {
        headers['Access-Control-Allow-Origin'] = origin;
        headers['Access-Control-Allow-Credentials'] = 'true';
    }
    // If origin is not allowed, no CORS headers are added
    // This will cause the browser to block the request

    return headers;
}

/**
 * Get CORS headers from a Request object
 * @param request - The Next.js Request object
 * @returns CORS headers object with validated origin
 */
export function getCorsHeaders(request?: Request): Record<string, string> {
    const origin = request?.headers.get('origin');
    const headers = corsHeaders(origin);
    const normalizedOrigin = origin ? normalizeOrigin(origin) : null;

    if (
        normalizedOrigin
        && !headers['Access-Control-Allow-Origin']
        && !process.env.ALLOWED_ORIGINS
        && request
        && normalizedOrigin === getRequestOrigin(request)
    ) {
        headers['Access-Control-Allow-Origin'] = normalizedOrigin;
        headers['Access-Control-Allow-Credentials'] = 'true';
    }

    return headers;
}

/** Shared `OPTIONS` handler: answers a CORS preflight with no body. */
export async function corsPreflight(request: Request): Promise<NextResponse> {
    return new NextResponse(null, { status: 204, headers: getCorsHeaders(request) });
}

export function rejectUntrustedOrigin(request: Request): NextResponse<{ message: string }> {
    return NextResponse.json(
        { message: UNTRUSTED_REQUEST_ORIGIN_MESSAGE },
        { status: 400, headers: getCorsHeaders(request) }
    );
}

/**
 * Forwards a NextResponse returned by getClient() into an SSE error event
 * so the streaming client can surface the same status/code that the
 * non-streaming path would. Preserves status (e.g. 401) and the
 * SESSION_INVALID code needed to trigger auto-signOut on the client.
 */
export async function writeGetClientErrorAsSSE(
    response: Response,
    writer: WritableStreamDefaultWriter<Uint8Array>,
    encoder: TextEncoder,
): Promise<void> {
    const { status } = response;
    let message = "Unauthorized";
    let code: string | undefined;
    try {
        const body = await response.clone().json() as { message?: string; code?: string };
        if (body.message) message = body.message;
        if (body.code) code = body.code;
    } catch {
        try { message = await response.text(); } catch { /* ignore */ }
    }
    const payload: Record<string, unknown> = { message, status };
    if (code) payload.code = code;
    endStream(writer, encoder.encode(`event: error\ndata: ${JSON.stringify(payload)}\n\n`));
}
