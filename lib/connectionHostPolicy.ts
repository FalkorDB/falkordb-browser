/**
 * Opt-in allowlist for the database host/port the server will connect to.
 *
 * `/api/auth/tokens/credentials` is reachable without an application session and
 * takes the host and port from the request, so without a policy a public
 * deployment can be used to reach any Redis/FalkorDB the server can see (SSRF /
 * pivot). When `FALKORDB_ALLOWED_HOSTS` is set, only the listed destinations are
 * permitted; when it is unset the behaviour is unchanged, so self-hosted and dev
 * setups that connect to arbitrary user-chosen databases keep working.
 *
 * Framework-free (no `next/*`, no `@/` alias) so `node --test` can import it.
 */

export type Destination = { host: string; port: number };
export type AllowedEntry = { host: string; port: number | null };

export const DEFAULT_FALKORDB_PORT = 6379;

/** Lower-cases, trims, and strips the brackets from a `[::1]`-style IPv6 host. */
function normalizeHost(host: string): string {
    const trimmed = host.trim().toLowerCase();
    return trimmed.startsWith("[") && trimmed.endsWith("]")
        ? trimmed.slice(1, -1)
        : trimmed;
}

/** Splits one allowlist entry into a host and an optional port. */
function parseEntry(entry: string): AllowedEntry | null {
    const text = entry.trim();
    if (!text) return null;

    // [ipv6] or [ipv6]:port
    const bracketed = text.match(/^\[([^\]]+)\](?::(\d+))?$/);
    if (bracketed) {
        return { host: normalizeHost(bracketed[1]), port: portOf(bracketed[2]) };
    }
    // host:port or ipv4:port — a single colon only; a bare IPv6 has several, so it stays a host.
    const parts = text.split(":");
    if (parts.length === 2 && /^\d+$/.test(parts[1])) {
        return { host: normalizeHost(parts[0]), port: portOf(parts[1]) };
    }
    return { host: normalizeHost(text), port: null };
}

function portOf(value: string | undefined): number | null {
    if (value === undefined) return null;
    // Callers only pass a `\d+` group, so this is a non-negative integer; range-check it.
    const port = Number(value);
    return port >= 1 && port <= 65535 ? port : null;
}

/**
 * Parses `FALKORDB_ALLOWED_HOSTS` (comma-separated `host` or `host:port`).
 * Returns `null` when unset/empty — meaning "no policy, allow everything" —
 * or a non-empty list of entries. An entry without a port permits any port on
 * that host; an entry with a port permits only that port.
 */
export function parseAllowedHosts(value: string | undefined): AllowedEntry[] | null {
    if (!value || !value.trim()) return null;
    const entries = value
        .split(",")
        .map(parseEntry)
        .filter((entry): entry is AllowedEntry => entry !== null);
    return entries.length ? entries : null;
}

/**
 * Whether `destination` may be connected to under `allowed`. A `null` policy
 * (nothing configured) permits everything; otherwise the host must match an
 * entry and, when that entry fixes a port, the port must match too.
 */
export function isDestinationAllowed(destination: Destination, allowed: AllowedEntry[] | null): boolean {
    if (allowed === null) return true;
    const host = normalizeHost(destination.host);
    return allowed.some(
        (entry) => entry.host === host && (entry.port === null || entry.port === destination.port)
    );
}

/** The host and port a set of credentials would connect to (URL form or discrete fields). */
export function destinationFromCredentials(credentials: { host?: string; port?: string; url?: string }): Destination {
    if (credentials.url) {
        // A custom scheme such as falkor:// still parses host/port through the URL API.
        const parsed = new URL(credentials.url);
        return {
            host: parsed.hostname,
            port: parsed.port ? Number(parsed.port) : DEFAULT_FALKORDB_PORT,
        };
    }
    return {
        host: credentials.host || "localhost",
        port: credentials.port ? parseInt(credentials.port, 10) : DEFAULT_FALKORDB_PORT,
    };
}
