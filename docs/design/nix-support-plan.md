# Nix / NixOS support

Status: **implemented** (branch `feat/nix-support`). This page describes the shipped design;
"Decisions and findings" records what the prototype changed from the first plan.

## Goal

A developer on NixOS (or any machine with Nix) can build, test and run the browser with
nothing installed but Nix:

| Task | Command |
| --- | --- |
| Dev environment (Node 24, npm, git, jq, gh, curl, openssl) | `nix develop`, or `direnv allow` once (`.envrc`) |
| Dev mode, unit / lint / type-check / smoke | inside it: `npm ci`, `npm run dev`, `npm run test:coverage`, `npm run lint`, `npx tsc --noEmit`, `FALKORDB_SMOKE=1 FALKORDB_LINE=6 npm run test:smoke` |
| Playwright e2e | `nix run .#e2e -- npx playwright install chromium firefox`, then `nix run .#e2e -- npm run test:e2e` (`nix run .#e2e` alone opens a shell) |
| Build the production server | `nix build` → `./result/bin/falkordb-browser` |
| Run in prod mode | `nix run` (or `nix run github:FalkorDB/falkordb-browser/staging`) |
| All Nix checks | `nix flake check` |

CI builds the package on every PR and smoke-tests the built server against a real FalkorDB.
Two hard constraints:

1. **Dependency updates add no work.** A Dependabot `package-lock.json` bump needs no
   hand-edited hash, and the Nix inputs update themselves.
2. **Little added CI time.** One job alongside the existing (longer) ones.

## Problem today

NixOS has no `node` on `PATH`. Playwright's downloaded browsers expect an FHS system and
do not start on NixOS. Nothing checked that a Nix setup keeps working.

## Mechanism

### Files

| File | Role |
| --- | --- |
| `flake.nix`, `flake.lock` | Outputs: `packages`, `apps` (`default`, `e2e`), `devShells.default`, `checks`, `overlays.default`, `formatter` (nixfmt). Input: `nixpkgs` (`nixos-unstable`) only |
| `nix/package.nix` | The production derivation |
| `nix/wrapper.sh` | `bin/falkordb-browser`: environment, state directory and secrets, then `node server.js` |
| `nix/wrapper-test.sh` | Tests the wrapper with a stub `node`; `checks.wrapper` runs it in the sandbox |
| `nix/smoke.sh` | HTTP smoke test of a running server (CI and local) |
| `nix/e2e-shell.nix` | `buildFHSEnv` for Playwright (`apps.e2e`) |
| `.envrc` | `use flake` for direnv users |
| `.claude/skills/nix-dev`, `nix-maintain` | Claude Code skills: running the project on NixOS (`scripts/in-shell.sh`), and changing or debugging the packaging (`scripts/local-ci.sh` reproduces `nix.yml`) |
| `.github/workflows/nix.yml`, `nix-flake-update.yml` | CI check; weekly `flake.lock` update PR |

Systems: the package, apps and checks are `x86_64-linux` and `aarch64-linux`; the dev shell
also `aarch64-darwin` (nixpkgs 26.11 dropped `x86_64-darwin`). The license (SSPL) is unfree
in nixpkgs terms, so the flake instantiates nixpkgs with an `allowUnfreePredicate` for this
one package. Overlay users must allow it themselves.

### npm dependencies without a hash

`importNpmLock` (nixpkgs) reads `package-lock.json` at evaluation time and fetches each
tarball as its own fixed-output derivation keyed by the lockfile's own `integrity`. The
lockfile *is* the pin, so there is no `npmDepsHash` to update. Its output includes a copy of
the lockfile whose `resolved` fields point at those store paths.

`nix/package.nix` is a plain `stdenv.mkDerivation`, not `buildNpmPackage` with
`importNpmLock.npmConfigHook`. That hook runs `npm install`, which re-resolves the
`package.json` overrides against the store-path tarballs and then asks the registry. The
configure phase instead keeps the original `package.json`, swaps in the store-path lockfile
and runs `npm ci --offline --ignore-scripts`, which installs exactly what the lockfile says.
Then `npm run build` (`next build --webpack`, as Docker), and the install phase copies
`.next/standalone`, `.next/static` and `public` to `$out/share/falkordb-browser` and drops
the musl builds of native addons (dead weight on glibc).

The source is a `lib.fileset` of only what `next build` reads, minus `*.test.ts` and
`*.smoke.ts`, so changes to docs, e2e, deployment files or tests do not rebuild the package.
A new top-level file the build reads must be added to that list.

Native addons (`lightningcss`, `@tailwindcss/oxide`, `@next/swc`, `@falkordb/text-to-cypher`)
are prebuilt glibc libraries loaded into `node`, which already links `libstdc++`/`libgcc_s`,
so they need no patching. `next build` exercises the build-time ones; `installCheckPhase`
`require`s `text-to-cypher` with the runtime node. Install scripts stay off: npm 11 (Node 24)
already skips unapproved ones, so Docker and CI never ran them either. The runtime uses
`nodejs-slim_24` (no npm/corepack); the closure is bash, coreutils, `util-linuxMinimal`
(for `flock`), node and the app (~345 MiB).

### Production runtime (`nix/wrapper.sh`)

The standalone `server.js` chdirs into its read-only store directory, so the wrapper sets
writable defaults, following `docker-entrypoint.sh`:

- State directory `FALKORDB_BROWSER_STATE_DIR`, else `$XDG_STATE_HOME/falkordb-browser`, else
  `~/.local/state/falkordb-browser`, created `0700` and made absolute (node runs from the
  store, so a relative path would break). `API_TOKEN_STORAGE_PATH` defaults to
  `$STATE/api_tokens.json`, `CSV_LOCAL_TEMP_DIR` to `$STATE/import`. The wrapper uses
  umask `077` only for its own setup; node gets the caller's umask back, so CSVs in a shared
  `IMPORT_FOLDER` stay readable by FalkorDB (the token store sets `0700`/`0600` itself).
- `NODE_ENV=production`, `NEXT_TELEMETRY_DISABLED=1`, `AUTH_TRUST_HOST=true`, `PORT=3000`.
  The bind address is `FALKORDB_BROWSER_HOST`, default `127.0.0.1`, and is written to
  `HOSTNAME` unconditionally: shells often export `HOSTNAME` as the machine name.
- Secrets: an empty `AUTH_SECRET`/`NEXTAUTH_SECRET`/`ENCRYPTION_KEY` counts as unset;
  explicit values win; otherwise values saved by an earlier run in `$STATE/secrets.env`
  (`0600`) are used, and missing ones are generated and saved, all under `flock` on
  `$STATE/secrets.lock` (released before node starts) so concurrent first starts cannot save
  two different sets. Only complete 64-hex values are read back, and a save rewrites the
  file through a synced temporary file and `mv`, so a write cut short (e.g. a full disk)
  leaves no partial record for a later key to be appended onto. A well-known placeholder
  stops the start. The wrapper keeps **its
  own copy** of the placeholder list (decision: keep the Docker path untouched), so there
  are three hand-synced copies: the wrapper,
  `docker-entrypoint.sh` and Helm's `falkordb-browser.wellKnownSecrets`. Each names the
  others, and `nix/wrapper-test.sh` fails when they differ.

Verified: the server writes nothing under its store directory at runtime.

### Dev shell and Playwright

`devShells.default` provides `nodejs_24` and tools and does not install dependencies:
`npm ci` stays the one workflow shared with non-Nix developers. Prebuilt addons from `npm ci`
load under Nix's node without `LD_LIBRARY_PATH`.

`apps.e2e` is a `buildFHSEnv` with the libraries Chromium and Firefox need and OpenSSL for
the upload tests' temporary certificates; its run script opens `bash` or runs the given
command. `npx playwright install` inside it downloads exactly
the browser revisions `@playwright/test` expects. It is an app, not a dev shell, because
`buildFHSEnv`'s `.env` always starts an interactive shell and ignores `nix develop -c`.
nixpkgs' `playwright-driver.browsers` is not used: it must match `@playwright/test` exactly
(1.65.2 vs the lockfile's 1.65.1 when this was written), which would make every Playwright
bump a two-place change.

FalkorDB is not in nixpkgs; run it with Docker or Podman.

### Keeping inputs current

- `package-lock.json`: Dependabot, as before; the build follows it.
- `flake.lock`: `.github/workflows/nix-flake-update.yml` runs weekly. It runs
  `nix flake update`, builds the package and the wrapper check with the new pin (a broken
  pin fails the run instead of opening a PR), then opens or updates a PR against `staging`
  with `peter-evans/create-pull-request`, like the daily security scan. It uses the same
  `SECURITY_FIX_TOKEN || github.token`: with only `github.token`, GitHub does not run the
  PR's checks, so set that secret (a PAT or GitHub App token) for the PR to get CI.
- Node major: `nodejs_24` in `flake.nix` and `nix/package.nix`, changed together with
  `engines.node` and `actions/setup-node`.

### CI (`.github/workflows/nix.yml`)

One job, on every PR and on pushes to `staging`/`main`, with no path filters (a lockfile-only
Dependabot PR is exactly what can break it), and a FalkorDB `6.4.0` service:

1. `nix flake check --no-build --all-systems`: every output evaluates on every system.
2. `nix build .#falkordb-browser`.
3. `nix build` of `checks.wrapper` and `checks.devShell`.
4. Start `./result/bin/falkordb-browser` and run `nix/smoke.sh`: `GET /` and a
   `/_next/static` asset, `GET /docs`, a token from `POST /api/auth/tokens/credentials`,
   `GET /api/status` → `online`, and `RETURN 1` through `POST /api/graph/{graph}`. The
   server log is printed on failure.

Unit tests, lint, coverage, the 4.x line and Playwright are not repeated; the job uploads no
coverage and is not part of the Codecov gate. It has no Nix store cache: locally, fetching
the ~880 npm tarballs and the Node closure took under a minute, the package derivation
rebuilds on every source change anyway, and a store cache would cost about as much to
restore and save while competing with the Docker build cache for the 10 GB Actions cache.
Add one if CI timings show otherwise. Make the check required once it has been green for a
while.

## Tests

- `nix/wrapper-test.sh` (`checks.wrapper`): empty-as-unset, generation, `0700`/`0600`
  modes, reuse across starts, explicit values winning, `NEXTAUTH_SECRET` precedence, every
  placeholder rejected for both names before the server starts, default and overridden
  state directory, a relative or symlinked state directory giving the right absolute
  paths, eight concurrent first starts agreeing on one set of secrets, a partial saved
  record being replaced rather than extended, a `secrets.env` directory stopping the start,
  node not inheriting the lock and getting the
  caller's umask, bind address and port, an exported `HOSTNAME` being ignored, a read-only
  state directory, and the three placeholder lists matching. Checked to fail when the
  wrapper is broken.
- `nix/smoke.sh` in `nix.yml`; checked to fail clearly with no server and with no database.
- `installCheckPhase`: the native `text-to-cypher` addon loads.
- Verified locally on NixOS: `nix flake check`; `nix run` + `nix/smoke.sh` against FalkorDB
  6.2.1; in `nix develop`, `npm ci`, `npm run lint`, `npx tsc --noEmit`,
  `npm run test:coverage` and `FALKORDB_SMOKE=1 FALKORDB_LINE=6 npm run test:smoke`, and
  `npm run dev` serving `/` and `/docs`; in `nix run .#e2e`, Playwright installing and launching Chromium
  and Firefox and `loginForm.spec.ts` passing against the Nix-built server.

## Decisions and findings

- **`package.json` override fix.** `npm ci --offline` failed even with the original lockfile:
  the `swagger-ui-react` override of `react-syntax-highlighter` was a plain string, which in
  npm's override rules shadows the top-level `react-syntax-highlighter → refractor` rule, so
  npm treated the locked `refractor` 4.9.0 as invalid. Online, `npm ci` silently fetched
  registry metadata to work around it, though it installed the locked tree. The override is
  now nested (`".": "^15.6.6"`, `"refractor": "^4.9.0"`); the lockfile is byte-for-byte
  unchanged.
- **`/result` in `.gitignore`.** A `nix build` link in the repo root made Tailwind's
  automatic source detection follow it into the store and Turbopack panic in `npm run dev`
  ("outside configured roots"). Tailwind honors `.gitignore`.
- **No `autoPatchelfHook`**: unneeded (see native addons), and it linked the glibc `sharp`
  against the musl `libvips`.
- **`.github/scripts/docker-image-cache.test.mjs`** hard-coded `/bin/grep`, which NixOS does
  not have; it now resolves `grep` from `PATH`.

## Risks and deferred

- **Placeholder list in three places**; the wrapper test catches drift. The real fix is a
  production-only check in the app (`auth.ts`), which would also cover plain `npm start`,
  where nothing rejects `AUTH_SECRET=SECRET` today. That is a separate PR with release
  notes, because it can stop a misconfigured deployment from starting.
- **npm behavior**: the build depends on `npm ci --offline` accepting the lockfile. An
  override shape npm cannot satisfy offline, or a git/`file:` dependency (needs a
  `packageSourceOverrides` entry), fails `nix.yml` on that PR, with a clear error.
- **Deferred**: a NixOS module (`services.falkordb-browser`, systemd with `DynamicUser`,
  `StateDirectory` and an `environmentFile`); Electron (`desktop/`, would need nixpkgs
  `electron` matching `^44`) and Capacitor (`mobile/`), whose unit tests already run in
  `nix develop`; packaging FalkorDB (would allow a hermetic `nixosTest`, at the cost of a
  hash per FalkorDB release); a binary cache for users; an OCI image via `dockerTools`. The
  Dockerfile stays the release path.
