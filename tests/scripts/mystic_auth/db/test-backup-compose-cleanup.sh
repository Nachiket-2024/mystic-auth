#!/usr/bin/env bash
# Runs the real db_backup loop from each production-shaped compose file with
# fake tools, and checks that no unencrypted dump is left behind. No Docker.
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../../.." && pwd)"
cd "$REPO_ROOT"

python3 -c "import yaml" 2>/dev/null || pip install --quiet --user pyyaml

WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
mkdir -p "$WORK/bin"

fail() { echo "FAIL: $1" >&2; exit 1; }
stub() { printf '#!/bin/sh\n%s\n' "$2" > "$WORK/bin/$1"; chmod +x "$WORK/bin/$1"; }

# SCENARIO picks which tool fails. A failing tool leaves a partial output file.
stub pg_dump 'for a in "$@"; do case "$a" in --file=*) echo plaintext > "${a#--file=}";; esac; done
[ "$SCENARIO" != dump-fails ]'
stub pg_restore 'echo "1; 0 0 TABLE public users owner"'
stub openssl 'decrypt=0; out=""
while [ $# -gt 0 ]; do case "$1" in -d) decrypt=1;; -out) out="$2"; shift;; esac; shift; done
echo data > "$out"
[ "$SCENARIO" = encrypt-fails ] && [ $decrypt -eq 0 ] && exit 1
[ "$SCENARIO" = verify-fails ] && [ $decrypt -eq 1 ] && exit 1
exit 0'
stub backup-failure-alert 'exit 0'
stub backup-hmac 'exit 0'
stub run-backup-upload 'exit 0'
# The loop sleeps after one full cycle: stop it there.
stub sleep 'exit 42'

for mode in prod local-prod-cloudflare local-prod-ngrok local-prod-tailscale; do
  for SCENARIO in succeeds dump-fails encrypt-fails verify-fails; do
    export SCENARIO
    rm -rf "$WORK/tmp" "$WORK/backups"
    mkdir -p "$WORK/tmp" "$WORK/backups"
    # Left over from a container killed mid-backup.
    echo old > "$WORK/tmp/old-20260101-000000.dump"
    echo old > "$WORK/tmp/old-20260101-000000.dump.verify"

    python3 - "docker/mystic_auth/compose/docker-compose.$mode.yml" "$WORK" > "$WORK/loop.sh" <<'PY'
import re
import sys

import yaml

command = yaml.safe_load(open(sys.argv[1]))["services"]["db_backup"]["command"].replace("$$", "$").strip()
body = command.removeprefix("sh -c '").removesuffix("'")
# One pass: the test's own folder is under /tmp, so replacing twice would break it.
moved = {path: sys.argv[2] + path for path in ("/tmp", "/backups", "/shared/")}
moved["/usr/local/bin/"] = sys.argv[2] + "/bin/"
body = re.sub("|".join(moved), lambda match: moved[match.group()], body)
print(body)
PY
    status=0
    PATH="$WORK/bin:$PATH" POSTGRES_USER=u POSTGRES_DB=app BACKUP_SENTRY_DSN=x BACKUP_UPLOAD_COMMAND= \
      BACKUP_INTERVAL_HOURS=24 BACKUP_RETENTION_DAYS=14 BACKUP_ENCRYPTION_KEY=k \
      sh "$WORK/loop.sh" > "$WORK/out.log" 2>&1 || status=$?

    if [ "$SCENARIO" = succeeds ]; then
      [ "$status" -eq 42 ] || { cat "$WORK/out.log" >&2; fail "$mode: a good cycle should reach sleep, got $status"; }
    else
      [ "$status" -ne 0 ] && [ "$status" -ne 42 ] || { cat "$WORK/out.log" >&2; fail "$mode $SCENARIO: the loop should stop with the error"; }
    fi
    left="$(find "$WORK/tmp" -type f; find "$WORK/backups" -type f \( -name '*.dump' -o -name '*.verify' \))"
    [ -z "$left" ] || fail "$mode $SCENARIO: unencrypted files left behind: $left"
  done
  echo "OK: $mode leaves no unencrypted dump behind"
done

echo "All backup cleanup checks passed."
