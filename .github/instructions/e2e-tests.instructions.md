---
applyTo: "e2e/**/*.ts"
---

# Playwright e2e

- Selectors and actions belong in page objects under `e2e/logic/POM/`; specs read like scenarios.
- Specs using `page`/`context`/`browser` fixtures import `test` from `e2e/infra/coverage.ts`.
- Tests run `fullyParallel` in Chromium and Firefox: use unique graph/user names per test (or
  serialize) and clean up what you create.
- Zero dangling tests: no unconditional `test.skip`/`test.describe.skip`/`fixme` and no `only` (environment-gated
  skips with a stated reason, e.g. missing API key, are fine), and a test that fails or passes only on retry is
  fixed at the root (`--repeat-each=10` to reproduce), never by raising retries/timeouts.
- Wait on conditions (`expect(...).toBeVisible()`, responses), never fixed sleeps.
- Common causes of flaky tests here:
  - Reading a value once (`expect(page.url())`, `textContent()`) instead of polling (`toHaveURL`, `expect.poll`).
  - Acting on the canvas too early: use `waitForCanvasAnimationToEnd` and the click/drag helpers of `GraphPage`, which
    wait for the final fit and for the canvas to find the node.
  - Parallel tests share one database: their graphs show up in your lists, and deleting one can raise an error toast
    that replaces the toast you expect or takes the Escape meant for a menu.
  - Treating a mocked answer as read once `route.fulfill` resolves: the page reads it later, and may first send
    requests caused by an earlier answer. Let earlier answers settle before you change what the mock returns.
- Contexts made through `BrowserWrapper` inherit the active project's viewport/touch/storageState.
- Coerce Cypher count values with `Number()` before exact comparisons.
