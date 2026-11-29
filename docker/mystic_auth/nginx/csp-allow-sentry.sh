#!/bin/sh
# Frontend image build step: lets the browser send error reports to the
# VITE_SENTRY_DSN host by adding only that origin to connect-src. With no DSN
# the policy stays 'self'. The value ends up in nginx config, so anything that
# is not a plain http(s) DSN fails the build.
#
# Usage: csp-allow-sentry.sh <nginx-config> [dsn]
set -eu

CONFIG="$1"
DSN="${2:-}"

[ -n "$DSN" ] || exit 0

# scheme://key@host[:port]/[path/]project. The key is dropped from the origin.
PATTERN='^https?://[A-Za-z0-9_:-]+@([A-Za-z0-9._-]+|\[[0-9A-Fa-f:]+\])(:[0-9]{1,5})?(/[A-Za-z0-9._-]+)+/?$'
if [ "$(printf '%s\n' "$DSN" | wc -l)" -ne 1 ] || ! printf '%s\n' "$DSN" | grep -Eq "$PATTERN"; then
  echo "ERROR: VITE_SENTRY_DSN is not a valid DSN (expected https://<key>@<host>/<project-id>)." >&2
  exit 1
fi

SCHEME="${DSN%%://*}"
AUTHORITY="${DSN#*@}"
ORIGIN="$SCHEME://${AUTHORITY%%/*}"

grep -q "connect-src 'self';" "$CONFIG" || {
  echo "ERROR: no \"connect-src 'self';\" policy found in $CONFIG." >&2
  exit 1
}
# Not sed -i: only the file's contents may change, not its directory.
UPDATED="$(sed "s|connect-src 'self';|connect-src 'self' $ORIGIN;|g" "$CONFIG")"
printf '%s\n' "$UPDATED" > "$CONFIG"
echo "Content-Security-Policy now allows error reports to $ORIGIN"
