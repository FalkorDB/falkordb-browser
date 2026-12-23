#!/usr/bin/env bash
# Reproduces .github/workflows/nix.yml locally: evaluate the flake for every system, build the
# package and the checks, then start the built server against a throwaway FalkorDB container
# and run nix/smoke.sh. Cleans up after itself. Needs nix, docker (or podman via
# DOCKER=podman), curl and jq.
#   .claude/skills/nix-maintain/scripts/local-ci.sh
# Ports: FALKORDB_PORT (default 6390) and PORT (default 3990), so a running dev setup on
# 6379/3000 is left alone.
set -euo pipefail

cd "$(git -C "$(dirname "$0")" rev-parse --show-toplevel)"
docker=${DOCKER:-docker}
falkordb_image=${FALKORDB_IMAGE:-falkordb/falkordb:6.2.1}
falkordb_port=${FALKORDB_PORT:-6390}
port=${PORT:-3990}
system=$(nix eval --raw --impure --expr builtins.currentSystem)
container=nix-local-ci-$$
work=$(mktemp -d)
server_pid=

cleanup() {
  if [ -n "$server_pid" ]; then kill "$server_pid" 2>/dev/null || true; fi
  "$docker" rm -f "$container" >/dev/null 2>&1 || true
  rm -rf "$work"
}
trap cleanup EXIT

for p in "$falkordb_port" "$port"; do
  if ss -ltn | grep -q ":$p "; then
    echo "error: port $p is in use; set FALKORDB_PORT / PORT." >&2
    exit 1
  fi
done

untracked=$(git ls-files --others --exclude-standard -- flake.nix flake.lock nix .envrc)
if [ -n "$untracked" ]; then
  echo "warning: untracked, so invisible to the flake (git add them):" >&2
  echo "$untracked" >&2
fi

echo "== evaluate the flake (all systems)"
nix flake check --no-build --all-systems

echo "== build the package"
nix build -L .#falkordb-browser --out-link "$work/result"

echo "== build the checks"
nix build -L ".#checks.$system.wrapper" ".#checks.$system.devShell" --no-link

echo "== start $falkordb_image on 127.0.0.1:$falkordb_port"
"$docker" run -d --rm --name "$container" -p "127.0.0.1:$falkordb_port:6379" "$falkordb_image" >/dev/null
for _ in $(seq 60); do
  if "$docker" exec "$container" redis-cli ping 2>/dev/null | grep -q PONG; then break; fi
  sleep 1
done

echo "== start the built server on 127.0.0.1:$port and smoke-test it"
# Unset the token-storage overrides so the smoke token lands in the throwaway state dir, not
# in the caller's token file or token database.
env -u API_TOKEN_STORAGE_PATH -u API_TOKEN_FALKORDB_URL -u PAT_FALKORDB_HOST \
  FALKORDB_BROWSER_STATE_DIR="$work/state" PORT="$port" \
  "$work/result/bin/falkordb-browser" >"$work/server.log" 2>&1 &
server_pid=$!
if ! FALKORDB_HOST=127.0.0.1 FALKORDB_PORT="$falkordb_port" bash nix/smoke.sh "http://127.0.0.1:$port"; then
  echo "== server log" >&2
  cat "$work/server.log" >&2
  exit 1
fi
echo "== local Nix CI passed"
