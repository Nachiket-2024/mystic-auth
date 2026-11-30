#!/usr/bin/env bash
# Sourced by test-sync-upstream-safety.sh: runs the recovery commands the sync
# prints, so the advice itself is tested and not only its wording.

# Run inside the silent-apply consumer; $1 is the sync's output log.
check_silent_apply_recovery() {
  local recover record
  recover="$(grep -E '^  git restore --source=' "$1" | sed 's|path/to/the/file|mystic_auth/core.py|')"
  record="$(grep -E -- '--finish=[0-9a-f]{40}$' "$1")" || fail "silent-apply guard: no step to finish the sync"
  git update-index --chmod=-x scripts/mystic_auth/upstream-sync/check-alembic-heads.sh
  eval "$recover" && eval "$record"
  [ "$(cat .mystic-auth-sync-state)" = "$(git -C "$BASE/shim-upstream" rev-parse HEAD)" ] || fail "silent-apply guard: recovery did not record the new baseline"
  git ls-files -s -- scripts/mystic_auth/upstream-sync/check-alembic-heads.sh | grep -q '^100755' || fail "silent-apply guard: finishing did not restore the executable bit"
  pass "silent-apply guard: the printed recovery steps record the baseline and restore executable bits"
  printf 'abandon\n' | ./scripts/mystic_auth/upstream-sync/sync-upstream.sh --abort >/dev/null || fail "silent-apply guard: --abort refused the recovered sync"
  [ "$(cat mystic_auth/core.py)" = "core v1" ] || fail "silent-apply guard: --abort did not undo the recovered sync"
  pass "silent-apply guard: --abort works once the baseline is recorded"
}

# Run inside the relocated-file consumer; $1 is the sync's output log.
check_relocated_file_recovery() {
  eval "$(grep -E '^  git diff --binary ' "$1")" >/dev/null 2>&1 || fail "relocated-file guard: the printed workaround failed"
  [ "$(cat mystic_auth/core.py)" = "core v2" ] || fail "relocated-file guard: workaround did not apply the other changes"
  [ "$(cat README.md)" = "my project readme" ] || fail "relocated-file guard: workaround overwrote the project's README"
  [ "$(cat old-location/compose.yml)" = "compose v1 -- my own tweak" ] || fail "relocated-file guard: workaround touched the failed file"
  if grep -q 'patch failed' <<<"$(grep -E '^  git diff --binary ' "$1")"; then fail "relocated-file guard: git's error text was read as a path"; fi
  pass "relocated-file guard: the printed command applies the rest and keeps the project's README"
}
