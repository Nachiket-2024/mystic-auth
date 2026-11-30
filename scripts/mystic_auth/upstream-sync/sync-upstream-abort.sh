#!/usr/bin/env bash
# Sourced by sync-upstream.sh for --abort; not run on its own. Uses its
# SYNC_STATE_FILE, SYNC_TOOLS_DIR, SAVED_WORK_REF and index_has_staged_path.

# Prints the commit holding the work the pending sync set aside; returns 1 if
# there is none. The apply stage records it in SAVED_WORK_REF, which also keeps
# it after the stash entry is popped. A record made on another HEAD belongs to
# an earlier sync. Stashes are never picked by name: an old one would match.
pending_saved_work() {
  local saved
  saved="$(git rev-parse --verify -q "${SAVED_WORK_REF}^{commit}")" || return 1
  [ "$(git rev-parse "${saved}^1")" = "$(git rev-parse HEAD)" ] || return 1
  printf '%s' "$saved"
}

# Puts the saved work back after the sync's files are reverted. $1 is the saved
# commit; the other arguments are the paths the sync had changed. A file the
# sync did not touch that already differs from HEAD is newer than the saved
# copy, so it is kept. Returns 1 if an untracked file was kept that way and
# differs, so that the caller keeps the saved copy.
restore_saved_work() {
  local saved="$1" status path complete=0
  shift
  local -A reverted=()
  for path in "$@"; do reverted["$path"]=1; done

  while IFS= read -r -d '' status && IFS= read -r -d '' path; do
    case "$path" in "$SYNC_TOOLS_DIR"/*) continue ;; esac
    if [ -z "${reverted[$path]:-}" ] && ! git diff --quiet HEAD -- ":(literal)$path"; then
      continue
    fi
    if [ "$status" = "D" ]; then
      rm -f -- "$path"
    else
      git restore --source="$saved" --worktree -- ":(literal)$path"
    fi
  done < <(git diff --name-status --no-renames -z "${saved}^1" "$saved")

  # The third parent of a stash holds the untracked files, if there were any.
  git rev-parse --verify -q "${saved}^3" >/dev/null || return 0
  while IFS= read -r -d '' path; do
    case "$path" in "$SYNC_TOOLS_DIR"/*) continue ;; esac
    if [ ! -e "$path" ] && [ ! -L "$path" ]; then
      git restore --source="${saved}^3" --worktree -- ":(literal)$path"
    elif [ "$(git hash-object -- "$path")" != "$(git rev-parse "${saved}^3:${path}")" ]; then
      echo "Kept the current $path, which differs from the saved copy."
      complete=1
    fi
  done < <(git ls-tree -r --name-only -z "${saved}^3")
  return "$complete"
}

drop_stash_entry() {
  local ref sha
  while read -r ref sha; do
    if [ "$sha" = "$1" ]; then
      git stash drop -q "$ref"
      return 0
    fi
  done < <(git stash list --format='%gd %H')
}

# Abandon an unfinished sync. This is destructive, so it first explains in
# plain words exactly what it will do and what you lose, and only continues
# when the word "abandon" is typed. A piped "yes" is deliberately not enough.
abort_pending_sync() {
  local unmerged state_staged saved f
  unmerged="$(git ls-files -u | cut -f2- | sort -u)"
  state_staged=0
  if index_has_staged_path "$SYNC_STATE_FILE"; then
    state_staged=1
  fi
  saved="$(pending_saved_work || true)"

  # Only act on something that is recognisably a sync. Staged work of your own
  # is not a sync and is never touched here.
  if [ -z "$unmerged" ] && [ "$state_staged" -eq 0 ] \
    && { [ -z "$saved" ] || git diff --cached --quiet --ignore-submodules --; }; then
    echo "Nothing to abandon: no unfinished sync was found in this project."
    echo "(Anything you have staged yourself is not a sync, so it is left alone.)"
    exit 1
  fi

  # Only the paths the sync staged or left conflicted are reverted, so edits to
  # any other file stay as they are.
  local touched=() reverted=() added=()
  local -A seen=()
  while IFS= read -r -d '' f; do
    case "$f" in "$SYNC_TOOLS_DIR"/*) continue ;; esac
    [ -z "${seen[$f]:-}" ] || continue
    seen["$f"]=1
    touched+=("$f")
    if git cat-file -e "HEAD:${f}" 2>/dev/null; then
      reverted+=("$f")
    else
      added+=("$f")
    fi
  done < <(
    git diff --cached --name-only --no-renames -z
    git diff --name-only --diff-filter=U -z
  )

  echo "You asked to abandon the sync that is currently unfinished in this project."
  echo ""
  echo "What this will DO:"
  echo "  1. Unstage everything the sync staged."
  echo "  2. Put ${#reverted[@]} file(s) back as they are in your last commit"
  echo "     (the sync changed them, so this undoes the sync's edits, including any"
  echo "     conflict fixes you already made in them)."
  echo "  3. Delete ${#added[@]} new file(s) that the sync added."
  if [ -n "$saved" ]; then
    echo "  4. Bring back the uncommitted work this sync saved aside (${saved:0:12})."
  else
    echo "  4. (This sync has no record of saved work. No stash is touched; if you expected"
    echo "     your work back, look in 'git stash list'.)"
  fi
  echo ""
  echo "What this will NOT touch:"
  echo "  - Your commits and history."
  echo "  - Files the sync did not change, and any other stash."
  echo "  - Files Git ignores, such as your real .env files."
  echo "  - The sync tools folder (${SYNC_TOOLS_DIR}), so the latest tools stay in place."
  echo ""
  echo "What you LOSE: the sync's partial result, and any edits you made on top of it"
  echo "in the files listed above. After this you can run the sync again from the start."
  if [ "${#reverted[@]}" -gt 0 ]; then
    echo ""
    echo "Files that will be put back (first 20):"
    printf '  %s\n' "${reverted[@]:0:20}"
  fi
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
  # Additions go first: one may sit where a reverted file needs a directory.
  for f in "${added[@]}"; do
    rm -f -- "$f"
    rmdir -p --ignore-fail-on-non-empty -- "$(dirname -- "$f")" 2>/dev/null || true
  done
  for f in "${reverted[@]}"; do
    git restore --source=HEAD --worktree -- ":(literal)$f"
  done
  echo ""
  echo "The unfinished sync was abandoned."
  if [ -n "$saved" ]; then
    if restore_saved_work "$saved" "${touched[@]}"; then
      drop_stash_entry "$saved"
      git update-ref -d "$SAVED_WORK_REF"
      echo "Your saved work was brought back."
    else
      echo "The rest of your saved work was brought back. The saved copy is kept:"
      echo "  git show --stat ${SAVED_WORK_REF}^3"
    fi
  fi
  echo "You can now run the sync again."
  exit 0
}
