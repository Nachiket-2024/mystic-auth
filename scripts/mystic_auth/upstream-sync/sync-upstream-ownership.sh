#!/usr/bin/env bash
# Sourced by sync-upstream.sh before anything is applied; not run on its own.
# Stops the sync if upstream changed an app-owned path, and fills
# KEEP_LOCAL_PATHSPECS for the apply stage.

# A fork-owned path must never arrive from upstream. Shared files such as
# backend/app/main.py remain intentionally extend-in-place and are not in this
# list. Blocking here catches an accidental upstream edit before a merge can
# silently overwrite downstream product code.
#
# Reference tests that shipped in an older template may already live under
# tests/**/app/. If the same test path was present in the recorded upstream
# baseline (or in both trees during a first sync), an upstream fix to that
# inherited test is a legitimate template update. Three-way apply still
# exposes downstream customization as a conflict; newly added downstream
# tests remain blocked.
if [ -n "$LAST_SYNCED_SHA" ]; then
  OWNERSHIP_DIFF_BASE="$LAST_SYNCED_SHA"
else
  # Unrelated first-sync histories show consumer-only files as deletions on
  # the upstream side. They are not incoming changes and must not be reported
  # as ownership violations (especially when an app split was stashed).
  OWNERSHIP_DIFF_BASE="HEAD"
fi
APP_OWNED_PATH_CHANGES=()
# Seeded files upstream newly added that the project already has its own copy
# of: excluded from the patch (the project's copy stays), and reported below.
KEEP_LOCAL_PATHSPECS=()
KEEP_LOCAL_PATHS=()

# The CI split was introduced after some downstream projects already existed.
# Allow the three initial app CI entrypoints to be added once when neither the
# consumer's current tree nor its recorded sync baseline has them. After that
# first adoption, normal app-owned protection applies and upstream cannot edit
# them.
is_ci_app_bootstrap_path() {
  local path="$1"
  case "$path" in
    ci/app/backend.sh|ci/app/frontend.sh|ci/app/frontend-e2e.sh) ;;
    *) return 1 ;;
  esac

  if [ -n "$LAST_SYNCED_SHA" ]; then
    git cat-file -e "${LAST_SYNCED_SHA}:${path}" 2>/dev/null && return 1
  else
    git cat-file -e "HEAD:${path}" 2>/dev/null && return 1
  fi
  return 0
}

while IFS= read -r -d '' changed_path; do

  if [[ "$changed_path" == tests/*/app/* ]]; then
    if [ -n "$LAST_SYNCED_SHA" ]; then
      git cat-file -e "${LAST_SYNCED_SHA}:${changed_path}" 2>/dev/null &&
        git cat-file -e "upstream/${UPSTREAM_BRANCH}:${changed_path}" 2>/dev/null &&
        continue
      # Named template reference tests (they guard the app/mystic_auth
      # boundary) may be added once when the project has neither a baseline
      # copy nor its own file at that path. Any other new path under
      # tests/**/app/ stays blocked so an accidental upstream test cannot land.
      case "$changed_path" in
        tests/backend/app/test_app_extension_points_unit.py|tests/frontend/app/app_import_boundary.test.ts|tests/frontend/app/app_route_table.test.tsx|tests/frontend/app/legal/legal_policy_parity.test.ts)
          git cat-file -e "${LAST_SYNCED_SHA}:${changed_path}" 2>/dev/null ||
            git cat-file -e "HEAD:${changed_path}" 2>/dev/null ||
            continue
          ;;
      esac
    else
      git cat-file -e "HEAD:${changed_path}" 2>/dev/null &&
        git cat-file -e "upstream/${UPSTREAM_BRANCH}:${changed_path}" 2>/dev/null &&
        continue
    fi
  fi

  case "$changed_path" in
    backend/app/main.py|backend/app/sdk.py|frontend/src/app/App.tsx|frontend/src/app/sdk.ts)
      continue
      ;;
    backend/app/app_sdk.py|backend/app/models.py|frontend/src/app/app_sdk.ts|frontend/src/app/main.tsx|frontend/src/app/theme.ts|\
    agent-prompts/app/README.md|docker/app/*/README.md|local-scripts/app/README.md|scripts/app/README.md|docs/app/README.md|screenshots/app/README.md|\
    env/app/.env*.example|frontend/src/app/legal/*|frontend/src/app/status_pages/*|scripts/app/env-tools/*.example)
      # Files the template seeds once and later fixes (a docstring, a README
      # correction, a bootstrap import, an env example line, a status page
      # fix). Once the file is in the recorded baseline, take upstream's edit
      # through the normal three-way apply: an untouched copy updates cleanly,
      # a customized copy surfaces as a real conflict instead of being
      # overwritten. The agent then decides per conflict (take a needed fix,
      # keep a customization). Without a baseline (first sync) keep them under
      # the normal app-ownership guard.
      if [ -n "$LAST_SYNCED_SHA" ] \
        && git cat-file -e "${LAST_SYNCED_SHA}:${changed_path}" 2>/dev/null \
        && git cat-file -e "upstream/${UPSTREAM_BRANCH}:${changed_path}" 2>/dev/null; then
        continue
      fi
      # backend/app/models.py was seeded upstream after some projects already
      # had their own. When it is newly added (not in the baseline): if the
      # project has no such file, adding it overwrites nothing; if it already
      # has its own copy, keep it and leave the upstream seed out of the
      # patch. Any other new path under an app folder stays blocked.
      if [ "$changed_path" = "backend/app/models.py" ] \
        && [ -n "$LAST_SYNCED_SHA" ] \
        && ! git cat-file -e "${LAST_SYNCED_SHA}:${changed_path}" 2>/dev/null; then
        if ! git cat-file -e "HEAD:${changed_path}" 2>/dev/null; then
          continue
        fi
        KEEP_LOCAL_PATHSPECS+=(":!${changed_path}")
        KEEP_LOCAL_PATHS+=("$changed_path")
        continue
      fi
      APP_OWNED_PATH_CHANGES+=("$changed_path")
      ;;
    ci/app/*)
      is_ci_app_bootstrap_path "$changed_path" || APP_OWNED_PATH_CHANGES+=("$changed_path")
      ;;
    backend/app/*|frontend/src/app/*|tests/*/app/*|docs/app/*|screenshots/app/*|scripts/app/*|agent-prompts/app/*|local-scripts/app/*|docker/app/*|env/app/*|makefiles/app/*)
      APP_OWNED_PATH_CHANGES+=("$changed_path")
      ;;
  esac
done < <(git diff --name-only -z --diff-filter=ACMR "$OWNERSHIP_DIFF_BASE" "upstream/${UPSTREAM_BRANCH}")
if [ "${#APP_OWNED_PATH_CHANGES[@]}" -gt 0 ]; then
  echo "ERROR: upstream attempted to change downstream-owned paths:" >&2
  printf '  %q\n' "${APP_OWNED_PATH_CHANGES[@]}" >&2
  echo "Resolve the ownership violation upstream before syncing; this script will not apply it." >&2
  if [ -z "$LAST_SYNCED_SHA" ]; then
    echo "No sync baseline is recorded yet, so your own edits can look like upstream changes." >&2
    echo "See 'Record your starting point' in docs/mystic_auth/template-usage/syncing-upstream/README.md." >&2
  fi
  exit 1
fi
if [ "${#KEEP_LOCAL_PATHS[@]}" -gt 0 ]; then
  echo "Keeping the project's own copy of newly seeded upstream file(s) (not applied):"
  printf '  %s\n' "${KEEP_LOCAL_PATHS[@]}"
  echo "Compare them with upstream/${UPSTREAM_BRANCH} yourself if you want any new starter content."
fi
