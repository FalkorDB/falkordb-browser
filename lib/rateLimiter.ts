import { NextResponse, type NextRequest } from "next/server.js";
import { DEFAULT_TRUSTED_PROXY_HOPS, clientAddressFromForwardedFor, readNonNegativeInt } from "./rateLimitKey.ts";

/**
 * Simple in-memory sliding-window rate limiter.
 * State is per process: with multiple instances each replica keeps its own
 * budget. For a shared limit, replace with a Redis-backed solution.
 */

type RateLimitEntry = {
    timestamps: number[];
};

const rateLimitStore = new Map<string, RateLimitEntry>();

// Clean up stale entries every 60 seconds
const CLEANUP_INTERVAL = 60_000;
let lastCleanup = Date.now();

function cleanup(windowMs: number) {
    const now = Date.now();
    if (now - lastCleanup < CLEANUP_INTERVAL) return;
    lastCleanup = now;

    for (const [key, entry] of rateLimitStore) {
        entry.timestamps = entry.timestamps.filter(t => now - t < windowMs);
        if (entry.timestamps.length === 0) {
            rateLimitStore.delete(key);
        }
    }
}

export function isRateLimited(key: string, maxRequests: number, windowMs: number): boolean {
    const now = Date.now();
    cleanup(windowMs);

    const entry = rateLimitStore.get(key);
    if (!entry) {
        rateLimitStore.set(key, { timestamps: [now] });
        return false;
    }

    // Remove timestamps outside the window
    entry.timestamps = entry.timestamps.filter(t => now - t < windowMs);

    if (entry.timestamps.length >= maxRequests) {
        return true;
    }

    entry.timestamps.push(now);
    return false;
}

// Reverse proxies in front of the browser that append to X-Forwarded-For.
const TRUSTED_PROXY_HOPS = readNonNegativeInt(process.env.TRUSTED_PROXY_HOPS, DEFAULT_TRUSTED_PROXY_HOPS);

export function getClientIP(request: NextRequest): string {
    return (
        clientAddressFromForwardedFor(request.headers.get("x-forwarded-for"), TRUSTED_PROXY_HOPS) ??
        // Next.js fills X-Forwarded-For whenever it is absent, so this is only
        // reached on a platform that sets X-Real-IP instead.
        request.headers.get("x-real-ip") ??
        "unknown"
    );
}

export function tooManyRequests() {
    return NextResponse.json(
        { error: "Too many requests. Please try again later." },
        { status: 429, headers: { "Retry-After": "60" } }
    );
}

/**
 * The general budget: requests from one address to one group of routes. Set
 * RATE_LIMIT_MAX_REQUESTS=0 to disable it. A value that is not a whole non-negative number
 * falls back to the default, not "off".
 */
export function generalRateLimit(request: NextRequest): NextResponse | null {
    const maxRequests = readNonNegativeInt(process.env.RATE_LIMIT_MAX_REQUESTS, 200);
    if (maxRequests === 0) return null;
    const key = `${getClientIP(request)}:${request.nextUrl.pathname.split("/").slice(0, 4).join("/")}`;
    return isRateLimited(key, maxRequests, 60_000) ? tooManyRequests() : null;
}
