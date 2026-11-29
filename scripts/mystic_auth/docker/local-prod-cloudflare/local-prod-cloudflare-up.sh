#!/usr/bin/env bash
# Thin wrapper around `docker compose -f
# docker/mystic_auth/compose/docker-compose.local-prod-cloudflare.yml` that always passes
# --env-file env/mystic_auth/.env.local-prod-cloudflare, so this stack never accidentally
# reads dev's env/mystic_auth/.env.dev.
#
# Forwards all arguments, e.g.:
#   scripts/mystic_auth/docker/local-prod-cloudflare/local-prod-cloudflare-up.sh up -d --build
#   scripts/mystic_auth/docker/local-prod-cloudflare/local-prod-cloudflare-up.sh logs -f frontend
#
# See local-prod-ngrok-up.sh / local-prod-tailscale-up.sh for the other two
# local-prod tunnel variants. With no arguments, defaults to `up -d --build`.
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../../.." && pwd)"
cd "$REPO_ROOT"

if [ "$#" -eq 0 ]; then
  set -- up -d --build
fi

TUNNEL_TOKEN_FILE="env/mystic_auth/.cloudflare-tunnel-token"
if [ ! -s "$TUNNEL_TOKEN_FILE" ] || grep -qxF 'replace_with_your_cloudflare_named_tunnel_token' "$TUNNEL_TOKEN_FILE"; then
  echo "Cloudflare Named Tunnel token file is missing, empty, or still has its example value: $TUNNEL_TOKEN_FILE" >&2
  echo "Copy env/mystic_auth/.cloudflare-tunnel-token.example and replace its contents with the token from Cloudflare Zero Trust." >&2
  exit 1
fi
# Octal mode digits, so this must not be a decimal `-gt` comparison: mode 444
# (world-readable) is decimal 444 < 600 and would wrongly pass. Flag any
# group/other bit instead, by testing the mode as a base-8 number.
TUNNEL_TOKEN_MODE="$(stat -c '%a' "$TUNNEL_TOKEN_FILE" 2>/dev/null || stat -f '%Lp' "$TUNNEL_TOKEN_FILE")"
if (( 8#$TUNNEL_TOKEN_MODE & 8#077 )); then
  echo "Cloudflare Named Tunnel token file permissions are too broad; run chmod 600 $TUNNEL_TOKEN_FILE." >&2
  exit 1
fi

scripts/mystic_auth/env-tools/check-env/check-env.sh \
  env/mystic_auth/.env.local-prod-cloudflare \
  env/app/.env.local-prod-cloudflare

# GeoIP is opt-in. When the env files request it, add the Compose profile so
# the updater provides the database: without it /health/ready reports "error".
# See docs/mystic_auth/geolocation/overview.md.
source scripts/mystic_auth/docker/lib/geoip-profile.sh
GEOIP_STATE="$(geoip_profile_state env/mystic_auth/.env.local-prod-cloudflare env/app/.env.local-prod-cloudflare)"
if [ "$GEOIP_STATE" = "missing-credentials" ]; then
  echo "ERROR: GEOIP_DB_PATH is set for local-prod-cloudflare, but GEOIPUPDATE_ACCOUNT_ID and GEOIPUPDATE_LICENSE_KEY are both required for the GeoIP updater." >&2
  echo "Set both MaxMind credentials or clear GEOIP_DB_PATH before running this script." >&2
  exit 1
fi
PROFILE_ARGS=()
if [ "$GEOIP_STATE" = "on" ]; then
  PROFILE_ARGS=(--profile geoip)
fi

exec docker compose \
  "${PROFILE_ARGS[@]}" \
  -f docker/mystic_auth/compose/docker-compose.local-prod-cloudflare.yml \
  -f docker/app/compose/docker-compose.local-prod-cloudflare.yml \
  --env-file env/mystic_auth/.env.local-prod-cloudflare \
  --env-file env/app/.env.local-prod-cloudflare \
  "$@"
