#!/usr/bin/env bash
# Runs a command with this project's Node toolchain, from the repo root: directly when node
# is on PATH, otherwise inside the flake's dev shell (`nix develop`).
#   .claude/skills/nix-dev/scripts/in-shell.sh npm test
# FORCE_NIX=1 uses the dev shell even when node is on PATH.
set -euo pipefail

if [ $# -eq 0 ]; then
  echo "usage: $0 <command> [args…]" >&2
  exit 2
fi

cd "$(git -C "$(dirname "$0")" rev-parse --show-toplevel)"

if command -v node >/dev/null 2>&1 && [ -z "${FORCE_NIX:-}" ]; then
  exec "$@"
fi
if ! command -v nix >/dev/null 2>&1; then
  echo "error: neither node nor nix is on PATH; install Node.js 24 or Nix." >&2
  exit 127
fi
exec nix develop --quiet -c "$@"
