import type { TestContext } from "node:test";

// Replaces process.env for one test. t.mock.property would do this, but it needs
// Node 24.3 and package.json allows any Node 24.
export default function replaceEnv(t: TestContext, env: NodeJS.ProcessEnv): void {
    const original = process.env;
    process.env = env;
    t.after(() => { process.env = original; });
}

const TOKEN_STORAGE_KEYS = ["API_TOKEN_FALKORDB_URL", "PAT_FALKORDB_HOST", "PAT_FALKORDB_GRAPH_NAME", "FALKORDB_ALLOWED_HOSTS"];

/**
 * process.env without the shell's token-storage settings, so tests do not depend on them;
 * with `falkorDB`, tokens are stored in FalkorDB under the default graph name.
 */
export function tokenStorageEnv(falkorDB: boolean): NodeJS.ProcessEnv {
    const env = { ...process.env };
    for (const key of TOKEN_STORAGE_KEYS) delete env[key];
    if (falkorDB) env.PAT_FALKORDB_HOST = "tokens";
    return env;
}
