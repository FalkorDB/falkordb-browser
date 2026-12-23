import type { TestContext } from "node:test";

// Replaces process.env for one test. t.mock.property would do this, but it needs
// Node 24.3 and package.json allows any Node 24.
export default function replaceEnv(t: TestContext, env: NodeJS.ProcessEnv): void {
    const original = process.env;
    process.env = env;
    t.after(() => { process.env = original; });
}
