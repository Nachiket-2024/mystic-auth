#!/usr/bin/env bash
# Regression test for csp-allow-sentry.sh, run against a copy of the real
# frontend nginx config.

set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../../.." && pwd)"
SCRIPT="$REPO_ROOT/docker/mystic_auth/nginx/csp-allow-sentry.sh"
SOURCE="$REPO_ROOT/docker/mystic_auth/nginx/nginx.frontend.conf"
TEST_DIR="$(mktemp -d)"
trap 'rm -rf "$TEST_DIR"' EXIT
CONFIG="$TEST_DIR/default.conf"

pass() { echo "PASS: $1"; }
fail() { echo "FAIL: $1" >&2; exit 1; }
policies() { grep -c "add_header Content-Security-Policy \"default-src 'self'" "$CONFIG"; }

echo "=== no DSN leaves the config untouched ==="
cp "$SOURCE" "$CONFIG"
sh "$SCRIPT" "$CONFIG" ""
cmp -s "$SOURCE" "$CONFIG" || fail "config changed without a DSN"
pass "config is unchanged without a DSN"

echo "=== a DSN adds only its origin to every app policy ==="
for case in \
  "https://abc123@errors.example.com/2 https://errors.example.com" \
  "http://abc123@localhost:8010/1 http://localhost:8010" \
  "https://abc:def@[2001:db8::1]:9000/sentry/3 https://[2001:db8::1]:9000"; do
  dsn="${case% *}"; origin="${case##* }"
  cp "$SOURCE" "$CONFIG"
  sh "$SCRIPT" "$CONFIG" "$dsn" >/dev/null
  changed="$(grep -cF "connect-src 'self' $origin;" "$CONFIG")"
  [ "$changed" -eq "$(policies)" ] && [ "$changed" -gt 0 ] || fail "not every policy allows $origin"
  grep -qF "abc123@" "$CONFIG" && fail "the DSN key reached the policy"
  diff <(sed "s|connect-src 'self' [^;]*;|connect-src 'self';|g" "$CONFIG") "$SOURCE" >/dev/null \
    || fail "something besides connect-src changed"
  pass "allows $origin"
done

echo "=== values that could inject nginx config are rejected ==="
for dsn in \
  'errors.example.com/2' \
  'https://errors.example.com/2' \
  "https://k@evil.com'; script-src *;/2" \
  'https://k@host.com" always; return 200/2' \
  'https://k@host.com|x/2' \
  'https://k@*.example.com/2' \
  $'https://k@host.com/2\nhttps://k@other.com/2'; do
  cp "$SOURCE" "$CONFIG"
  if sh "$SCRIPT" "$CONFIG" "$dsn" >/dev/null 2>&1; then
    fail "accepted: $dsn"
  fi
  cmp -s "$SOURCE" "$CONFIG" || fail "config changed for a rejected DSN"
done
pass "invalid DSNs fail the build and change nothing"

echo "All frontend CSP checks passed."
