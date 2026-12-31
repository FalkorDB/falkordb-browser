import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { parseClusterNodes, parseConnectionType, parseInfoField, parseServerMode } from "./connectionInfo.ts";

describe("parseInfoField", () => {
    it("reads a field's trimmed value from an INFO reply", () => {
        assert.equal(parseInfoField("# Replication\r\nrole:master\r\nconnected_slaves:2\r\n", "connected_slaves"), "2");
        assert.equal(parseInfoField("role: slave \n", "role"), "slave");
    });

    it("matches the field name literally and only at a line start", () => {
        assert.equal(parseInfoField("axb:1\r\n", "a.b"), undefined);
        assert.equal(parseInfoField("master_port:1\r\nport:2\r\n", "port"), "2");
    });

    it("returns undefined for a missing field", () => {
        assert.equal(parseInfoField("role:master\r\n", "master_host"), undefined);
    });
});

describe("parseConnectionType", () => {
    for (const [name, info, expected] of [
        ["cluster", "role:master\r\nconnected_slaves:1\r\ncluster_enabled:1\r\n", "Cluster"],
        ["master with replicas", "role:master\r\nconnected_slaves:12\r\ncluster_enabled:0\r\n", "Sentinel"],
        ["replica (Redis)", "role:slave\r\nconnected_slaves:0\r\n", "Sentinel"],
        ["replica (Valkey)", "role:replica\r\n", "Sentinel"],
        ["master without replicas", "role:master\r\nconnected_slaves:0\r\ncluster_enabled:0\r\n", "Standalone"],
        ["no replication fields", "redis_version:8.10.2\r\n", "Standalone"],
    ] as const) {
        it(name, () => assert.equal(parseConnectionType(info), expected));
    }
});

describe("parseServerMode", () => {
    for (const [name, info, expected] of [
        ["Redis cluster (FalkorDB 4.x)", "redis_version:8.10.2\r\nredis_mode:cluster\r\n", "cluster"],
        ["Valkey cluster (FalkorDB 6.x)", "server_name:valkey\r\nserver_mode:cluster\r\n", "cluster"],
        ["Valkey sentinel", "server_mode:sentinel\r\n", "sentinel"],
        ["Redis standalone", "redis_mode:standalone\r\n", "standalone"],
        ["no mode field", "redis_version:8.10.2\r\n", "standalone"],
    ] as const) {
        it(name, () => assert.equal(parseServerMode(info), expected));
    }
});

describe("parseClusterNodes", () => {
    it("parses masters with slots and replicas, skipping blank lines", () => {
        const raw = [
            "a1 127.0.0.1:6380@16380 myself,master - 0 0 1 connected 0-5460",
            "b2 127.0.0.1:6381@16381 master - 0 0 2 connected 5461-10922 10923",
            "c3 127.0.0.1:6382@16382 slave a1 0 0 1 connected",
            "",
        ].join("\n");
        assert.deepEqual(parseClusterNodes(raw), [
            { host: "127.0.0.1", port: 6380, role: "master", slots: "0-5460" },
            { host: "127.0.0.1", port: 6381, role: "master", slots: "5461-10922 10923" },
            { host: "127.0.0.1", port: 6382, role: "slave", slots: undefined },
        ]);
    });

    it("prefers an announced hostname and brackets IPv6 addresses", () => {
        const raw = [
            "a1 10.0.0.1:6379@16379,node-a.example master - 0 0 1 connected 0-16383",
            "b2 ::1:6380@16380 slave a1 0 0 1 connected",
        ].join("\n");
        assert.deepEqual(parseClusterNodes(raw), [
            { host: "node-a.example", port: 6379, role: "master", slots: "0-16383" },
            { host: "[::1]", port: 6380, role: "slave", slots: undefined },
        ]);
    });

    it("skips nodes without a usable role or port", () => {
        const raw = [
            "a1 127.0.0.1:6380@16380 handshake - 0 0 0 connected",
            "b2 :0@0 master,noaddr - 0 0 0 connected",
            "c3 127.0.0.1@16382 master - 0 0 0 connected",
            "d4",
            "e5 127.0.0.1:6383@16383",
        ].join("\n");
        assert.deepEqual(parseClusterNodes(raw), []);
    });
});
