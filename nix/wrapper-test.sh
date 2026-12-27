#!/usr/bin/env bash
# Tests nix/wrapper.sh with a stub in place of node, and checks that its placeholder-secret
# list matches docker-entrypoint.sh and the Helm chart. Run from the repo root:
#   bash nix/wrapper-test.sh
# Also runs as `nix build .#checks.<system>.wrapper` (part of `nix flake check`).
set -euo pipefail

# Physical path: the wrapper resolves symlinks in the state directory.
tmp=$(realpath "$(mktemp -d)")
trap 'rm -rf "$tmp"' EXIT
failures=0

fail() {
  echo "FAIL: $*" >&2
  failures=$((failures + 1))
}

# --- The placeholder lists must not drift ------------------------------------------------
wrapper_list=$(sed -n 's/^well_known_secrets="\(.*\)"$/\1/p' nix/wrapper.sh | tr ' ' '\n' | sort)
entrypoint_list=$(sed -n 's/^ *for weak in \(.*\); do$/\1/p' docker-entrypoint.sh | tr ' ' '\n' | sort)
helm_list=$(grep -o '{{- list .* | join' helm/falkordb-browser/templates/_helpers.tpl | grep -o '"[^"]*"' | tr -d '"' | sort)
[ -n "$wrapper_list" ] || fail "could not read the placeholder list from nix/wrapper.sh"
[ "$wrapper_list" = "$entrypoint_list" ] || fail "placeholder list differs from docker-entrypoint.sh"
[ "$wrapper_list" = "$helm_list" ] || fail "placeholder list differs from the Helm chart's wellKnownSecrets"

# --- Behavior ------------------------------------------------------------------------------
bash_bin=$(command -v bash)
coreutils_bin=$(dirname "$(command -v od)")
utillinux_bin=$(dirname "$(command -v flock)")
cat >"$tmp/node" <<EOF
#!$bash_bin
printf 'ARGS=%s\n' "\$*"
for v in AUTH_SECRET NEXTAUTH_SECRET ENCRYPTION_KEY HOSTNAME PORT NODE_ENV AUTH_TRUST_HOST API_TOKEN_STORAGE_PATH CSV_LOCAL_TEMP_DIR; do
  printf '%s=%s\n' "\$v" "\${!v-<unset>}"
done
if [ -e /dev/fd/9 ]; then echo LOCK_FD=open; fi
echo "UMASK=\$(umask)"
EOF
chmod +x "$tmp/node"
sed -e "s|@app@|$tmp/app|" -e "s|@node@|$tmp/node|" -e "s|@coreutils@|${coreutils_bin%/bin}|" \
  -e "s|@utillinux@|${utillinux_bin%/bin}|" \
  nix/wrapper.sh >"$tmp/wrapper"

# Runs the wrapper in a clean environment plus the given VAR=value pairs.
run() {
  env -i PATH="$PATH" HOME="$tmp/home" "$@" bash "$tmp/wrapper" --flag 2>"$tmp/stderr"
}
value_of() { sed -n "s/^$1=//p" <<<"$2"; }
hex64() { [[ $1 =~ ^[0-9a-f]{64}$ ]]; }

state=$tmp/state1
out=$(run FALKORDB_BROWSER_STATE_DIR="$state")
auth=$(value_of AUTH_SECRET "$out")
key=$(value_of ENCRYPTION_KEY "$out")
hex64 "$auth" || fail "a missing AUTH_SECRET is not generated: '$auth'"
hex64 "$key" || fail "a missing ENCRYPTION_KEY is not generated: '$key'"
[ "$auth" != "$key" ] || fail "AUTH_SECRET and ENCRYPTION_KEY are the same value"
[ "$(stat -c %a "$state")" = 700 ] || fail "the state directory is not 0700"
[ "$(stat -c %a "$state/secrets.env")" = 600 ] || fail "secrets.env is not 0600"
[ "$(value_of ARGS "$out")" = "$tmp/app/server.js --flag" ] || fail "server.js and arguments are not passed to node"
[ "$(value_of NODE_ENV "$out")" = production ] || fail "NODE_ENV is not production"
[ "$(value_of HOSTNAME "$out")" = 127.0.0.1 ] || fail "the server does not bind to loopback by default"
[ "$(value_of PORT "$out")" = 3000 ] || fail "PORT does not default to 3000"
[ "$(value_of AUTH_TRUST_HOST "$out")" = true ] || fail "AUTH_TRUST_HOST does not default to true"
[ "$(value_of API_TOKEN_STORAGE_PATH "$out")" = "$state/api_tokens.json" ] || fail "token storage is not in the state directory"
[ "$(value_of CSV_LOCAL_TEMP_DIR "$out")" = "$state/import" ] || fail "CSV temp files are not in the state directory"
[ -z "$(value_of LOCK_FD "$out")" ] || fail "node inherits the secrets lock"
out=$(umask 022 && run FALKORDB_BROWSER_STATE_DIR="$state")
[ "$(value_of UMASK "$out")" = 0022 ] || fail "node does not get the caller's umask (shared CSV imports)"

out=$(run FALKORDB_BROWSER_STATE_DIR="$state")
[ "$(value_of AUTH_SECRET "$out")" = "$auth" ] || fail "a generated AUTH_SECRET is not reused on the next start"
[ "$(value_of ENCRYPTION_KEY "$out")" = "$key" ] || fail "a generated ENCRYPTION_KEY is not reused on the next start"
[ "$(wc -l <"$state/secrets.env")" -eq 2 ] || fail "secrets.env grows on every start"

# node runs from its store directory, so every derived path must be absolute.
out=$(cd "$tmp" && run FALKORDB_BROWSER_STATE_DIR=./relative)
[ "$(value_of API_TOKEN_STORAGE_PATH "$out")" = "$(cd "$tmp" && pwd -P)/relative/api_tokens.json" ] \
  || fail "a relative state directory gives relative runtime paths"
# `..` after a symlink is the parent of its target, as for mkdir.
mkdir -p "$tmp/target/child" "$tmp/caller"
ln -s "$tmp/target/child" "$tmp/caller/link"
out=$(run FALKORDB_BROWSER_STATE_DIR="$tmp/caller/link/../state4") || true
[ "$(value_of API_TOKEN_STORAGE_PATH "$out")" = "$tmp/target/state4/api_tokens.json" ] \
  || fail "a state directory path through a symlink and .. resolves to another directory"

# Concurrent first starts sharing a state directory must agree on one set of secrets.
for i in 1 2 3 4 5 6 7 8; do
  run FALKORDB_BROWSER_STATE_DIR="$tmp/state3" >"$tmp/concurrent$i" &
done
wait
for i in 2 3 4 5 6 7 8; do
  [ "$(value_of AUTH_SECRET "$(<"$tmp/concurrent$i")")" = "$(value_of AUTH_SECRET "$(<"$tmp/concurrent1")")" ] \
    && [ "$(value_of ENCRYPTION_KEY "$(<"$tmp/concurrent$i")")" = "$(value_of ENCRYPTION_KEY "$(<"$tmp/concurrent1")")" ] \
    || fail "concurrent first starts use different secrets"
done
[ "$(wc -l <"$tmp/state3/secrets.env")" -eq 2 ] || fail "concurrent first starts save more than one set of secrets"

# A record cut short by a failed write (no newline, value incomplete) is replaced, never
# extended: appending a new key onto the fragment would load a corrupt key on the next start.
mkdir -p "$tmp/state5"
printf 'AUTH_SECRET=%s\nENCRYPTION_KEY=0123abc' "$auth" >"$tmp/state5/secrets.env"
out=$(run FALKORDB_BROWSER_STATE_DIR="$tmp/state5")
partial_key=$(value_of ENCRYPTION_KEY "$out")
hex64 "$partial_key" || fail "a partial saved ENCRYPTION_KEY is used: '$partial_key'"
[ "$(value_of AUTH_SECRET "$out")" = "$auth" ] || fail "a complete saved AUTH_SECRET is lost next to a partial record"
out=$(run FALKORDB_BROWSER_STATE_DIR="$tmp/state5")
[ "$(value_of ENCRYPTION_KEY "$out")" = "$partial_key" ] || fail "a key generated after a partial record is not reused"
[ "$(cat "$tmp/state5/secrets.env")" = "$(printf 'AUTH_SECRET=%s\nENCRYPTION_KEY=%s' "$auth" "$partial_key")" ] \
  || fail "secrets.env keeps a partial record: $(cat "$tmp/state5/secrets.env")"
[ ! -e "$tmp/state5/secrets.env.tmp" ] || fail "the temporary secrets file is left behind"
[ "$(stat -c %a "$tmp/state5/secrets.env")" = 600 ] || fail "a rewritten secrets.env is not 0600"

# secrets.env as a directory: stop before node, rather than save inside it and start with
# secrets no later start can find.
mkdir -p "$tmp/state6/secrets.env"
if out=$(run FALKORDB_BROWSER_STATE_DIR="$tmp/state6"); then
  fail "a secrets.env directory is accepted"
elif [ -n "$out" ] || [ -n "$(ls -A "$tmp/state6/secrets.env")" ]; then
  fail "a secrets.env directory does not stop the start before node, or is written into"
fi

out=$(run FALKORDB_BROWSER_STATE_DIR="$state" AUTH_SECRET= ENCRYPTION_KEY=)
[ "$(value_of AUTH_SECRET "$out")" = "$auth" ] || fail "an empty AUTH_SECRET is not treated as unset"

explicit=0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef
out=$(run FALKORDB_BROWSER_STATE_DIR="$state" AUTH_SECRET="$explicit" ENCRYPTION_KEY="$explicit")
[ "$(value_of AUTH_SECRET "$out")" = "$explicit" ] || fail "an explicit AUTH_SECRET does not win over the saved one"
[ "$(value_of ENCRYPTION_KEY "$out")" = "$explicit" ] || fail "an explicit ENCRYPTION_KEY does not win over the saved one"

out=$(run FALKORDB_BROWSER_STATE_DIR="$tmp/state2" NEXTAUTH_SECRET="$explicit")
[ "$(value_of AUTH_SECRET "$out")" = "<unset>" ] || fail "AUTH_SECRET is generated although NEXTAUTH_SECRET is set"
out=$(run FALKORDB_BROWSER_STATE_DIR="$state" NEXTAUTH_SECRET="$explicit")
[ "$(value_of AUTH_SECRET "$out")" = "<unset>" ] || fail "a saved AUTH_SECRET shadows an explicit NEXTAUTH_SECRET"

out=$(run XDG_STATE_HOME="$tmp/xdg")
[ "$(value_of API_TOKEN_STORAGE_PATH "$out")" = "$tmp/xdg/falkordb-browser/api_tokens.json" ] \
  || fail "the state directory does not default to \$XDG_STATE_HOME/falkordb-browser"
out=$(run)
[ "$(value_of API_TOKEN_STORAGE_PATH "$out")" = "$tmp/home/.local/state/falkordb-browser/api_tokens.json" ] \
  || fail "the state directory does not default to ~/.local/state/falkordb-browser"

out=$(run FALKORDB_BROWSER_STATE_DIR="$state" HOSTNAME=machine-name FALKORDB_BROWSER_HOST=0.0.0.0 PORT=8080 \
  API_TOKEN_STORAGE_PATH=/elsewhere/tokens.json)
[ "$(value_of HOSTNAME "$out")" = 0.0.0.0 ] || fail "FALKORDB_BROWSER_HOST does not set the bind address"
[ "$(value_of PORT "$out")" = 8080 ] || fail "PORT is not honored"
[ "$(value_of API_TOKEN_STORAGE_PATH "$out")" = /elsewhere/tokens.json ] || fail "API_TOKEN_STORAGE_PATH is not honored"
out=$(run FALKORDB_BROWSER_STATE_DIR="$state" HOSTNAME=machine-name)
[ "$(value_of HOSTNAME "$out")" = 127.0.0.1 ] || fail "an exported HOSTNAME (the machine name) changes the bind address"

for weak in $wrapper_list; do
  for name in AUTH_SECRET NEXTAUTH_SECRET; do
    if out=$(run FALKORDB_BROWSER_STATE_DIR="$state" "$name=$weak"); then
      fail "$name=$weak is accepted"
    elif [ -n "$out" ] || ! grep -q "well-known placeholder" "$tmp/stderr"; then
      fail "$name=$weak is not rejected before the server starts"
    fi
  done
done

mkdir -p "$tmp/readonly"
chmod 500 "$tmp/readonly"
if [ -w "$tmp/readonly" ]; then
  echo "skip: running as root, cannot test a read-only state directory"
elif run FALKORDB_BROWSER_STATE_DIR="$tmp/readonly" >/dev/null; then
  fail "a read-only state directory is accepted"
elif ! grep -q "is not writable" "$tmp/stderr"; then
  fail "a read-only state directory gives no clear error"
fi

if [ "$failures" -ne 0 ]; then
  echo "$failures wrapper test(s) failed" >&2
  exit 1
fi
echo "nix/wrapper.sh: all tests passed"
