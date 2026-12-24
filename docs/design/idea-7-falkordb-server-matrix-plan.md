# FalkorDB 4.x and 6.x server matrix

Status — implementation in progress; the client, compatibility fixes, CI matrix and
documentation are being consolidated into one PR.

Goal — keep FalkorDB Browser green against both supported server engines: 4.x (C) and
6.x (Rust/Valkey), while detecting differences before a server image release reaches users.

Problem today — PR CI used one old 4.x image, so 6.x message wording, schema replies,
TLS ownership, CSV import permissions and engine behavior could drift unnoticed. The
scheduled canary also covered only the 6.x-style `latest` image.

Mechanism — `.github/workflows/playwright.yml` pins `v4.22.5` and `6.4.0` for its
smoke and browser matrix jobs, and runs on every pull request and on pushes to `main`
and `staging`. Pushes test both lines; a pull request tests 6.x only, unless it changes
server-sensitive code (`BOTH_LINES_PATHS` in `.github/scripts/falkordb-lines.mjs`). Steps that start containers (ACL persistence, TLS, cluster, Docker smoke)
read the workflow-level `FALKORDB_4X_IMAGE` / `FALKORDB_6X_IMAGE`; job `services` cannot read
`env`, so the smoke and shard service images repeat the same tags as literals, as does
the drift canary's 4.x pin. A version bump updates every copy. Its `server-matrix result` job requires
success from every smoke, browser, stateless, TLS, cluster and Docker smoke leg of the
selected lines. `.github/workflows/nextjs.yml` retains the unit/build coverage job.
`.github/scripts/falkordb-line-check.mjs` reads `MODULE LIST` by module name and rejects a
wrong server line, including on the separate ACL persistence fixture. Drift fixtures in
`lib/cypherErrorDriftCases.ts` can specify 4.x and 6.x expectations. Coverage uploads
include the server line in the artifact name.

Tests — unit tests cover the line guard, line selection and catalog resolution; the smoke
tests, Playwright shards, stateless, TLS, cluster and Docker smoke jobs are configured for
both lines and run on the selected ones. Gate tests cover the aggregate and the legacy and matrix coverage layouts.
New pure modules (`lib/connectionInfo.ts`, `lib/graphMetadata.ts`) join the 100%
`test:coverage` gate, and changed helpers (`lib/cypherErrors.ts`,
`lib/cypherDiagnostics.ts`, `app/lib/csv-load-url.ts`) get unit tests for every new
branch; route and UI changes are covered by Playwright on the selected server lines. Together
they target the ≥ 95% patch bar; Codecov's `coverage/patch` reports the measured value.
The drift canary covers pinned 4.x, `latest`, `latest-redis` and `edge`. The TLS job's
certificate generation, runner-owned keys and mTLS readiness check were reproduced
locally on 4.22.5 and 6.2.1, where all 28 `@tls` tests passed in Chromium and Firefox;
DH parameter generation makes the first start take tens of seconds. Local runs against
real three-master clusters on 4.22.5 and 6.2.1 passed the cluster suite in Chromium and
Firefox; both server-line cluster jobs have also passed in GitHub Actions.

Risks and deferred — 6.x-Redis is covered by the canary rather than every PR. Enterprise
features and Graph offloading remain outside community-image CI. The privileged
coverage status workflow runs the default branch's gate, not pull request code: deploy
the backward-compatible gate to `staging` before changing the workflow job names or
smoke location, and verify both layouts during rollout. Configure branch protection only
after the aggregate job has reported on `staging`, with maintainer authorization.
