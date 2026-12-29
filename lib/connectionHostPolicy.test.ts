import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
    parseAllowedHosts,
    isDestinationAllowed,
    destinationFromCredentials,
    DEFAULT_FALKORDB_PORT,
} from "./connectionHostPolicy.ts";

describe("parseAllowedHosts", () => {
    it("returns null only when unset or blank (no policy)", () => {
        assert.equal(parseAllowedHosts(undefined), null);
        assert.equal(parseAllowedHosts(""), null);
        assert.equal(parseAllowedHosts("   "), null);
    });

    it("throws when set but listing no hosts, instead of disabling the policy", () => {
        for (const value of [",", " , , "]) {
            assert.throws(() => parseAllowedHosts(value), /FALKORDB_ALLOWED_HOSTS is set but lists no hosts/, value);
        }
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

    it("canonicalizes an expanded IPv6 literal to its compressed form", () => {
        assert.deepEqual(parseAllowedHosts("[0:0:0:0:0:0:0:1]:6379"), [{ host: "::1", port: 6379 }]);
        assert.deepEqual(parseAllowedHosts("[2001:0db8:0000:0000:0000:0000:0000:0001]"), [{ host: "2001:db8::1", port: null }]);
    });

    it("keeps the zone of a link-local IPv6 address", () => {
        const allowed = parseAllowedHosts("db.internal, [FE80:0::1%Eth0]:6379");
        assert.deepEqual(allowed, [{ host: "db.internal", port: null }, { host: "fe80::1%eth0", port: 6379 }]);
        assert.equal(isDestinationAllowed({ host: "fe80::1%eth0", port: 6379 }, allowed), true);
        assert.equal(isDestinationAllowed({ host: "fe80::1%eth1", port: 6379 }, allowed), false);
        assert.equal(isDestinationAllowed({ host: "fe80::1", port: 6379 }, allowed), false);
        for (const value of ["[fe80::1%]", "[%eth0]", "[db.internal%eth0]", "[fe80::1%a%b]"]) {
            assert.throws(() => parseAllowedHosts(value), /an IPv6 address must look like/, value);
        }
    });

    it("keeps a colon-bearing value that is not a valid IPv6 literal as-is", () => {
        assert.deepEqual(parseAllowedHosts("gg::1:2"), [{ host: "gg::1:2", port: null }]);
    });

    it("throws when brackets hold anything but an IPv6 address, instead of widening the list", () => {
        for (const value of ["[gg::1]", "[db.internal]:6379", "db.internal:6379,[db.internal]"]) {
            assert.throws(() => parseAllowedHosts(value), /must look like \[::1\]/, value);
        }
    });

    it("throws on an invalid explicit port instead of allowing any port", () => {
        for (const value of ["host:99999", "host:0", "host:abc", "host:", "[::1]:0", "[::1]:", "db.one, host:70000"]) {
            assert.throws(() => parseAllowedHosts(value), /the port must be an integer between 1 and 65535/, value);
        }
    });

    it("throws on a missing host or a malformed IPv6 entry", () => {
        assert.throws(() => parseAllowedHosts(":6379"), /the host is missing in ":6379"/);
        assert.throws(() => parseAllowedHosts("[::1"), /an IPv6 address must look like/);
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

    it("matches an expanded IPv6 entry against both the URL and discrete forms of that address", () => {
        // An expanded entry must accept the compressed hostname a URL login yields ([::1]) and
        // an expanded host from discrete credentials.
        const allowed = parseAllowedHosts("[0:0:0:0:0:0:0:1]:6379");
        assert.equal(isDestinationAllowed(destinationFromCredentials({ url: "falkor://[0:0:0:0:0:0:0:1]:6379" }), allowed), true);
        assert.equal(isDestinationAllowed(destinationFromCredentials({ host: "0:0:0:0:0:0:0:1", port: "6379" }), allowed), true);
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
