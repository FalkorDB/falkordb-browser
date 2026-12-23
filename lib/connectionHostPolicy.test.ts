import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
    parseAllowedHosts,
    isDestinationAllowed,
    destinationFromCredentials,
    DEFAULT_FALKORDB_PORT,
} from "./connectionHostPolicy.ts";

describe("parseAllowedHosts", () => {
    it("returns null when unset, empty or whitespace (no policy)", () => {
        assert.equal(parseAllowedHosts(undefined), null);
        assert.equal(parseAllowedHosts(""), null);
        assert.equal(parseAllowedHosts("   "), null);
        assert.equal(parseAllowedHosts(" , , "), null); // only empty entries
    });

    it("parses a bare host as any-port, and host:port as a fixed port", () => {
        assert.deepEqual(parseAllowedHosts("db.internal"), [{ host: "db.internal", port: null }]);
        assert.deepEqual(parseAllowedHosts("db.internal:6379"), [{ host: "db.internal", port: 6379 }]);
    });

    it("trims, lower-cases, and drops empty entries from a list", () => {
        assert.deepEqual(parseAllowedHosts(" DB.One , db.two:7000 ,"), [
            { host: "db.one", port: null },
            { host: "db.two", port: 7000 },
        ]);
    });

    it("handles bracketed IPv6 with and without a port, and bare IPv6 as a host", () => {
        assert.deepEqual(parseAllowedHosts("[::1]"), [{ host: "::1", port: null }]);
        assert.deepEqual(parseAllowedHosts("[fe80::1]:6379"), [{ host: "fe80::1", port: 6379 }]);
        assert.deepEqual(parseAllowedHosts("fe80::1"), [{ host: "fe80::1", port: null }]);
    });

    it("treats an out-of-range or non-numeric port as no fixed port", () => {
        assert.deepEqual(parseAllowedHosts("host:99999"), [{ host: "host", port: null }]);
        assert.deepEqual(parseAllowedHosts("[::1]:0"), [{ host: "::1", port: null }]);
        assert.deepEqual(parseAllowedHosts("host:abc"), [{ host: "host:abc", port: null }]);
    });

    it("keeps a malformed unclosed bracket host as-is", () => {
        assert.deepEqual(parseAllowedHosts("[::1"), [{ host: "[::1", port: null }]);
    });
});

describe("isDestinationAllowed", () => {
    it("allows everything when there is no policy", () => {
        assert.equal(isDestinationAllowed({ host: "10.0.0.5", port: 6379 }, null), true);
    });

    it("matches an any-port host entry on any port, case-insensitively", () => {
        const allowed = parseAllowedHosts("DB.Internal");
        assert.equal(isDestinationAllowed({ host: "db.internal", port: 6379 }, allowed), true);
        assert.equal(isDestinationAllowed({ host: "DB.INTERNAL", port: 9999 }, allowed), true);
    });

    it("matches a bracketed IPv6 destination against a bare IPv6 entry", () => {
        // A URL's IPv6 hostname arrives bracketed; the entry is stored unbracketed.
        const allowed = parseAllowedHosts("[::1]:6379");
        assert.equal(isDestinationAllowed({ host: "[::1]", port: 6379 }, allowed), true);
    });

    it("requires the port to match when the entry fixes one", () => {
        const allowed = parseAllowedHosts("db.internal:6379");
        assert.equal(isDestinationAllowed({ host: "db.internal", port: 6379 }, allowed), true);
        assert.equal(isDestinationAllowed({ host: "db.internal", port: 6380 }, allowed), false);
    });

    it("rejects a host not on the list (loopback, link-local, RFC1918, public alike)", () => {
        const allowed = parseAllowedHosts("db.internal:6379");
        for (const host of ["127.0.0.1", "::1", "169.254.169.254", "10.0.0.5", "evil.example.com"]) {
            assert.equal(isDestinationAllowed({ host, port: 6379 }, allowed), false, host);
        }
    });
});

describe("destinationFromCredentials", () => {
    it("reads discrete host/port, defaulting a missing host and port", () => {
        assert.deepEqual(destinationFromCredentials({ host: "h", port: "7000" }), { host: "h", port: 7000 });
        assert.deepEqual(destinationFromCredentials({}), { host: "localhost", port: DEFAULT_FALKORDB_PORT });
    });

    it("reads host/port from a connection URL, including a custom scheme", () => {
        assert.deepEqual(destinationFromCredentials({ url: "falkor://user:pw@db.internal:7001" }), {
            host: "db.internal",
            port: 7001,
        });
        assert.deepEqual(destinationFromCredentials({ url: "redis://db.internal" }), {
            host: "db.internal",
            port: DEFAULT_FALKORDB_PORT,
        });
    });
});
