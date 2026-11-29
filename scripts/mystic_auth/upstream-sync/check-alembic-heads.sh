#!/usr/bin/env bash
# Detects multiple alembic heads, and down_revision entries that name a
# missing migration, by statically parsing
# backend/alembic/versions/*.py -- no python/alembic install or running
# database needed, so this works from a bare git checkout.
#
# Two heads happen when the template and a downstream app each add a
# migration on the same fork point: both point down_revision at the same old
# revision, so neither is the other's parent. `alembic upgrade head` only
# catches this at deploy time ("Multiple head revisions are present"); this
# catches it right after a sync instead.
#
# Usage: scripts/mystic_auth/upstream-sync/check-alembic-heads.sh
# Exit 0: complete history with one head (or no migrations yet). Exit 1: details printed.
set -euo pipefail

# Needs bash 4+ (associative arrays). macOS ships 3.2; `brew install bash` fixes it.
if [ "${BASH_VERSINFO[0]}" -lt 4 ]; then
  echo "ERROR: this script needs bash 4 or newer (found ${BASH_VERSION}). On macOS run: brew install bash" >&2
  exit 1
fi

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
VERSIONS_DIR="$REPO_ROOT/backend/alembic/versions"

if [ ! -d "$VERSIONS_DIR" ]; then
  echo "No $VERSIONS_DIR directory -- nothing to check."
  exit 0
fi

shopt -s nullglob
VERSION_FILES=("$VERSIONS_DIR"/*.py)
shopt -u nullglob

if [ "${#VERSION_FILES[@]}" -eq 0 ]; then
  echo "No migration files under $VERSIONS_DIR -- nothing to check."
  exit 0
fi

# Pulls every quoted ID off a `revision = ...` / `down_revision = ...` line,
# handling both single revisions and the tuple form alembic writes for merge
# migrations (`down_revision = ('a', 'b')`), without parsing Python.
extract_ids() {
  # `|| true`: no match (e.g. `down_revision = None`) is normal, not an error;
  # without it `set -e` would kill the script on the first parentless migration.
  # `paste -sd' ' -` joins matches with real spaces (not grep -o's newlines) and
  # no trailing space, since callers match ids with `*" $REV "*`.
  grep -oE "['\"][a-f0-9]{6,}['\"]" <<<"$1" | tr -d "'\"" | paste -sd' ' - || true
}

ALL_REVISIONS=""
ALL_DOWN_REVISIONS=""
declare -A REVISION_FILE
declare -A REVISION_MESSAGE
declare -A REVISION_PARENTS

for f in "${VERSION_FILES[@]}"; do
  REV_LINE="$(grep -m1 -E '^revision[[:space:]]*(:[^=]*)?=' "$f" || true)"
  DOWN_LINE="$(grep -m1 -E '^down_revision[[:space:]]*(:[^=]*)?=' "$f" || true)"
  [ -z "$REV_LINE" ] && continue

  REV="$(extract_ids "$REV_LINE")"
  [ -z "$REV" ] && continue

  # First line of the migration docstring (alembic writes it on line 1,
  # right after the opening `"""`), used only to make the error output
  # readable -- falls back to the filename if the docstring is missing or
  # oddly formatted.
  MSG="$(sed -n '1s/^"""//p' "$f" | sed 's/^ *//;s/ *$//')"
  [ -z "$MSG" ] && MSG="$(basename "$f")"

  ALL_REVISIONS="$ALL_REVISIONS $REV"
  REVISION_FILE["$REV"]="$f"
  REVISION_MESSAGE["$REV"]="$MSG"

  if [ -n "$DOWN_LINE" ]; then
    REVISION_PARENTS["$REV"]="$(extract_ids "$DOWN_LINE")"
    ALL_DOWN_REVISIONS="$ALL_DOWN_REVISIONS ${REVISION_PARENTS[$REV]}"
  fi
done

# Checked first: with a parent missing, Alembic cannot load the history at all,
# so "alembic merge heads" would only crash.
MISSING_PARENTS=()
for REV in $ALL_REVISIONS; do
  for PARENT in ${REVISION_PARENTS[$REV]:-}; do
    case " $ALL_REVISIONS " in
      *" $PARENT "*) ;;
      *) MISSING_PARENTS+=("$PARENT  named by ${REVISION_FILE[$REV]#"$REPO_ROOT/"}") ;;
    esac
  done
done
if [ "${#MISSING_PARENTS[@]}" -gt 0 ]; then
  echo "ERROR: missing parent revision(s) in the alembic history:"
  echo ""
  printf '  %s\n' "${MISSING_PARENTS[@]}"
  cat <<EOF

These migrations point (down_revision) at a revision that is not in
backend/alembic/versions/. This happens when a sync replaces older template
migrations with a baseline. Do not merge heads: Alembic cannot load this history.

Reconnect your own migrations by following "Projects with their own migrations" in
docs/mystic_auth/database/migration-baseline.md. Read it before starting the new
code against a database that holds data.
EOF
  exit 1
fi

HEADS=()
for REV in $ALL_REVISIONS; do
  case " $ALL_DOWN_REVISIONS " in
    *" $REV "*) ;; # referenced as someone's down_revision -- not a head
    *) HEADS+=("$REV") ;;
  esac
done

if [ "${#HEADS[@]}" -le 1 ]; then
  echo "OK: single alembic head${HEADS:+ ($HEADS)}."
  exit 0
fi

echo "ERROR: multiple alembic heads detected (${#HEADS[@]}):"
echo ""
for REV in "${HEADS[@]}"; do
  echo "  $REV  ${REVISION_MESSAGE[$REV]}"
  echo "    ${REVISION_FILE[$REV]#"$REPO_ROOT/"}"
done
cat <<EOF

This usually means the template and this app each added a migration on top
of the same fork point -- two chains now claim to be the latest, and
"alembic upgrade head" will refuse to run ("Multiple head revisions are
present") until this is resolved.

Fix it with a merge migration (needs a real alembic install, e.g. inside the
backend container):

  scripts/mystic_auth/docker/dev/backend-exec.sh alembic merge heads -m "merge migration branches"

That generates one new file whose down_revision is both heads above -- commit
it like any other migration. See docs/mystic_auth/template-usage/syncing-upstream/troubleshooting.md
for the full steps.
EOF
exit 1
