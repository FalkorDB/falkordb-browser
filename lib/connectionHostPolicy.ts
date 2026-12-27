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

/**
 * Lower-cases, trims, strips the brackets from a `[::1]`-style host, and canonicalises an
 * IPv6 literal the way `new URL()` does, so an expanded entry (`0:0:0:0:0:0:0:1`) matches the
 * compressed hostname (`::1`) a URL login arrives with. A colon-bearing value that is not a
 * valid IPv6 literal is kept as-is (it then matches nothing).
 */
function normalizeHost(host: string): string {
    const stripped = host.trim().toLowerCase().replace(/^\[(.*)\]$/, "$1");
    return canonicalIPv6(stripped) ?? stripped;
}

/** The compressed form of an IPv6 literal, with its zone (`%eth0`) if any, or null for anything else. */
function canonicalIPv6(value: string): string | null {
    // `new URL()` does not accept a zone.
    const [, address, zone = ""] = /^([^%]*)(%[^%\s]+)?$/.exec(value.toLowerCase()) ?? [];
    try {
        return new URL(`http://[${address}]`).hostname.replace(/^\[(.*)\]$/, "$1") + zone;
    } catch {
        return null;
    }
}

// A mistake in the allowlist must never widen it, so every malformed entry is an error
// (like the other operator-supplied settings in lib/preconfiguredConnection.ts).
function invalid(entry: string, reason: string): Error {
    return new Error(`FALKORDB_ALLOWED_HOSTS: ${reason} in "${entry}"`);
}

function parsePort(value: string, entry: string): number {
    const port = Number(value);
    if (!/^\d+$/.test(value) || port < 1 || port > 65535) {
        throw invalid(entry, "the port must be an integer between 1 and 65535");
    }
    return port;
}

/** Splits one allowlist entry into a host and an optional port; throws on a malformed entry. */
function parseEntry(entry: string): AllowedEntry {
    if (entry.startsWith("[")) {
        // [ipv6] or [ipv6]:port
        const bracketed = entry.match(/^\[([^\]]+)\](?::(.*))?$/);
        const host = bracketed && canonicalIPv6(bracketed[1].trim());
        if (!host) throw invalid(entry, "an IPv6 address must look like [::1] or [::1]:6379");
        return { host, port: bracketed[2] === undefined ? null : parsePort(bracketed[2], entry) };
    }
    // host:port or ipv4:port has one colon; a bare IPv6 address has several and is a host.
    const parts = entry.split(":");
    if (parts.length !== 2) return { host: normalizeHost(entry), port: null };
    if (!parts[0].trim()) throw invalid(entry, "the host is missing");
    return { host: normalizeHost(parts[0]), port: parsePort(parts[1], entry) };
}

/**
 * Parses `FALKORDB_ALLOWED_HOSTS` (comma-separated `host` or `host:port`).
 * Returns `null` only when unset or blank — "no policy, allow everything" —
 * otherwise a non-empty list of entries. An entry without a port permits any port
 * on that host; an entry with a port permits only that port. Throws when an entry
 * is malformed or the value is set but lists no hosts, so a mistake fails closed.
 */
export function parseAllowedHosts(value: string | undefined): AllowedEntry[] | null {
    if (value === undefined || !value.trim()) return null;
    const entries = value
        .split(",")
        .map((entry) => entry.trim())
        .filter(Boolean)
        .map(parseEntry);
    if (!entries.length) {
        throw new Error("FALKORDB_ALLOWED_HOSTS is set but lists no hosts; unset it to allow any destination");
    }
    return entries;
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
