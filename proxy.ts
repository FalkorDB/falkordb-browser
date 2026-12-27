import { NextResponse, type NextRequest } from "next/server";
import { generalRateLimit, getClientIP, isRateLimited, tooManyRequests } from "@/lib/rateLimiter";
import { readNonNegativeInt, isPreconfiguredSignIn } from "@/lib/rateLimitKey";
import { TOKEN_GRAPH_NOT_FOUND, isTokenStorageGraphPath } from "@/lib/tokenStorageGraph";
import { bodyTooLargeMessage, isBodyOverLimit, requestBodyLimit } from "@/lib/requestBodyLimit";
import { getCorsHeaders } from "@/app/api/utils";

const DEFAULT_CONNECT_SRC = [
    "'self'",
    "https://cdn.jsdelivr.net",
    "https://*.google-analytics.com",
    "https://*.analytics.google.com",
    "https://*.googletagmanager.com",
    // Required by @vercel/blob/client multipart upload control-plane calls.
    "https://vercel.com",
    "https://*.vercel.com",
];

// Parse and cache CSP_CONNECT_SRC once at module load time
const EXTRA_CONNECT_SRC = getExtraConnectSrc();

const DEFAULT_PRECONFIGURED_SIGN_IN_MAX_REQUESTS = 10;
function getExtraConnectSrc(): string[] {
    const raw = process.env.CSP_CONNECT_SRC;
    if (!raw) return [];

    return raw
        .split(",")
        .map(source => source.trim())
        .filter(Boolean)
        .map(source => {
            try {
                const url = new URL(source);
                if (url.protocol !== "https:" && url.protocol !== "http:") {
                    console.warn(`Ignoring invalid CSP_CONNECT_SRC entry with unsupported protocol: ${source}`);
                    return null;
                }
                return url.origin;
            } catch {
                console.warn(`Ignoring invalid CSP_CONNECT_SRC entry: ${source}`);
                return null;
            }
        })
        .filter((source): source is string => Boolean(source));
}

export async function proxy(request: NextRequest) {
    const { pathname } = request.nextUrl;

    // --- Rate limiting (API routes only) ---
    const limited = generalRateLimit(request);
    if (limited) return limited;

    // A separate budget, so it holds even where the general limit is raised or
    // disabled. Set PRECONFIGURED_SIGN_IN_MAX_REQUESTS=0 to disable it.
    const preconfiguredMax = readNonNegativeInt(
        process.env.PRECONFIGURED_SIGN_IN_MAX_REQUESTS,
        DEFAULT_PRECONFIGURED_SIGN_IN_MAX_REQUESTS
    );
    if (preconfiguredMax !== 0 && await isPreconfiguredSignIn(request)) {
        if (isRateLimited(`${getClientIP(request)}:preconfigured-sign-in`, preconfiguredMax, 60_000)) {
            return tooManyRequests();
        }
    }

    // Do not mutate request headers for API routes. On some production edge
    // paths this can interfere with streaming multipart parsing (Busboy) and
    // surface as "Failed to parse upload." while localhost still works.
    // Keep API rate limiting above, but skip CSP nonce/header mutation here.
    if (pathname.startsWith("/api/")) {
        // Every graph route, whatever its sub-path, as if the graph did not exist. A CORS
        // preflight still gets the route's normal answer, so trusted origins can read the 404.
        if (request.method !== "OPTIONS" && isTokenStorageGraphPath(pathname)) {
            return NextResponse.json(TOKEN_GRAPH_NOT_FOUND, { status: 404, headers: getCorsHeaders(request) });
        }
        const limit = requestBodyLimit(request.method, pathname);
        if (limit !== null && await isBodyOverLimit(request, limit)) {
            const message = bodyTooLargeMessage(limit);
            return NextResponse.json(
                // Chat and the other AI features show `error`, everything else `message`.
                { message, error: message },
                { status: 413, headers: getCorsHeaders(request) }
            );
        }
        return NextResponse.next();
    }

    // --- CSP with nonce (non-API routes) ---
    const nonce = btoa(crypto.randomUUID());
    const isDev = process.env.NODE_ENV === "development";

    // In development, Turbopack injects inline scripts that need nonces.
    // 'strict-dynamic' lets nonced scripts load further scripts.
    // 'unsafe-eval' is required by React dev mode for stack reconstruction.
    //
    // In production, Next.js also emits inline <script> tags (RSC data chunks)
    // that require nonces. We use nonce-based CSP in both modes.
    // 'strict-dynamic' makes browsers trust scripts loaded by nonced scripts,
    // but it also causes browsers to ignore 'self', so we keep 'self' as a
    // fallback for older browsers that don't support 'strict-dynamic'.
    const scriptSrc = isDev
        ? `script-src 'self' 'nonce-${nonce}' 'strict-dynamic' 'unsafe-eval'`
        : `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'`;
    const connectSrc = [...new Set([...DEFAULT_CONNECT_SRC, ...EXTRA_CONNECT_SRC])].join(" ");

    const cspHeader = [
        "default-src 'self'",
        scriptSrc,
        "style-src 'self' 'unsafe-inline' https://cdn.jsdelivr.net",
        "img-src 'self' data: blob: https://*.googletagmanager.com",
        "font-src 'self' data: https://cdn.jsdelivr.net",
        `connect-src ${connectSrc}`,
        "worker-src 'self' blob:",
        "object-src 'none'",
        "base-uri 'self'",
        "frame-ancestors 'none'",
        "form-action 'self'",
    ].join("; ");

    const requestHeaders = new Headers(request.headers);
    requestHeaders.set("x-nonce", nonce);
    // Next.js reads the CSP header from request headers to extract the nonce
    // and automatically apply it to inline <script> tags during rendering.
    requestHeaders.set("Content-Security-Policy", cspHeader);

    const response = NextResponse.next({
        request: { headers: requestHeaders },
    });
    response.headers.set("Content-Security-Policy", cspHeader);

    return response;
}

export const config = {
    matcher: [
        // Match all routes except static files and images
        {
            source: "/((?!_next/static|_next/image|favicon.ico|api/csv-temp/?$).*)",
            missing: [
                { type: "header", key: "next-router-prefetch" },
                { type: "header", key: "purpose", value: "prefetch" },
            ],
        },
        // Always match API routes for rate limiting. Next.js keeps a copy of every body for the
        // proxy and cuts it at `proxyClientMaxBodySize`, so CSV uploads skip it; their route
        // limits its own rate.
        "/api/((?!csv-temp/?$).*)",
    ],
};
