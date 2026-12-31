---
name: nix-maintain
description: Change, debug or verify this repo's Nix packaging - flake.nix, flake.lock, nix/package.nix, nix/wrapper.sh, nix/e2e-shell.nix, nix/smoke.sh, .github/workflows/nix.yml and nix-flake-update.yml. Use when the Nix CI check fails, `nix build` breaks after a dependency bump, a file the build reads is added, the start wrapper or placeholder secrets change, or the Nix setup itself is being edited.
---

# Maintaining the Nix packaging

Read `docs/design/nix-support-plan.md` first. It is the source of truth for why things are
the way they are; update it in the same change when the design moves. To just *run* the
project on NixOS, use the `nix-dev` skill instead.

## Map

| Concern | Where |
| --- | --- |
| Package: source fileset, `npm ci --offline`, `next build`, install, addon load check | `nix/package.nix` |
| Outputs, systems, unfree (SSPL) allowance, `checks` | `flake.nix` |
| Start wrapper: env defaults, state dir, secrets, placeholder list | `nix/wrapper.sh` + `nix/wrapper-test.sh` |
| Playwright FHS app (`nix run .#e2e`) | `nix/e2e-shell.nix` |
| HTTP smoke test | `nix/smoke.sh` |
| CI / weekly nixpkgs bump | `.github/workflows/nix.yml` / `nix-flake-update.yml` |
| User docs | README "Nix and NixOS", `docs/configuration.md` "Nix package" |

The Playwright FHS environment includes OpenSSL for the upload tests' temporary
certificates; keep it available independently of the host's PATH.

## Verify a change

Stage new files first: flakes ignore untracked files.

```bash
bash nix/wrapper-test.sh                                  # seconds; wrapper only
nix flake check                                           # package + all checks, ~1-2 min
.claude/skills/nix-maintain/scripts/local-ci.sh           # what nix.yml runs, incl. the smoke test
nix shell nixpkgs#shellcheck nixpkgs#actionlint -c sh -c \
  'shellcheck nix/*.sh .claude/skills/*/scripts/*.sh && actionlint .github/workflows/nix*.yml'
nix fmt flake.nix nix/*.nix                               # nixfmt
```

`local-ci.sh` uses ports 6390/3990 and a throwaway container and state dir, so it does not
touch a running dev setup or the user's `~/.local/state/falkordb-browser`.

## Common changes

- **A new top-level file `next build` reads** (config, a new source dir): add it to the
  `fileset` union in `nix/package.nix`, or the build fails with a missing module or config.
  Test-only files (`*.test.ts`, `*.smoke.ts`) are excluded on purpose.
- **A new placeholder secret:** add it to all three lists: `nix/wrapper.sh`
  (`well_known_secrets`), `docker-entrypoint.sh` and Helm's `falkordb-browser.wellKnownSecrets`.
  `nix/wrapper-test.sh` fails while they differ.
- **A new wrapper env var or default:** add a case to `nix/wrapper-test.sh`, a row to
  `docs/configuration.md` "Nix package", and update the plan.
- **FalkorDB image tag bump:** `nix.yml` repeats the 6.x tag, as the comment in
  `playwright.yml` says. Bump every copy.
- **Node major bump:** `nodejs_24` / `nodejs-slim_24` in `flake.nix` and `nix/package.nix`,
  together with `engines.node` and `actions/setup-node`.
- **Action bumps:** keep the SHA pins with a version comment, like every workflow here.

## Debugging a broken `nix build`

Get the full log: `nix log .#falkordb-browser` or `nix build -L .#falkordb-browser`.

- **`ENOTCACHED` / "request to https://registry.npmjs.org/<pkg> failed" in `npm ci`:** npm
  wants registry metadata, which the sandbox cannot reach. That means npm considers the
  lockfile invalid for `<pkg>`, almost always an `overrides` entry npm cannot apply offline
  (a string override shadowing a nested rule, as happened with `refractor`). Reproduce
  outside the sandbox with the original lockfile, which is faster to iterate on:
  ```bash
  d=$(mktemp -d); cp package.json package-lock.json .npmrc "$d"; cd "$d"
  nix shell nixpkgs#nodejs_24 -c sh -c \
    'HOME=$PWD/h npm ci --offline --ignore-scripts --dry-run --loglevel=silly >log 2>&1;
     echo "npm exit $?"; grep -E "placeDep|ENOTCACHED" log | head'
  ```
  `npm exit 0` means the lockfile installs offline; on any other status read `log` (the
  filter can miss the cause). Usually the `placeDep … want: <range>`
  line names the edge. Fix `overrides` in `package.json` until
  that passes. Then check, online, that `npm install --package-lock-only` leaves
  `package-lock.json` unchanged, so the installed tree is the same.
- **`EOVERRIDE`:** do not switch to importNpmLock's `npm install` hook. The configure phase
  uses `npm ci` with the original `package.json` on purpose (see the plan).
- **A git or `file:` npm dependency:** `importNpmLock` needs a `packageSourceOverrides`
  entry for it in `nix/package.nix`.
- **The `installCheckPhase` `require` of `@falkordb/text-to-cypher` fails:** the prebuilt
  addon now needs a library Node does not already load. Inspect it with
  `nix shell nixpkgs#binutils -c readelf -d <file>.node | grep NEEDED`. Add the library to
  the runtime closure (wrapper `LD_LIBRARY_PATH`, or `autoPatchelfHook` with the library in
  `buildInputs`), and keep musl builds out of patching.
- **The dependency tarballs:** `nix build .#falkordb-browser.npmDeps` (`passthru`) shows the
  store-path lockfile and package.json the build uses.

## Debugging a red Nix CI run

1. Read the failing step's log (`gh run view <id> --log-failed`). On a smoke failure, the
   "Show the server log" step has the server output.
2. Reproduce with `local-ci.sh`. If it passes locally, compare the nixpkgs pin
   (`flake.lock`), architecture and FalkorDB image.
3. A weekly `nix-flake-update` run that fails at "Build and test with the new pin" opened no
   PR. Run `nix flake update` locally, fix, and commit `flake.lock` with the fix.
4. Never "fix" it by skipping steps, loosening `nix/smoke.sh` checks or adding retries: the
   repo's zero-dangling-tests rule applies (`.github/copilot-instructions.md` rule 8).
