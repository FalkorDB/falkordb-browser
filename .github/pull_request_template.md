## What and why

<!-- One or two sentences. Link the issue. Use a conventional-commit title (feat:, fix:, docs:, …). -->

## Checklist

<!-- The author (or agent) completes and ticks every item except the last one without waiting for
     human review; see "A PR is ready only when" in .github/copilot-instructions.md. -->

- [ ] Tests added/updated; `npm run lint`, `npx tsc --noEmit`, `npm run test:coverage` pass; patch coverage ≥ 95% (CI enforces 85%)
- [ ] Docs updated (README / swagger spec (enforced for API routes) / `.env.local.template` / Helm) — or not needed
- [ ] Design doc in `docs/design/` created/updated — or not needed
- [ ] Code is concise, efficient and clear (no dead code, duplication or speculative options)
- [ ] **AI review decision report** posted after the first review round, the maintainer's answer applied, and every thread answered and resolved
- [ ] Superpowers code review (`requesting-code-review`) run on the full diff; every Critical/Important finding fixed or answered
- [ ] CI is green on the final commit (watched to the end) with zero dangling tests (none failing, flaky or newly skipped)
- [ ] Human review: maintainer comments answered and resolved (ticked after human review; it does not block the items above)
