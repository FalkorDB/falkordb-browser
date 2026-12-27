#!/usr/bin/env bash
# HTTP smoke test of a running production server, e.g. the Nix build:
#   FALKORDB_BROWSER_STATE_DIR=$(mktemp -d) ./result/bin/falkordb-browser &
#   bash nix/smoke.sh http://127.0.0.1:3000
# Needs curl and jq, and a FalkorDB the server can reach whose `default` user has no
# password (FALKORDB_HOST / FALKORDB_PORT, default localhost:6379). Used by .github/workflows/nix.yml.
set -euo pipefail

base=${1:-http://127.0.0.1:3000}
falkordb_host=${FALKORDB_HOST:-localhost}
falkordb_port=${FALKORDB_PORT:-6379}
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

# A server that accepts a connection and never answers must not hang the test.
curl() { command curl --connect-timeout 5 --max-time 30 "$@"; }
step() { echo "smoke: $*"; }
fail() {
  echo "smoke: FAIL: $*" >&2
  exit 1
}

step "waiting for $base"
ready=false
deadline=$((SECONDS + 60))
while [ "$SECONDS" -lt "$deadline" ]; do
  if curl -sf --max-time 5 -o /dev/null "$base/"; then
    ready=true
    break
  fi
  sleep 1
done
$ready || fail "the server did not answer at $base within 60 s"

step "GET / serves the app and its static assets"
status=$(curl -s -o "$tmp/index.html" -w '%{http_code}' "$base/")
[ "$status" = 200 ] || fail "GET / returned $status"
asset=$(grep -o '/_next/static/[^"]*\.js' "$tmp/index.html" | head -n 1)
[ -n "$asset" ] || fail "the page references no /_next/static script"
status=$(curl -s -o /dev/null -w '%{http_code}' "$base$asset")
[ "$status" = 200 ] || fail "GET $asset returned $status"

step "GET /docs renders the API docs"
status=$(curl -s -o /dev/null -w '%{http_code}' "$base/docs")
[ "$status" = 200 ] || fail "GET /docs returned $status"

step "POST /api/auth/tokens/credentials issues a token"
curl -s -o "$tmp/token.json" -X POST "$base/api/auth/tokens/credentials" \
  -H 'Content-Type: application/json' \
  -d "$(jq -n --arg host "$falkordb_host" --arg port "$falkordb_port" \
    '{username: "default", host: $host, port: $port, name: "nix-smoke", ttlSeconds: 600}')"
token=$(jq -r '.token // empty' "$tmp/token.json")
[ -n "$token" ] || fail "no token: $(cat "$tmp/token.json")"

step "GET /api/status reports the database online"
curl -s -o "$tmp/status.json" -H "Authorization: Bearer $token" "$base/api/status"
[ "$(jq -r .status "$tmp/status.json")" = online ] || fail "status: $(cat "$tmp/status.json")"

step "POST /api/graph/{graph} runs a query"
curl -s -o "$tmp/query.txt" -X POST "$base/api/graph/nix_smoke" \
  -H "Authorization: Bearer $token" -H 'Content-Type: application/json' \
  -d '{"query":"RETURN 1 AS one"}'
grep -q '"data":\[{"one":1}\]' "$tmp/query.txt" || fail "query result: $(cat "$tmp/query.txt")"

step "all checks passed"
