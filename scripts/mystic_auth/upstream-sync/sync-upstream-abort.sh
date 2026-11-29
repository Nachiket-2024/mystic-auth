#!/usr/bin/env bash
# Sourced by sync-upstream.sh for --abort; not run on its own. Uses its
# SYNC_STATE_FILE, SYNC_TOOLS_DIR, index_has_staged_path and find_stash_ref_by_name.

# Abandon an unfinished sync. This is destructive, so it first explains in
# plain words exactly what it will do and what you lose, and only continues
# when the word "abandon" is typed. A piped "yes" is deliberately not enough.
abort_pending_sync() {
  local unmerged state_staged stash_ref f
  unmerged="$(git ls-files -u | cut -f2- | sort -u)"
  state_staged=0
  if index_has_staged_path "$SYNC_STATE_FILE"; then
    state_staged=1
  fi
  stash_ref="$(find_stash_ref_by_name mystic-auth-sync-worktree- || true)"

  # Only act on something that is recognisably a sync. Staged work of your own
  # is not a sync and is never touched here.
  if [ -z "$unmerged" ] && [ "$state_staged" -eq 0 ] \
    && { [ -z "$stash_ref" ] || git diff --cached --quiet --ignore-submodules --; }; then
    echo "Nothing to abandon: no unfinished sync was found in this project."
    echo "(Anything you have staged yourself is not a sync, so it is left alone.)"
    exit 1
  fi

  local added=() tracked_changes
  # A=added, R/C=the new path of a rename or copy: all files the sync created.
  while IFS= read -r -d '' f; do
    case "$f" in "$SYNC_TOOLS_DIR"/*) continue ;; esac
    added+=("$f")
  done < <(git diff --cached --name-only --diff-filter=ARC -z)
  while IFS= read -r f; do
    [ -n "$f" ] || continue
    case "$f" in "$SYNC_TOOLS_DIR"/*) continue ;; esac
    git cat-file -e "HEAD:${f}" 2>/dev/null || added+=("$f")
  done <<< "$unmerged"
  tracked_changes="$(git diff HEAD --name-only -- . ":!${SYNC_TOOLS_DIR}" | sed '/^$/d' | sort -u | wc -l | tr -d ' ')"

  echo "You asked to abandon the sync that is currently unfinished in this project."
  echo ""
  echo "What this will DO:"
  echo "  1. Unstage everything the sync staged."
  echo "  2. Put ${tracked_changes} file(s) back exactly as they are in your last commit"
  echo "     (the sync changed them, so this undoes the sync's edits, including any"
  echo "     conflict fixes you already made in them)."
  echo "  3. Delete ${#added[@]} new file(s) that the sync added."
  if [ -n "$stash_ref" ]; then
    echo "  4. Bring back your own work that the sync saved aside earlier ($stash_ref),"
    echo "     then remove that saved copy."
  else
    echo "  4. (No saved work from the sync was found, so there is nothing to bring back.)"
  fi
  echo ""
  echo "What this will NOT touch:"
  echo "  - Your commits and history."
  echo "  - Files Git ignores, such as your real .env files."
  echo "  - The sync tools folder (${SYNC_TOOLS_DIR}), so the latest tools stay in place."
  echo ""
  echo "What you LOSE: the sync's partial result, and any edits you made on top of it"
  echo "in the files listed above. After this you can run the sync again from the start."
  if [ "${#added[@]}" -gt 0 ]; then
    echo ""
    echo "New files that will be deleted (first 20):"
    printf '  %s\n' "${added[@]:0:20}"
  fi
  echo ""
  printf 'To go ahead, type exactly "abandon" and press Enter (anything else cancels): '
  local answer=""
  read -r answer || answer=""
  if [ "$answer" != "abandon" ]; then
    echo "Cancelled. Nothing was changed."
    exit 1
  fi

  git reset -q
  git restore --source=HEAD --worktree -- . ":!${SYNC_TOOLS_DIR}"
  for f in "${added[@]}"; do
    rm -f -- "$f"
    rmdir -p --ignore-fail-on-non-empty -- "$(dirname -- "$f")" 2>/dev/null || true
  done
  echo ""
  echo "The unfinished sync was abandoned."
  if [ -n "$stash_ref" ]; then
    if git stash pop "$stash_ref"; then
      echo "Your saved work was brought back."
    else
      echo "WARNING: your saved work could not be brought back automatically." >&2
      echo "It is still safe in the stash ($stash_ref). Run 'git stash show -p $stash_ref' to look at it." >&2
      exit 1
    fi
  fi
  echo "You can now run the sync again."
  exit 0
}
