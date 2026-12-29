import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
    TOKEN_GRAPH_NOT_FOUND,
    isTokenStorageGraph,
    isTokenStorageGraphPath,
    sharedTokenStoreWarning,
    tokenGraphName,
    usesFalkorDBTokenStorage,
} from "./tokenStorageGraph.ts";

const url = { API_TOKEN_FALKORDB_URL: "falkor://tokens:6379" };
const host = { PAT_FALKORDB_HOST: "tokens" };

describe("usesFalkorDBTokenStorage", () => {
    it("is on with API_TOKEN_FALKORDB_URL or PAT_FALKORDB_HOST, and off otherwise", () => {
        assert.equal(usesFalkorDBTokenStorage(url), true);
        assert.equal(usesFalkorDBTokenStorage(host), true);
        assert.equal(usesFalkorDBTokenStorage({}), false);
        assert.equal(usesFalkorDBTokenStorage({ API_TOKEN_FALKORDB_URL: "", PAT_FALKORDB_HOST: "" }), false);
    });

    it("reads process.env by default", () => {
        const saved = { ...process.env };
        try {
            delete process.env.API_TOKEN_FALKORDB_URL;
            delete process.env.FALKORDB_ALLOWED_HOSTS;
            process.env.PAT_FALKORDB_HOST = "tokens";
            process.env.PAT_FALKORDB_GRAPH_NAME = "tok";
            assert.equal(usesFalkorDBTokenStorage(), true);
            assert.equal(tokenGraphName(), "tok");
            assert.equal(isTokenStorageGraph("tok"), true);
            assert.equal(isTokenStorageGraphPath("/api/graph/tok"), true);
            assert.equal(sharedTokenStoreWarning({ host: "tokens", port: 6379 })?.includes('"tok"'), true);
        } finally {
            process.env = saved;
        }
    });
});

describe("tokenGraphName", () => {
    it("defaults to token_management and honors PAT_FALKORDB_GRAPH_NAME", () => {
        assert.equal(tokenGraphName({}), "token_management");
        assert.equal(tokenGraphName({ PAT_FALKORDB_GRAPH_NAME: "pats" }), "pats");
    });
});

describe("isTokenStorageGraph", () => {
    it("matches the token graph only when FalkorDB token storage is in use", () => {
        assert.equal(isTokenStorageGraph("token_management", url), true);
        assert.equal(isTokenStorageGraph("token_management", host), true);
        assert.equal(isTokenStorageGraph("token_management", {}), false);
        assert.equal(isTokenStorageGraph("movies", url), false);
        assert.equal(isTokenStorageGraph("Token_Management", url), false);
        assert.equal(isTokenStorageGraph("pats", { ...url, PAT_FALKORDB_GRAPH_NAME: "pats" }), true);
        assert.equal(isTokenStorageGraph("token_management", { ...url, PAT_FALKORDB_GRAPH_NAME: "pats" }), false);
    });
});

describe("isTokenStorageGraphPath", () => {
    it("matches the graph segment of every graph route, encoded or not", () => {
        for (const path of [
            "/api/graph/token_management",
            "/api/graph/token_management/",
            "/api/graph/token_management/export",
            "/api/graph/token_management/node/1/label",
            "/api/graph/token%5Fmanagement",
            "/api/graph/%74oken_management/info",
        ]) assert.equal(isTokenStorageGraphPath(path, url), true, path);
    });

    it("leaves other paths, other graphs and file storage alone", () => {
        for (const path of [
            "/api/graph",
            "/api/graph/",
            "/api/graph/movies",
            "/api/graph/config/MAX_QUEUED_QUERIES",
            "/api/upload/token_management",
            "/graph/token_management",
            "/api/graph/token_management_copy",
            "/api/graph/%E0%A4%A",
        ]) assert.equal(isTokenStorageGraphPath(path, url), false, path);
        assert.equal(isTokenStorageGraphPath("/api/graph/token_management", {}), false);
    });

    it("leaves the fixed config and stubs routes alone, but not deeper graph routes", () => {
        for (const name of ["config", "stubs"]) {
            const env = { ...url, PAT_FALKORDB_GRAPH_NAME: name };
            assert.equal(isTokenStorageGraphPath(`/api/graph/${name}`, env), false, name);
            assert.equal(isTokenStorageGraphPath(`/api/graph/${name}/`, env), false, name);
            assert.equal(isTokenStorageGraphPath(`/api/graph/${name}/count/nodes`, env), true, name);
            assert.equal(isTokenStorageGraphPath(`/api/graph/${name}/node/1/label`, env), true, name);
        }
        const config = { ...url, PAT_FALKORDB_GRAPH_NAME: "config" };
        assert.equal(isTokenStorageGraphPath("/api/graph/config/RESULTSET_SIZE", config), false);
        // Next.js matches the fixed name against the raw path, so an encoded one reaches the graph routes.
        assert.equal(isTokenStorageGraphPath("/api/graph/%63onfig/count", config), true);
        assert.equal(isTokenStorageGraphPath("/api/graph/%63onfig/0", config), true);
        assert.equal(isTokenStorageGraphPath("/api/graph/%63onfig", config), true);
        assert.equal(isTokenStorageGraphPath("/api/graph/stubs/export", { ...url, PAT_FALKORDB_GRAPH_NAME: "stubs" }), true);
        assert.equal(isTokenStorageGraphPath("/api/graph/toString", { ...url, PAT_FALKORDB_GRAPH_NAME: "toString" }), true);
    });

    it("compares a malformed escape raw instead of throwing", () => {
        assert.equal(isTokenStorageGraphPath("/api/graph/%E0%A4%A", { ...url, PAT_FALKORDB_GRAPH_NAME: "%E0%A4%A" }), true);
    });
});

describe("TOKEN_GRAPH_NOT_FOUND", () => {
    it("reads as a missing graph", () => {
        assert.deepEqual(TOKEN_GRAPH_NOT_FOUND, { message: "Graph not found" });
    });
});

describe("sharedTokenStoreWarning", () => {
    const store = { host: "falkordb", port: 6379 };

    it("warns when no allowlist is set, since users may then connect anywhere", () => {
        const warning = sharedTokenStoreWarning(store, url);
        assert.match(warning ?? "", /falkordb:6379, which users can also connect to/);
        assert.match(warning ?? "", /"token_management" graph/);
        assert.match(warning ?? "", /FALKORDB_ALLOWED_HOSTS/);
    });

    it("warns when the allowlist admits the token store", () => {
        assert.notEqual(sharedTokenStoreWarning(store, { FALKORDB_ALLOWED_HOSTS: "falkordb" }), null);
        assert.notEqual(sharedTokenStoreWarning(store, { FALKORDB_ALLOWED_HOSTS: "other,falkordb:6379" }), null);
    });

    it("stays quiet when the allowlist excludes the token store", () => {
        assert.equal(sharedTokenStoreWarning(store, { FALKORDB_ALLOWED_HOSTS: "users-db" }), null);
        assert.equal(sharedTokenStoreWarning(store, { FALKORDB_ALLOWED_HOSTS: "falkordb:6380" }), null);
    });

    it("stays quiet when the allowlist is malformed, since every connection is then refused", () => {
        assert.equal(sharedTokenStoreWarning(store, { FALKORDB_ALLOWED_HOSTS: "falkordb:notaport" }), null);
    });
});
