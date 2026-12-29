#!/usr/bin/env bash
# Regression test for ci/mystic_auth/image-scan.sh: the ignore file applies to
# the ngrok image only, and one failing image fails the run after all are
# scanned. Uses a fake docker, so it scans nothing.
set -euo pipefail

BASE="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../../.." && pwd)"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
fail() { echo "FAIL: $*" >&2; exit 1; }

cat > "$TMP/docker" <<'DOCKER'
#!/usr/bin/env bash
echo "$*" >> "$FAKE_LOG"
[ "${@: -1}" != "${FAKE_FAILING_IMAGE:-}" ]
DOCKER
chmod +x "$TMP/docker"
export PATH="$TMP:$PATH" FAKE_LOG="$TMP/log"

"$BASE/ci/mystic_auth/image-scan.sh" >/dev/null
[ "$(grep -c . "$FAKE_LOG")" -eq 7 ] || fail "expected 7 scans"
[ "$(grep -c -- --ignorefile "$FAKE_LOG")" -eq 1 ] || fail "ignore file must apply to one image"
grep -- --ignorefile "$FAKE_LOG" | grep -q ' ngrok:ci$' || fail "ignore file must apply to ngrok:ci"
[ -f "$BASE/ci/mystic_auth/trivy-ngrok.ignore.yaml" ] || fail "ignore file is missing"

# Every image the workflow builds must be scanned.
while read -r image; do
  grep -q " $image$" "$FAKE_LOG" || fail "$image is built in ci.yml but not scanned"
done < <(grep -E 'docker build ' "$BASE/.github/workflows/ci.yml" | grep -oE -- '-t [a-z-]+:ci' | cut -d' ' -f2 | sort -u)

: > "$FAKE_LOG"
if FAKE_FAILING_IMAGE=backend:ci "$BASE/ci/mystic_auth/image-scan.sh" >/dev/null; then
  fail "a failing scan must fail the run"
fi
[ "$(grep -c . "$FAKE_LOG")" -eq 7 ] || fail "later images must still be scanned"

: > "$FAKE_LOG"
"$BASE/ci/mystic_auth/image-scan.sh" frontend:ci >/dev/null
[ "$(grep -c . "$FAKE_LOG")" -eq 1 ] || fail "arguments must limit the scan"

echo "OK: image-scan regressions passed."
