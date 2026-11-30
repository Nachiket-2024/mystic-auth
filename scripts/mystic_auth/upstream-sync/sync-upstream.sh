#!/usr/bin/env bash
# On-demand: pulls updates from the original mystic-auth template repo into
# this project. Nothing here runs automatically. See
# docs/mystic_auth/template-usage/syncing-upstream/README.md.
#
# Strategy is chosen automatically:
#   1. First sync (no .mystic-auth-sync-state yet): `git merge --squash
#      --allow-unrelated-histories`, so upstream's commits never enter your
#      history.
#   2. Later syncs: `git diff <last-synced-sha> upstream/branch | git apply
#      --3way`. The recorded baseline means an untouched file produces no diff,
#      and an unclean hunk becomes a real conflict marker instead of a failure.
#
# Checks before anything commits:
#   - Applied files must match the diff's file list (`git apply` can silently
#     skip a file, binaries especially).
#   - Executable bit is restored on scripts/**/*.sh.
#   - check-alembic-heads.sh catches two migration heads on one fork point.
#
# `git rerere` is enabled so a conflict resolved once is reused when the same
# shape recurs (for example upstream rewording a comment next to your edit).
#
# Ownership guard: upstream edits to app-owned paths block the sync, except
# seeded starter files (app_sdk.*, models.py, main.tsx, theme.ts, app READMEs,
# env/app examples, starter legal/ and status_pages/ components), which merge
# three-way once they are in the recorded baseline.
#
# Usage: scripts/mystic_auth/upstream-sync/sync-upstream.sh [--commit | --abort | --finish=<sha>] [upstream-url]
#   upstream-url defaults to the original template repo. The abort, ownership,
#   record, review, apply and finalize parts are sibling files; keep the directory together.

set -euo pipefail

# Needs bash 4+ (associative arrays). macOS ships 3.2; `brew install bash` fixes it.
if [ "${BASH_VERSINFO[0]}" -lt 4 ]; then
  echo "ERROR: this script needs bash 4 or newer (found ${BASH_VERSION}). On macOS run: brew install bash" >&2
  exit 1
fi

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
cd "$REPO_ROOT"

# The sibling files are sourced further down. A checkout that holds only this entry point (for example one restored
# from an older single-file copy) would otherwise fail late with a bare
# "No such file" error, so check for the whole set before touching anything.
MISSING_STAGES=()
for stage in abort record ownership review apply finalize; do
  [ -f "$SCRIPT_DIR/sync-upstream-${stage}.sh" ] || MISSING_STAGES+=("sync-upstream-${stage}.sh")
done
if [ "${#MISSING_STAGES[@]}" -gt 0 ]; then
  echo "ERROR: missing sync stage file(s) beside sync-upstream.sh:" >&2
  printf '  %s\n' "${MISSING_STAGES[@]}" >&2
  echo "Restore the whole scripts/mystic_auth/upstream-sync/ set from the upstream template (the entry point and every sync-upstream-*.sh file), then rerun." >&2
  exit 1
fi

SYNC_STATE_FILE=".mystic-auth-sync-state"
SYNC_TOOLS_DIR="scripts/mystic_auth/upstream-sync"
# Local ref to the uncommitted work the latest sync set aside.
SAVED_WORK_REF="refs/mystic-auth/sync-saved-work"

# Options:
#   --commit  also create the sync commit. By default the sync only stages its
#             result and you review and commit it yourself.
#   --abort   abandon an unfinished sync (asks first, explains exactly what it
#             will do; see abort_pending_sync).
#   --finish=<sha>  complete a sync you applied by hand after the script
#             stopped; it prints this command with the right commit.
ABORT=0
FINISH_SHA=""
COMMIT_SYNC="${MYSTIC_AUTH_SYNC_COMMIT:-0}"
UPSTREAM_URL_ARG=""
for arg in "$@"; do
  case "$arg" in
    --abort) ABORT=1 ;;
    --commit) COMMIT_SYNC=1 ;;
    --finish=*) FINISH_SHA="${arg#--finish=}" ;;
    -*)
      echo "ERROR: unknown option '$arg'. Supported: --commit, --abort, --finish=<sha>." >&2
      exit 2
      ;;
    *) UPSTREAM_URL_ARG="$arg" ;;
  esac
done

# Helpers that avoid early-exiting pipes. `cmd | grep -q` or `cmd | head -n 1`
# can make `cmd` die of SIGPIPE, which fails the whole pipeline under
# pipefail at random (more often with many staged files or several stashes).
# Read the output first and match with `case` instead.
index_has_staged_path() {
  local list
  list="$(git diff --cached --name-only)"
  case $'\n'"$list"$'\n' in
    *$'\n'"$1"$'\n'*) return 0 ;;
  esac
  return 1
}
# Prints the ref (for example stash@{0}) of the newest stash whose message
# contains the given text; returns 1 if there is none.
find_stash_ref_by_name() {
  local ref msg
  while IFS=$'\t' read -r ref msg; do
    case "$msg" in
      *"$1"*) printf '%s' "$ref"; return 0 ;;
    esac
  done < <(git stash list --format='%gd%x09%gs')
  return 1
}

source "$SCRIPT_DIR/sync-upstream-abort.sh"

source "$SCRIPT_DIR/sync-upstream-record.sh"

if [ "$ABORT" -eq 1 ]; then
  abort_pending_sync
fi
if [ -n "$FINISH_SHA" ]; then
  finish_manual_sync "$FINISH_SHA"
fi

# A leftover half-finished sync blocks a new one. Explain why in plain words
# instead of just refusing.
if [ -n "$(git ls-files -u)" ] || index_has_staged_path "$SYNC_STATE_FILE"; then
  echo "ERROR: an earlier sync in this project is unfinished (it left staged or conflicted files)." >&2
  echo "Starting another sync on top of it would mix the two." >&2
  echo "Either finish it (resolve the conflicts, run the checks, commit), or abandon it with:" >&2
  echo "  scripts/mystic_auth/upstream-sync/sync-upstream.sh --abort" >&2
  echo "--abort explains exactly what it will undo and asks before doing anything." >&2
  exit 1
fi

# The sync uses the existing index as its merge/apply workspace. Staged
# downstream work would be mixed into the sync result, so fail before fetching
# or changing anything.
if ! git diff --cached --quiet --ignore-submodules --; then
  echo "ERROR: the Git index contains staged changes." >&2
  echo "Commit or unstage your own work before running sync-upstream.sh, so the sync result contains sync changes only." >&2
  exit 1
fi

git config rerere.enabled true

UPSTREAM_URL="${UPSTREAM_URL_ARG:-https://github.com/Nachiket-2024/mystic-auth.git}"

if git remote get-url upstream >/dev/null 2>&1; then
  echo "Using existing 'upstream' remote: $(git remote get-url upstream)"
else
  echo "Adding 'upstream' remote: $UPSTREAM_URL"
  git remote add upstream "$UPSTREAM_URL"
fi

echo "Fetching upstream..."
git fetch upstream

# A hiccup on this one metadata call shouldn't abort an otherwise-fine sync,
# so it's not a bare assignment under `set -e` -- fall back to 'main'.
UPSTREAM_BRANCH="$(git remote show upstream 2>/dev/null | sed -n '/HEAD branch/s/.*: //p' || true)"
UPSTREAM_BRANCH="${UPSTREAM_BRANCH:-main}"

UPSTREAM_SHA="$(git rev-parse "upstream/${UPSTREAM_BRANCH}")"
UPSTREAM_SHA_SHORT="${UPSTREAM_SHA:0:7}"

# This script and its stage files must be the latest upstream versions: an
# older copy can carry an outdated ownership guard or safeguards that block a
# sync the latest tools would allow. The tools cannot safely replace
# themselves while running, so stop and say exactly how to refresh them.
STALE_TOOL_FILES=()
while IFS= read -r -d '' tool_path; do
  upstream_blob="$(git rev-parse "upstream/${UPSTREAM_BRANCH}:${tool_path}" 2>/dev/null || true)"
  local_blob=""
  [ -f "$tool_path" ] && local_blob="$(git hash-object -- "$tool_path")"
  [ "$upstream_blob" = "$local_blob" ] || STALE_TOOL_FILES+=("$tool_path")
done < <(git ls-tree -r --name-only -z "upstream/${UPSTREAM_BRANCH}" -- "$SYNC_TOOLS_DIR")
if [ "${#STALE_TOOL_FILES[@]}" -gt 0 ]; then
  echo "ERROR: the sync tools in this project are not the latest upstream versions:" >&2
  printf '  %s\n' "${STALE_TOOL_FILES[@]}" >&2
  echo "Older tools can block or mishandle a sync that the latest tools handle correctly." >&2
  echo "Refresh them, then run this command again (this only replaces the tools folder; nothing is committed):" >&2
  echo "  git restore --source=upstream/${UPSTREAM_BRANCH} --worktree -- ${SYNC_TOOLS_DIR}/" >&2
  exit 1
fi

LAST_SYNCED_SHA=""
if [ -f "$SYNC_STATE_FILE" ]; then
  LAST_SYNCED_SHA="$(cat "$SYNC_STATE_FILE")"
fi

# A later sync diffs from the recorded commit, so this clone needs it. If
# upstream rewrote its history, a new clone never downloads that commit.
if [ -n "$LAST_SYNCED_SHA" ]; then
  if ! git cat-file -e "${LAST_SYNCED_SHA}^{commit}" 2>/dev/null; then
    # The server may still hand out a commit no branch points to.
    git fetch --quiet --no-tags upstream "$LAST_SYNCED_SHA" 2>/dev/null || true
  fi
  if ! git cat-file -e "${LAST_SYNCED_SHA}^{commit}" 2>/dev/null; then
    print_missing_baseline_help "$LAST_SYNCED_SHA"
    exit 1
  fi
  if ! git merge-base --is-ancestor "$LAST_SYNCED_SHA" "upstream/${UPSTREAM_BRANCH}"; then
    echo "NOTE: the recorded baseline ${LAST_SYNCED_SHA:0:7} is not in upstream/${UPSTREAM_BRANCH}, usually because upstream rewrote its history."
    echo "This clone has the commit, so the sync can continue. See \"The recorded baseline commit\" in"
    echo "docs/mystic_auth/template-usage/syncing-upstream/troubleshooting.md."
  fi
fi

# With a recorded baseline, this is upstream's ancestry since that exact
# commit. Without one (first sync, or upgrading from a pre-state-file
# version), there's nothing to diff from, so this lists upstream's full
# history instead -- same as a first sync.
if [ -n "$LAST_SYNCED_SHA" ]; then
  INCOMING="$(git log "${LAST_SYNCED_SHA}..upstream/${UPSTREAM_BRANCH}" --oneline)"
else
  INCOMING="$(git log "HEAD..upstream/${UPSTREAM_BRANCH}" --oneline)"
fi

if [ -z "$INCOMING" ]; then
  echo "Already up to date with upstream/${UPSTREAM_BRANCH}."
  exit 0
fi

if [ -n "$LAST_SYNCED_SHA" ]; then
  UPSTREAM_PATH_CHANGES="$(git diff --name-status -M "$LAST_SYNCED_SHA" "upstream/${UPSTREAM_BRANCH}")"
else
  UPSTREAM_PATH_CHANGES="$(git diff --name-status -M --diff-filter=ACMR HEAD "upstream/${UPSTREAM_BRANCH}")"
fi

source "$SCRIPT_DIR/sync-upstream-ownership.sh"

# Root README/security/contribution files are downstream-owned starting
# points, but upstream's own copies may still improve over time. Preserve the
# downstream copies while allowing unrelated upstream changes to sync; the
# filtered diff below excludes them from both the expected-file check and the
# applied patch.
IGNORED_ROOT_DOC_CHANGES="$(git diff --name-only "$([ -n "$LAST_SYNCED_SHA" ] && echo "$LAST_SYNCED_SHA" || echo HEAD)" "upstream/${UPSTREAM_BRANCH}" -- README.md SECURITY.md CONTRIBUTING.md)"
if [ -n "$IGNORED_ROOT_DOC_CHANGES" ]; then
  echo "Ignoring upstream changes to downstream-owned root docs (local copies preserved):"
  printf '%s\n' "$IGNORED_ROOT_DOC_CHANGES" | sed 's/^/  /'
fi

source "$SCRIPT_DIR/sync-upstream-review.sh"
source "$SCRIPT_DIR/sync-upstream-apply.sh"
source "$SCRIPT_DIR/sync-upstream-finalize.sh"
