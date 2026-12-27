---
name: nix-dev
description: Run this repo's commands (npm ci, dev server, unit/smoke/e2e tests, lint, tsc, build, production server) on NixOS or any machine where `node` is not on PATH but `nix` is. Use whenever a command fails with "node: command not found", when /etc/NIXOS exists, or when the user asks to work "with nix" or "on NixOS".
---

# Working on FalkorDB Browser with Nix

The repo is a Nix flake (`flake.nix`, `nix/`; design in `docs/design/nix-support-plan.md`).
On NixOS there is no global `node`, no `/bin/grep`, and downloaded binaries (Playwright
browsers) cannot run outside an FHS environment. Everything below works with only Nix.

## Detect

```bash
command -v node || echo "no node"; test -e /etc/NIXOS && echo NixOS; command -v nix
```

If `node` is on PATH, run the usual Node commands directly; otherwise use the wrapper below.
Either way, on NixOS run Playwright through `nix run .#e2e` (see "Playwright e2e"): a `node`
on PATH (e.g. from `nix develop`) does not give the browsers their FHS environment.

## Run any Node command

`scripts/in-shell.sh` runs a command with the project's toolchain: directly when `node` is on
PATH, otherwise inside `nix develop` (Node 24, npm, git, jq, gh, curl, openssl). It runs from
the repo root, so pass root-relative paths. Shell state does not persist between Bash calls,
so wrap **every** command:

```bash
S=.claude/skills/nix-dev/scripts/in-shell.sh
$S npm ci
$S npm run lint
$S npx tsc --noEmit
$S npm run test:coverage
$S node --test lib/graphTabs.test.ts          # single file, fastest loop
```

Run `npm ci` once after checkout or a lockfile change; it is still the way dependencies get
installed (the dev shell deliberately does not install them).

## FalkorDB (smoke and e2e need one)

FalkorDB is not in nixpkgs. Use Docker or Podman, with the tags CI pins:

```bash
docker run -d --rm --name falkordb-dev -p 127.0.0.1:6379:6379 falkordb/falkordb:6.4.0   # 6.x
# 4.x: falkordb/falkordb:v4.22.5
until docker exec falkordb-dev redis-cli ping 2>/dev/null | grep -q PONG; do sleep 1; done
$S env FALKORDB_SMOKE=1 FALKORDB_LINE=6 npm run test:smoke
docker stop falkordb-dev
```

Check the port is free first (`ss -ltn | grep :6379`).

## Dev server

```bash
$S npm run dev          # run in the background; http://localhost:3000
```

If it answers 500 with a Turbopack panic "… is outside configured roots" naming a
`/nix/store/…` path, a `result` link from `nix build` is being scanned: make sure `/result`
is still in `.gitignore`, then `rm -rf .next/dev` and restart.

`next dev` rewrites `AGENTS.md` in the repo root on every start. Do not commit it as part of
unrelated work.

## Production server

```bash
nix build                         # ./result/bin/falkordb-browser
FALKORDB_BROWSER_STATE_DIR="$(mktemp -d)" PORT=3000 nix run .   # background it
bash nix/smoke.sh http://127.0.0.1:3000                         # needs curl + jq, and FalkorDB on 6379
```

Use a temporary `FALKORDB_BROWSER_STATE_DIR` for tests. The default is
`~/.local/state/falkordb-browser`, which holds the user's real tokens and generated secrets.
It listens on `127.0.0.1` by default; `FALKORDB_BROWSER_HOST=0.0.0.0` exposes it. Other
settings are the usual env vars (`.env.local.template`, `docs/configuration.md` "Nix package").

## Playwright e2e

Browsers run only inside the FHS app; `nix develop -c` is not enough:

```bash
nix run .#e2e -- npx playwright install chromium firefox      # once per Playwright version
nix run .#e2e -- npx playwright test e2e/tests/loginForm.spec.ts --project="[Admin] Chromium"
nix run .#e2e -- npm run test:e2e                             # full suite; see README "Testing"
```

E2E needs a server on `http://127.0.0.1:3000` and FalkorDB, as in README "Testing". The
Nix-built production server works. Pass `< /dev/null` when running from a non-interactive
tool so a stray shell never waits for input.

## Pitfalls

- **Flakes see only files git tracks.** A new file under `nix/` or one the build reads is
  invisible to `nix build` / `nix flake check` until `git add` (or `git add -N`).
  "path … does not exist" usually means this.
- **Hard-coded tool paths** (`/bin/grep`, `/usr/bin/env` inside the Nix sandbox) do not
  exist. In code and tests, resolve tools from PATH (`command -v grep`); `/bin/sh` is fine.
- **Stopping background servers:** find the PID by port (`ss -ltnp | grep :3000`) and
  `kill <pid>`. `pkill -f <pattern>` can match and kill the calling shell itself.
- `warning: Git tree … is dirty` is harmless.
- Changing `flake.nix`, `nix/`, or CI for Nix: use the `nix-maintain` skill.
