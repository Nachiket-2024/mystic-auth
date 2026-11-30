#!/usr/bin/env bash
# Sourced by sync-upstream.sh; not run on its own. The steps that complete a
# sync's staged result, shared by the finalize stage and by --finish, which
# completes a sync that was applied by hand after the script stopped.

# $1 is the upstream commit the sync brought in.
complete_sync_tree() {
  local sha="$1" exec_files drift f up
  # The latest sync tools were kept out of the patch (they were already current
  # and running), so stage them here with the rest of the sync result.
  git add -- "$SYNC_TOOLS_DIR" 2>/dev/null || true

  # A synced file can land non-executable (mode 100644) on a repo running
  # core.filemode=false (the Windows default), since git never diffs a
  # mode-only change there. Fixed unconditionally rather than relying on a
  # human to notice. Two sets are restored: every tracked *.sh file anywhere
  # (not only under scripts/), and any file upstream ships as 100755 (for
  # example a runnable .py helper). Stage 0 only (`$3 == "0"`), so an
  # unresolved conflict is left untouched.
  exec_files="$(git ls-tree -r "$sha" | awk '$1 == "100755" { sub(/^[^\t]*\t/, ""); print }')"
  drift="$(
    {
      git ls-files -s -- '*.sh'
      if [ -n "$exec_files" ]; then
        while IFS= read -r up; do
          git ls-files -s -- ":(literal)$up"
        done <<<"$exec_files"
      fi
    } | awk '$1 != "100755" && $3 == "0" { sub(/^[^\t]*\t/, ""); print }' | sort -u
  )"
  if [ -n "$drift" ]; then
    echo ""
    echo "Restoring the executable bit on files that lost it during this sync:"
    while IFS= read -r f; do
      echo "  $f"
      git update-index --chmod=+x -- "$f"
    done <<<"$drift"
  fi
}

# $1 is the upstream commit. Staged, so it is committed with the result.
record_sync_baseline() {
  echo "$1" > "$SYNC_STATE_FILE"
  git add "$SYNC_STATE_FILE"
}

# $1 is a recorded baseline this clone cannot find. The script never picks a
# replacement itself: a wrong one silently skips upstream changes.
print_missing_baseline_help() {
  cat >&2 <<EOF
ERROR: the recorded sync baseline is not available in this clone:
  ${1}  (from ${SYNC_STATE_FILE})
Upstream most likely rewrote its history after you synced that commit. No project files were changed.

1. Best: copy it from a clone that still has it (such as the one that ran the last sync).
   In that clone:   git branch mystic-auth-baseline ${1}
   In this one:     git fetch <path-or-url-of-that-clone> mystic-auth-baseline
   Then run the sync again.

2. If no clone has it, go back to an older baseline that upstream still has.
   List the ones this project recorded:  git log -p --format='%h %ad %s' -- ${SYNC_STATE_FILE}
   Check one:                            git merge-base --is-ancestor <sha> upstream/${UPSTREAM_BRANCH} && echo ok
   Write it to ${SYNC_STATE_FILE}, commit that, and run the sync again.
   Changes you already have are applied again and may conflict.

Do not use a newer commit, even one with the same message as the missing one:
upstream changes between the two would be skipped without any warning.
See docs/mystic_auth/template-usage/syncing-upstream/troubleshooting.md.
EOF
}

finish_manual_sync() {
  local sha
  if ! sha="$(git rev-parse --verify -q "${1}^{commit}")"; then
    echo "ERROR: --finish needs the upstream commit the stopped sync printed, and '${1}' is not a known commit." >&2
    exit 2
  fi
  complete_sync_tree "$sha"
  record_sync_baseline "$sha"
  echo ""
  echo "Recorded the sync baseline (${sha:0:7}) and staged it. Nothing was committed."
  if ! bash "$SCRIPT_DIR/check-alembic-heads.sh"; then
    echo "Fix the migration history above before you commit."
    exit 1
  fi
  echo "Resolve any remaining conflicts, run the checks, then commit."
  exit 0
}
