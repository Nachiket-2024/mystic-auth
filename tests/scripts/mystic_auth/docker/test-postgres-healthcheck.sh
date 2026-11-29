#!/usr/bin/env bash
# First-start setup runs a socket-only Postgres server, so every healthcheck
# must connect over TCP or dependents start too early.

set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../../.." && pwd)"
cd "$REPO_ROOT"

for mode in dev prod local-prod-ngrok local-prod-cloudflare local-prod-tailscale; do
  compose_file="docker/mystic_auth/compose/docker-compose.$mode.yml"
  if ! grep -Fq 'pg_isready -h 127.0.0.1 ' "$compose_file"; then
    echo "FAIL: the Postgres healthcheck in $compose_file does not use TCP" >&2
    exit 1
  fi
  echo "OK: $compose_file checks Postgres over TCP"
done
