const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const afterPack = require("../scripts/after-pack.cjs").default;

const serverEntry = fs.readFileSync(path.join(__dirname, "../lib/server-entry.cjs"), "utf8");

function runServerEntry({ configuredPort, boundAddress }) {
    const messages = [];
    const listenCalls = [];
    let listenResult;

    class Server extends EventEmitter {
        listen(...args) {
            listenCalls.push(args);
            this.emit("listening");
            return this;
        }

        address() {
            return boundAddress;
        }
    }

    const server = new Server();
    const serverFile = path.join("/bundle", "server.js");
    const fakeRequire = (specifier) => {
        if (specifier === "node:net") return { Server };
        if (specifier === "node:path") return path;
        if (specifier === serverFile) {
            listenResult = server.listen(boundAddress?.port ?? configuredPort);
            return {};
        }
        throw new Error(`Unexpected require: ${specifier}`);
    };

    vm.runInNewContext(serverEntry, {
        __dirname: "/bundle",
        process: {
            env: { PORT: String(configuredPort) },
            parentPort: { postMessage: (message) => messages.push(message) },
        },
        require: fakeRequire,
    }, { filename: path.join(__dirname, "../lib/server-entry.cjs") });

    return { listenCalls, listenResult, messages, server };
}

function afterPackContext() {
    return {
        electronPlatformName: "linux",
        appOutDir: path.join(__dirname, "packaged-app"),
        packager: { appInfo: { productFilename: "FalkorDB Browser" } },
    };
}

test("afterPack rejects a missing prepared server before replacing app resources", async (t) => {
    const serverFile = path.join(__dirname, "../server/server.js");
    const existsSync = fs.existsSync;
    let removed = false;
    t.mock.method(fs, "existsSync", (file) =>
        file === serverFile ? false : existsSync(file));
    t.mock.method(fs, "rmSync", () => {
        removed = true;
    });

    await assert.rejects(
        afterPack(afterPackContext()),
        /desktop\/server is missing\. Run `npm run prepare:server` first\./,
    );
    assert.equal(removed, false);
});

test("afterPack replaces the app's server resources with the prepared standalone server", async (t) => {
    const serverFile = path.join(__dirname, "../server/server.js");
    const existsSync = fs.existsSync;
    const removals = [];
    const copies = [];
    t.mock.method(fs, "existsSync", (file) =>
        file === serverFile ? true : existsSync(file));
    t.mock.method(fs, "rmSync", (...args) => removals.push(args));
    t.mock.method(fs, "cpSync", (...args) => copies.push(args));

    await afterPack(afterPackContext());

    const source = path.join(__dirname, "../server");
    const target = path.join(__dirname, "packaged-app", "resources", "server");
    assert.deepEqual(removals, [[target, { recursive: true, force: true }]]);
    assert.deepEqual(copies, [[source, target, { recursive: true, verbatimSymlinks: true }]]);
});

test("server-entry reports when its own server listens on the configured port", () => {
    const port = 43210;
    const result = runServerEntry({ configuredPort: port, boundAddress: { port } });

    assert.deepEqual(result.listenCalls, [[port]]);
    assert.equal(result.listenResult, result.server);
    assert.equal(result.messages.length, 1);
    assert.equal(result.messages[0].type, "listening");
    assert.equal(result.messages[0].port, port);
});

test("server-entry ignores another port and non-TCP listening addresses", () => {
    for (const boundAddress of [{ port: 43211 }, "/tmp/server.sock", null]) {
        const result = runServerEntry({ configuredPort: 43210, boundAddress });
        assert.deepEqual(result.messages, []);
    }
});
