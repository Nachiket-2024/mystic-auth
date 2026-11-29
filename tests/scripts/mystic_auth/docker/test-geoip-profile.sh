#!/usr/bin/env bash
# The geoip profile decision, and the compose wiring that fixes the ownership of
# an older root-owned geoip_data volume. Needs no Docker.
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../../.." && pwd)"
cd "$REPO_ROOT"
source scripts/mystic_auth/docker/lib/geoip-profile.sh

WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

fail() { echo "FAIL: $1" >&2; exit 1; }

expect() { # expect <state> <description> <first file content> <second file content>
  printf '%b' "$3" > "$WORK/first"
  printf '%b' "$4" > "$WORK/second"
  local got
  got="$(geoip_profile_state "$WORK/first" "$WORK/second")"
  [ "$got" = "$1" ] || fail "$2: expected $1, got $got"
}

ALL='GEOIP_DB_PATH=/db.mmdb\nGEOIPUPDATE_ACCOUNT_ID=1\nGEOIPUPDATE_LICENSE_KEY=a=b\n'
expect off "nothing set" '' ''
expect off "empty and quoted-empty path" 'GEOIP_DB_PATH=""\n' ''
expect on "set in the first file" "$ALL" ''
expect on "set only in the second file" '' "$ALL"
expect on "CRLF line endings" 'GEOIP_DB_PATH=/db\r\nGEOIPUPDATE_ACCOUNT_ID=1\r\nGEOIPUPDATE_LICENSE_KEY=k\r\n' ''
expect off "second file clears the path" "$ALL" 'GEOIP_DB_PATH=\n'
expect missing-credentials "no credentials" 'GEOIP_DB_PATH=/db\n' ''
expect missing-credentials "blank CRLF credential" "$ALL" 'GEOIPUPDATE_LICENSE_KEY=\r\n'

DOCKERFILE=docker/mystic_auth/dockerfiles/geoipupdate.Dockerfile
USER_ID="$(sed -n 's/.*adduser -S -u \([0-9]*\) .*/\1/p' "$DOCKERFILE")"
GROUP_ID="$(sed -n 's/.*addgroup -S -g \([0-9]*\) .*/\1/p' "$DOCKERFILE")"
[ -n "$USER_ID" ] && [ -n "$GROUP_ID" ] || fail "$DOCKERFILE must set a fixed user and group ID"

for mode in dev prod local-prod-cloudflare local-prod-ngrok local-prod-tailscale; do
  file="docker/mystic_auth/compose/docker-compose.$mode.yml"
  grep -qF "command: [\"chown\", \"-R\", \"$USER_ID:$GROUP_ID\", \"/usr/share/GeoIP\"]" "$file" \
    || fail "$file: geoipupdate-init must chown to $USER_ID:$GROUP_ID"
  grep -A1 -xF '      geoipupdate-init:' "$file" | grep -qF 'condition: service_completed_successfully' \
    || fail "$file: geoipupdate must wait for geoipupdate-init"
  for script in "scripts/mystic_auth/docker/$mode/$mode-up.sh" "scripts/mystic_auth/docker/$mode/$mode-up.ps1"; do
    grep -qF "geoip-profile." "$script" && grep -qF "env/app/.env.$mode" "$script" \
      || fail "$script must use the shared geoip profile helper"
  done
done

echo "PASS: geoip profile selection and volume ownership wiring."
