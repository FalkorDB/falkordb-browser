const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { test } = require("node:test");
const { pathToFileURL } = require("node:url");

const script = path.resolve(__dirname, "../scripts/prepare-server.mjs");

function fixture(t) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "browser-prepare-server-"));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const desktop = path.join(root, "desktop");
    const bootstrap = path.join(root, "bootstrap.cjs");
    const scriptUrl = pathToFileURL(script).href;
    const fakeScript = path.join(desktop, "scripts", "prepare-server.mjs");
    // Redirect only the script's location; all file operations and pruning remain real.
    const urlShim = `import { fileURLToPath as real } from "node:url";
export function fileURLToPath(value) {
  return String(value) === ${JSON.stringify(scriptUrl)} ? ${JSON.stringify(fakeScript)} : real(value);
}`;
    fs.writeFileSync(bootstrap, `const { registerHooks } = require("node:module");
registerHooks({ resolve(specifier, context, next) {
  if (context.parentURL === ${JSON.stringify(scriptUrl)} && specifier === "node:url")
    return { url: ${JSON.stringify(`data:text/javascript,${encodeURIComponent(urlShim)}`)}, shortCircuit: true };
  return next(specifier, context);
} });`);
    const write = (relative, content) => {
        const file = path.join(root, relative);
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, content);
    };
    const run = () => spawnSync(process.execPath, ["--require", bootstrap, script], { encoding: "utf8" });
    return { root, write, run };
}

test("prepare-server refuses a missing standalone build without removing an existing server", (t) => {
    const { root, write, run } = fixture(t);
    write("desktop/server/previous.txt", "keep");
    const result = run();
    assert.equal(result.status, 1);
    assert.match(result.stderr, /No standalone build.*Run `npm run build:web` first/);
    assert.equal(fs.readFileSync(path.join(root, "desktop/server/previous.txt"), "utf8"), "keep");
});

test("prepare-server replaces stale output, copies build assets and excludes private state", (t) => {
    const { root, write, run } = fixture(t);
    write(".next/standalone/server.js", "server");
    write(".next/standalone/node_modules/sample/index.js", "dependency");
    write(".next/standalone/.env.local", "private");
    write(".next/standalone/.data/tokens.json", "private");
    write(".next/standalone/uploads/file.csv", "private");
    write(".next/static/chunks/app.js", "static");
    write("public/logo.svg", "logo");
    write("desktop/lib/server-entry.cjs", "entry");
    write("desktop/server/stale.txt", "stale");
    const result = run();
    assert.equal(result.status, 0, result.stderr);
    const out = path.join(root, "desktop/server");
    for (const [file, contents] of [
        ["server.js", "server"],
        ["node_modules/sample/index.js", "dependency"],
        [".next/static/chunks/app.js", "static"],
        ["public/logo.svg", "logo"],
        ["desktop-entry.cjs", "entry"],
    ]) {
        assert.equal(fs.readFileSync(path.join(out, file), "utf8"), contents);
    }
    for (const file of ["stale.txt", ".env.local", ".data", "uploads"]) {
        assert.equal(fs.existsSync(path.join(out, file)), false, file);
    }
    assert.match(result.stdout, /Left out of the app: \.data, \.env\.local, uploads/);
    assert.match(result.stdout, /Prepared server in /);
    assert.equal(fs.readFileSync(path.join(root, ".next/standalone/.env.local"), "utf8"), "private");
});
