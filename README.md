<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="public/icons/Browser-dark.svg">
    <img alt="FalkorDB Browser" src="public/icons/Browser-light.svg" width="420">
  </picture>
</p>

<p align="center">
  <b>Query, visualize and manage <a href="https://falkordb.com">FalkorDB</a> graphs from your browser.</b>
</p>

<p align="center">
  <a href="https://hub.docker.com/r/falkordb/falkordb-browser/"><img alt="Docker pulls" src="https://img.shields.io/docker/pulls/falkordb/falkordb-browser?label=Docker"></a>
  <a href="https://discord.gg/6M4QwDXn2w"><img alt="Discord" src="https://img.shields.io/discord/1146782921294884966?style=flat-square"></a>
  <a href="https://github.com/FalkorDB/falkordb-browser/actions/workflows/nextjs.yml"><img alt="Build" src="https://github.com/FalkorDB/falkordb-browser/actions/workflows/nextjs.yml/badge.svg?branch=main"></a>
  <a href="https://github.com/FalkorDB/falkordb-browser/actions/workflows/playwright.yml"><img alt="Playwright Tests" src="https://github.com/FalkorDB/falkordb-browser/actions/workflows/playwright.yml/badge.svg?branch=main"></a>
  <a href="https://app.codecov.io/gh/FalkorDB/falkordb-browser/tree/main"><img alt="Coverage (main)" src="https://img.shields.io/codecov/c/github/FalkorDB/falkordb-browser/main?label=coverage%20%28main%29"></a>
  <a href="https://app.codecov.io/gh/FalkorDB/falkordb-browser/tree/staging"><img alt="Coverage (staging)" src="https://img.shields.io/codecov/c/github/FalkorDB/falkordb-browser/staging?label=coverage%20%28staging%29"></a>
</p>

<p align="center">
  <img alt="Writing a Cypher query, running it and exploring 528 nodes and 1,561 relationships in 2D and 3D" src="docs/assets/falkordb-browser-demo.gif" width="900">
</p>

<p align="center">
  <a href="https://app.falkordb.cloud"><b>Try FalkorDB Cloud</b></a> ·
  <a href="https://browser.falkordb.com">Live browser</a> ·
  <a href="#documentation">Documentation</a> ·
  <a href="https://docs.falkordb.com">FalkorDB docs</a> ·
  <a href="https://discord.gg/6M4QwDXn2w">Discord</a>
</p>

---

FalkorDB Browser is the web interface for FalkorDB. Connect to a database, write Cypher,
see the result as an interactive graph or a table, edit data in place and administer the
server, all from one place. It runs as a Docker image, on Kubernetes, as a desktop app or
behind a mobile shell.

## Highlights

- **Cypher editor.** Syntax highlighting, autocomplete, inline diagnostics with
  "Did you mean…?" quick fixes, and a searchable query history. Syntax markers account
  for Unicode and server position differences on FalkorDB 4.x and 6.x.
- **Interactive graph canvas.** Explore results in 2D or 3D, search elements, filter by label
  and relationship type, and style nodes per label (color, size, caption).
- **Tables and query plans.** Switch to a table view, and read `EXPLAIN` and `PROFILE` output
  as a tree.
- **Edit in place.** Create, edit and delete nodes and relationships from the canvas.
- **Graph management.** Create, duplicate, export and delete graphs; import CSV through
  `LOAD CSV` or run Cypher batch files.
- **AI assistance (optional).** Chat (English to Cypher), **Fix with AI** and **Optimize**, with
  OpenAI, Groq, xAI, Ollama or LM Studio models.
- **Administration.** Users and roles, database configuration, personal access tokens, and an
  OpenAPI reference served at `/docs`.
  Changing your own database user's password signs you out and prefills the database connection for sign-in with the new password. Submitting a password that is already accepted for your user is rejected without changing the user or signing you out.
  If a shared session ends while the change is completing, the initiating tab still reports the result without overwriting an edited form or an explicit connection target.
  If a connection error prevents confirmation of the password change, the browser warns that it may or may not have succeeded. If you need to sign in, try the new password and then the old password.
  Existing TLS files are temporarily reused, but newly uploaded files take precedence; a client certificate and key must be uploaded together.

See the [feature overview](readme-browser.md) for every page, panel and workflow.

FalkorDB Browser supports FalkorDB 4.x (C engine) and 6.x (Rust engine), on Redis or
Valkey-backed server distributions. CI validates pinned 4.x and 6.x releases; `latest`
continues to be the local quick-start image and the drift-canary target.

## Quick start

Run FalkorDB and the browser in one container:

```bash
docker run -p 3000:3000 -p 6379:6379 -it --rm falkordb/falkordb:latest
```

Open [http://localhost:3000](http://localhost:3000) and connect to `localhost:6379`.

> [!IMPORTANT]
> The image ships no default `AUTH_SECRET`, so sessions end whenever the container is
> recreated. For anything long-lived, or for more than one replica, set your own:
> `-e AUTH_SECRET="$(openssl rand -hex 32)"`. See
> [Configuration and operations](docs/configuration.md) for public URLs, reverse proxies,
> TLS and token storage.

## Installation

| Option | Use it for |
| --- | --- |
| [Docker, database + browser](#quick-start) | Trying it out and local development |
| [Browser-only Docker image](docs/configuration.md#browser-only-docker-image) | Pointing the browser at an existing FalkorDB |
| [Preconfigured connection](docs/configuration.md#start-already-connected-preconfigured-connection) | GitOps deployments that open straight onto the graph list |
| [Kubernetes with Helm](#deploy-to-kubernetes-with-helm) | Production clusters |
| [Desktop app](desktop/README.md) | Electron app for macOS, Windows and Linux |
| [Mobile app](mobile/README.md) | iOS and Android shell over an AWS-hosted browser |
| [From source](#build-and-run-from-source) | Contributing |
| [Nix and NixOS](#nix-and-nixos) | Building, running and developing with Nix only |

Desktop installers are available from GitHub release notes; the browser does not
provide direct installer downloads. macOS releases require configured signing and
notarization credentials. For legacy unsigned releases and their security caveat,
see the [desktop app notes](./desktop/README.md#legacy-macos-gatekeeper).

### Deploy to Kubernetes with Helm

Deploy the FalkorDB Browser to your Kubernetes cluster using Helm:

```bash
# Install the chart
helm install falkordb-browser oci://ghcr.io/falkordb/helm-charts/falkordb-browser

# Access via port-forward
kubectl port-forward svc/falkordb-browser 3000:3000
```

Or install from source:

```bash
# Clone the repository
git clone https://github.com/FalkorDB/falkordb-browser.git
cd falkordb-browser

# Install the chart
helm install falkordb-browser ./helm/falkordb-browser

# Access via port-forward
kubectl port-forward svc/falkordb-browser 3000:3000
```

For detailed configuration options and examples, see the [Helm chart documentation](./helm/falkordb-browser/README.md).

### Build and run from source

Requires Node.js 24 or later (`engines` in `package.json`) and a FalkorDB instance, for
example `docker run -p 6379:6379 -it --rm falkordb/falkordb:latest`.

```bash
git clone https://github.com/FalkorDB/falkordb-browser.git
cd falkordb-browser
cp .env.local.template .env.local
# Set ENCRYPTION_KEY in .env.local to the output of: openssl rand -hex 32
npm ci
npm run dev
```

Open [http://localhost:3000](http://localhost:3000).

### Nix and NixOS

The repository is a Nix flake (Linux; the dev shell also works on Apple silicon macOS).
Nothing but Nix with flakes enabled is needed:

```bash
nix run github:FalkorDB/falkordb-browser/staging   # build and start the production server
nix build                                         # build it: ./result/bin/falkordb-browser
nix develop                                       # Node 24 + tools; then npm ci, npm run dev, npm test, …
nix run .#e2e                                     # FHS shell for Playwright (see Testing)
```

`direnv allow` loads the dev shell automatically (`.envrc`). FalkorDB is not packaged in
nixpkgs; run it with Docker or Podman as above (`virtualisation.podman.enable = true;` on
NixOS).

The production server listens on `127.0.0.1:3000`; set `PORT`, and `FALKORDB_BROWSER_HOST`
(for example `0.0.0.0`) to make it reachable from other machines. Its writable state (API
tokens, CSV import files, and the generated `AUTH_SECRET` and `ENCRYPTION_KEY`) lives in
`$XDG_STATE_HOME/falkordb-browser` (`~/.local/state/falkordb-browser`), or in
`FALKORDB_BROWSER_STATE_DIR`. All other settings are the environment variables in
[`.env.local.template`](.env.local.template). The license (SSPL) is unfree in nixpkgs terms:
the flake allows this one package, but if you use `overlays.default`, allow it in your own
nixpkgs config. Design and maintenance notes: [docs/design/nix-support-plan.md](docs/design/nix-support-plan.md).

## Screenshots

| ![Query History panel listing recent Cypher queries next to an editable query](https://github.com/user-attachments/assets/658fa59f-5316-475c-8bd7-b26651e9902c) | ![Graph canvas with a node selected and its properties open for editing](https://github.com/user-attachments/assets/ee907fa6-038c-462b-9240-456a2d2c2a99) |
|---------------------------------------------------|---------------------------------------------------|

## Documentation

| Guide | What it covers |
| --- | --- |
| [Feature overview](readme-browser.md) | Every page, panel and common workflow |
| [User guide](docs/user-guide.md) | Query limits, error help, AI optimization, tab restore, tutorial samples, access tokens |
| [Large graphs in 3D](docs/large-graphs-3d.md) | Device and GPU budgets before rendering in 3D |
| [Configuration and operations](docs/configuration.md) | Environment, reverse proxies, trusted origins, sessions, token storage, CSV import storage |
| [Upgrading](docs/upgrading.md) | Breaking changes to check before upgrading |
| [Helm chart](helm/falkordb-browser/README.md) | Every chart value, with examples |
| API reference | Swagger UI at `/docs` on any running instance |
| [Design docs](docs/design/README.md) | Implementation plans for non-trivial features |

## Contributing

Issues and pull requests are welcome. Feature work targets the `staging` branch; `main` is
the release branch. Before opening a pull request, run `npm run lint`, `npx tsc --noEmit` and
`npm run test:coverage`. On NixOS, or with Nix and no Node.js installed, run them inside
`nix develop` (see [Nix and NixOS](#nix-and-nixos)).

### Contributing with AI agents

Agent rules (coverage bar, docs and design-doc upkeep, PR readiness including resolving every
review thread) live in [`.github/copilot-instructions.md`](./.github/copilot-instructions.md),
shared with Claude Code through [`CLAUDE.md`](./CLAUDE.md); path-specific rules are in
`.github/instructions/`. PR readiness needs the [superpowers](https://github.com/obra/superpowers)
plugin (install commands in the instructions). Design plans are in [`docs/design/`](./docs/design/README.md).
Claude Code also loads the project skills in [`.claude/skills/`](./.claude/skills): `nix-dev`
(running the project on NixOS) and `nix-maintain` (changing or debugging the Nix packaging).

### Testing

* **Unit tests** (Node's built-in test runner, no extra tooling): `npm test`
  Runs the `*.test.ts` suites under `app/`, `lib/`, and `components/`, plus the coverage-tooling tests under `.github/scripts/`. Gated in CI by the **Build**
  workflow. These execute TypeScript directly via `node --test`, which relies on native
  type-stripping, so they need the same **Node ≥ 24** as the app (CI runs Node 24).
* **Docker security scans** build the image with a fresh Alpine package upgrade, even
  when other build layers are cached. The image scan runs on pushes to `main` and
  `staging` and daily (**Daily security scan**), not on pull requests. For local builds that need current security fixes,
  use `docker build --no-cache-filter base,runner -t falkordb-browser .`; an ordinary cached
  build may reuse an older package upgrade.
* **Unit coverage gate**: `npm run test:coverage` — runs the unit tests and enforces **100%**
  line/branch/function coverage on the modules it lists (`lib/cypherSuggestions.ts`,
  `lib/cypherDiagnostics.ts`, `lib/aiFix.ts`, `lib/cypherErrors.ts`, `lib/graphExpansion.ts`,
  `lib/clipboard.ts`, …).
* **Codebase coverage** (the Codecov badges): measured over **every source file** — `app/`,
  `lib/`, `components/`, `auth.ts`, `proxy.ts` and the desktop and mobile shells, without
  tests, type declarations or the generated grammar — by every kind of test: unit, smoke,
  e2e (browser and server side), desktop and mobile. A file no test loads counts as 0%.
  Each CI job records raw V8 coverage and turns it into a report with
  `.github/scripts/coverage-report.mjs`, and Codecov merges the reports per commit. The
  **Coverage status** workflow is the gate: once every coverage workflow a commit triggers
  has finished, and Codecov has processed their uploads, it requires **85%** of the whole
  codebase (`coverage/project` on PRs, `coverage/project (push)` on commits pushed to `main`
  and `staging`) and of the lines a PR changes (`coverage/patch`). A coverage job whose
  tests or report fail, are skipped or are cancelled fails the gate, since its coverage is
  incomplete; failures in jobs that produce no coverage (installers,
  the security scan) do not, and a Codecov upload error never fails a test job
  (`.github/scripts/coverage-gate.mjs`). After "Re-run failed jobs", a job that did not
  run again counts by the steps of its earlier attempt. The gate supports the legacy jobs and the
  FalkorDB 4.x/6.x matrix, requiring each matrix job and upload, including Docker
  coverage when Playwright runs. If the trusted base has moved smoke coverage to a
  path-filtered matrix Playwright workflow, a legitimate skip uses carried-forward
  smoke coverage; before that migration, Build must still produce its smoke coverage.
  A pull request may test the 6.x line only (see the Playwright entry below): the gate
  accepts its missing 4.x jobs only when the trusted base chooses lines per trigger and
  the gate's own copy of the line policy (the default branch's) allows 6.x only for every
  file the pull request changes. It still requires every 6.x job and upload, and measures
  the pull request on its own uploads: no 4.x coverage is carried forward, since a 4.x
  report covers the files the pull request changes. Pushes always test both lines.
  When the gate runs, it reads requirements from the current target branch
  rather than the PR's potentially stale base SHA. Before each success it checks
  for PR retargeting and changes to the coverage workflow definitions; unrelated
  base advances do not invalidate the result. A later base advance does not
  itself refresh an existing PR status: rerun the gate and relevant coverage
  workflows after base requirements change.
  For PRs changing a workflow and more than 300 files, the gate conservatively
  applies that workflow's base filters to the changed files returned by GitHub;
  unchanged filtered workflows retain GitHub's trigger decision, while unfiltered
  workflows are required regardless of file count. At GitHub's 3,000-file
  API limit, differing base and head definitions are treated as changed because
  the workflow's file record may be missing; a changed or deleted workflow is
  required even if the returned paths are filtered out. GitHub may have skipped a
  run based on its first 300 files, requiring the PR to be split or the run restored.
  GitHub's PR-files API returns at most 3,000 files, so it cannot check files beyond
  that limit.
  Dependabot runs only get Dependabot secrets, so
  `CODECOV_TOKEN` must also be set as a Dependabot secret for their coverage to upload.
  Manual (`workflow_dispatch`) runs do not upload: the gate does not count them, and their
  uploads, named like the PR's or push's, would stand in for one that was lost.
  Each job keeps its report as a `coverage-*` workflow artifact for 3 days.
  Locally:
  ```bash
  rm -rf coverage
  NODE_V8_COVERAGE=coverage/raw/unit npm run test:coverage
  node .github/scripts/coverage-report.mjs unit coverage/raw/unit   # coverage/unit/index.html
  ```
  For e2e coverage, build with `COVERAGE=1 npm run build`, start the server with
  `NODE_V8_COVERAGE=coverage/raw/e2e npm start`, run Playwright with
  `E2E_COVERAGE_DIR=$PWD/coverage/raw/e2e`, stop the server (it writes its coverage on
  exit), then `node .github/scripts/coverage-report.mjs e2e coverage/raw/e2e`. Pages are
  recorded in Chromium only; a spec that uses Playwright's `page`, `context` or `browser`
  fixtures imports `test` from `e2e/infra/coverage.ts` so its pages are recorded too.
  V8 drops a document's counts when the document is replaced, so the recorder saves them
  before each `page.goto` and `page.reload`; what ran before a navigation the app starts
  itself (such as a redirect after sign-out) is not counted.
  Browser-running CI jobs use `REQUIRE_BROWSER_COVERAGE=1` when generating the report:
  missing recordings or recorder errors fail collection, even when server coverage exists.
  Original script responses are captured in case Chromium loses a source during
  navigation; a source missing from both the recording and its response fails collection.
  Server-only test jobs do not require or launch a browser. For each server line (4.x and
  6.x) the updated gate waits for the smoke upload, all six shard uploads and the TLS,
  cluster, stateless and Docker uploads,
  not just an `e2e` or `smoke` flag from one job.
  It waits up to 15 minutes for required uploads to appear
  and finish processing before reporting missing names. Docker coverage is
  required for the PR and push Playwright runs the gate checks; manual runs do
  not upload coverage.

  Docker smoke tests still check the normal production image first. They also run against
  a separate image built with `--build-arg COVERAGE=1`; its browser and server coverage
  is uploaded separately for each server line. The report uses that container's exact `.next` artifacts
  and `COVERAGE_SERVER_ROOT=/app` to translate server paths into the reporting checkout.
  Server mappings use the V8 source-map cache or the container's copied external map;
  a missing referenced server map fails reporting rather than silently dropping hits.
  The default Docker build remains optimized and does not expose browser source maps.
  The Playwright workflow runs for every pull request, including documentation-only
  changes and PRs targeting a stacked branch.
* **Smoke tests vs a real FalkorDB**: `npm run test:smoke` — runs every `lib/**/*.smoke.ts`
  suite against the actual server error wording. This covers the "Did you mean…?"
  suggestions and the **error-hint drift guard**: each entry in the hint catalog
  (`lib/cypherErrors.ts`) is paired with a query in `lib/cypherErrorDriftCases.ts`, and the
  smoke test asserts the live FalkorDB message still matches — so a server-side rewording is
  caught instead of silently dropping a hint. The smoke tests are gated: they **skip** unless
  `FALKORDB_SMOKE=1`, and **fail** (rather than skipping) if that is set but no server is
  reachable. Run locally with:
  ```bash
  docker run -d --rm --name falkordb-4x -p 6379:6379 falkordb/falkordb:v4.22.5
  FALKORDB_SMOKE=1 FALKORDB_LINE=4 npm run test:smoke
  docker rm -f falkordb-4x

  docker run -d --rm --name falkordb-6x -p 6379:6379 falkordb/falkordb:6.4.0
  FALKORDB_SMOKE=1 FALKORDB_LINE=6 npm run test:smoke
  docker rm -f falkordb-6x
  ```
  The 6.x image is the Valkey build. Use `6.4.0-redis` instead for Redis compatibility
  testing. A 6.x tag has no `v` prefix; a 4.x tag does.
  In CI the **Playwright Tests** workflow runs these against pinned 4.x and 6.x releases:
  pushes to `main` and `staging` test both, and a pull request tests 6.x only unless it
  changes server-sensitive code (Cypher handling, the query routes, e2e or smoke tests,
  the driver, Docker files; the list is in `.github/scripts/falkordb-lines.mjs`).
  After the parallel smoke suite succeeds, a separate CI-only expansion check changes the
  disposable service's `RESULTSET_SIZE` and restores and verifies it during cleanup; it is
  not part of local smoke-test discovery.
  Its `server-matrix result` combines smoke, browser shards, stateless, TLS, cluster and
  Docker smoke results; skipped or cancelled jobs fail it. The scheduled **Cypher error
  drift canary** tests floating releases and a pinned 4.x image.
* **Lint**: `npm run lint`
* **Nix** (`.github/workflows/nix.yml`): builds the flake's package and smoke-tests the
  built server against FalkorDB 6.x with `nix/smoke.sh`; `nix flake check` also runs the
  start-wrapper tests (`nix/wrapper-test.sh`). On NixOS, run Playwright inside
  `nix run .#e2e -- npx playwright install chromium firefox` and
  `nix run .#e2e -- npm run test:e2e`: Playwright's downloaded browsers need the FHS
  environment that provides. It also includes OpenSSL for upload tests.
* **End-to-end tests** (Playwright): `npm run test:e2e`
  In CI, a test that passes only on retry is flaky and fails the run (`failOnFlakyTests` in
  `playwright.config.ts`). Repeat a test with `npx playwright test <file> --repeat-each=10`.

  The TLS reauthentication test requires a dedicated application server whose output is
  captured in a file, with `E2E_AUTH_SERVER_LOG` pointing to that file and Playwright run
  with `--workers=1`; it checks the server-side cause of rejected TLS credentials.
  It also requires a disposable strict-mTLS FalkorDB on port 6381 using the CA and client
  certificates in `tls/`. This port is also used by the ACL-persistence fixture below, so
  run the fixtures separately. Use a disposable checkout without an existing `tls/`
  directory or `redis-mtls.conf`, and check ports 6381 and 3000 are free before starting.
  To create the certificates and server as CI does:
  ```bash
  mkdir -p tls
  docker run --rm -d --name falkordb-tls-certs -e TLS=1 \
    -v "$PWD/tls:/var/lib/falkordb/tls" falkordb/falkordb:v4.18.10
  # Wait for "Ready to accept connections tls" in `docker logs falkordb-tls-certs`.
  docker stop falkordb-tls-certs
  sudo chown -R "$(id -u):$(id -g)" tls
  cat > redis-mtls.conf <<'EOF'
  protected-mode no
  tls-port 6379
  port 0
  tls-cert-file /var/lib/falkordb/tls/redis.crt
  tls-key-file /var/lib/falkordb/tls/redis.key
  tls-ca-cert-file /var/lib/falkordb/tls/ca.crt
  tls-auth-clients yes
  EOF
  docker run -d --rm --name falkordb-mtls -p 127.0.0.1:6381:6379 \
    -v "$PWD/redis-mtls.conf:/var/lib/falkordb/data/redis.conf" \
    -v "$PWD/tls:/var/lib/falkordb/tls" \
    -e REDIS_ARGS=/var/lib/falkordb/data/redis.conf falkordb/falkordb:v4.18.10
  ```
  Wait for the server to accept TLS connections, build the app with `npm run build`, then
  start a dedicated app with its own throwaway authentication and encryption secrets (the app
  requires `NEXTAUTH_SECRET` and a 64-hex-character `ENCRYPTION_KEY`, and a disposable
  checkout has no `.env.local`) and run the reauthentication test:
  ```bash
  NEXTAUTH_SECRET="$(openssl rand -hex 32)" ENCRYPTION_KEY="$(openssl rand -hex 32)" \
    SKIP_SERVER_IDENTITY_CHECK=true ./node_modules/.bin/next start > nextjs.log 2>&1 &
  app_pid=$!
  # Wait for the app on localhost:3000 before running Playwright.
  E2E_AUTH_SERVER_LOG="$PWD/nextjs.log" SKIP_SERVER_IDENTITY_CHECK=true \
    npx playwright test --workers=1 --project="[TLS - Chromium]" --project="[TLS - Firefox]" \
    -g "reuses saved client TLS material after a password change"
  kill "$app_pid"
  docker stop falkordb-mtls
  ```
  Disable the server identity check only for this disposable test fixture. The TLS keys
  are private; do not commit them.
  The Firefox settings project depends on the Chromium settings project because both
  mutate server-wide configuration. Selecting Firefox also runs Chromium first; do not
  bypass this dependency when both projects share a server.
  The connection manager's server-switching test also needs a second FalkorDB on port 6380
  (CI runs one as the `falkordb-pat` service): `docker run -d -p 6380:6379 falkordb/falkordb`.
  The self-password ACL-persistence test also needs a disposable ACL-file FalkorDB on port 6381.
  Copy the seed ACL file to a writable location (the test changes the default user's password;
  never point this fixture at the main test database):
  ```bash
  mkdir -p /tmp/falkordb-reauth-acl
  cp e2e/fixtures/acl-users.acl /tmp/falkordb-reauth-acl/users.acl
  chmod 777 /tmp/falkordb-reauth-acl
  cat > /tmp/falkordb-reauth-acl/redis.conf <<'EOF'
  protected-mode no
  aclfile /var/lib/falkordb/data/users.acl
  EOF
  docker run -d --rm --name falkordb-reauth-acl -p 127.0.0.1:6381:6379 \
    -v /tmp/falkordb-reauth-acl:/var/lib/falkordb/data \
    -e "REDIS_ARGS=/var/lib/falkordb/data/redis.conf" \
    falkordb/falkordb:v4.18.10
  ```
  Remove the disposable container after the test with `docker rm -f falkordb-reauth-acl`.

## Community and support

- [Discord](https://discord.gg/6M4QwDXn2w) for questions and discussion
- [GitHub issues](https://github.com/FalkorDB/falkordb-browser/issues) for bugs and feature requests
- [FalkorDB documentation](https://docs.falkordb.com)

## License

FalkorDB Browser is licensed under the [Server Side Public License v1](LICENSE.txt).
