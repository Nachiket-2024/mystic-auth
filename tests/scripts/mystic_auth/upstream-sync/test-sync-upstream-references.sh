# Sourced by test-sync-upstream.sh; not run on its own.
echo "=== Ownership guard: named template reference tests are added once ==="
REFERENCE_TESTS=(
  tests/backend/app/test_app_extension_points_unit.py
  tests/frontend/app/app_import_boundary.test.ts
  tests/frontend/app/app_route_table.test.tsx
  tests/frontend/app/legal/legal_policy_parity.test.ts
)
cd "$BASE"
mkdir ref-upstream && cd ref-upstream
git init -q -b main
git config user.email up@test.com; git config user.name Upstream
mkdir -p mystic_auth
echo "core v1" > mystic_auth/core.py
git add -A && git commit -q -m "ref-upstream base"
cd "$BASE"
for name in ref-consumer ref-own-consumer; do
  git clone -q ref-upstream "$name"
  cd "$name"
  git remote remove origin
  git config user.email me@test.com; git config user.name Consumer
  install_script "$BASE/$name"
  git rev-parse HEAD > .mystic-auth-sync-state
  git add -A && git commit -q -m "Add sync script"
  cd "$BASE"
done
mkdir -p ref-own-consumer/tests/frontend/app
echo "my own route test" > ref-own-consumer/tests/frontend/app/app_route_table.test.tsx
git -C ref-own-consumer add -A && git -C ref-own-consumer commit -q -m "consumer: own route test"
cd "$BASE/ref-upstream"
for file in "${REFERENCE_TESTS[@]}"; do
  mkdir -p "$(dirname "$file")"
  echo "template $file" > "$file"
done
git add -A && git commit -q -m "upstream: add reference tests"

cd "$BASE/ref-consumer"
set +e
yes | ./scripts/mystic_auth/upstream-sync/sync-upstream.sh "$BASE/ref-upstream" >/tmp/own-sync-ref.log 2>&1
REF_EXIT=${PIPESTATUS[1]}
set -e
[ "$REF_EXIT" -eq 0 ] || fail "reference tests: sync was blocked: $(tail -8 /tmp/own-sync-ref.log)"
for file in "${REFERENCE_TESTS[@]}"; do
  [ "$(cat "$file")" = "template $file" ] || fail "reference tests: $file was not added"
done
pass "reference tests: a project without them receives all of them"

cd "$BASE/ref-own-consumer"
set +e
yes | ./scripts/mystic_auth/upstream-sync/sync-upstream.sh "$BASE/ref-upstream" >/tmp/own-sync-ref-own.log 2>&1
REF_OWN_EXIT=${PIPESTATUS[1]}
set -e
[ "$REF_OWN_EXIT" -ne 0 ] || fail "reference tests: the project's own file at that path was not protected"
grep -q 'tests/frontend/app/app_route_table.test.tsx' /tmp/own-sync-ref-own.log \
  || fail "reference tests: did not name the project's own file"
[ "$(cat tests/frontend/app/app_route_table.test.tsx)" = "my own route test" ] \
  || fail "reference tests: the project's own file was overwritten"
[ -z "$(git diff --cached --name-only)" ] || fail "reference tests: something got staged despite the violation"
pass "reference tests: a project's own file at that path still blocks the sync"

echo "=== Ownership guard: every template test under tests/*/app/ can reach older projects ==="
# A new template file there is blocked in every project unless the guard names
# it. Only meaningful in the template itself: projects add their own app tests.
ORIGIN_URL="$(git -C "$REPO_ROOT" remote get-url origin 2>/dev/null || true)"
if [[ ! "$ORIGIN_URL" =~ [:/]Nachiket-2024/mystic-auth(\.git)?/?$ ]] || [ -f "$REPO_ROOT/.mystic-auth-sync-state" ]; then
  echo "SKIP: reference test coverage is checked only in the MysticAuth repository"
else
  # Already in the 24 November 2026 release, so synced projects have them in
  # their baseline. Never add a new file here: name it in the guard instead.
  SHIPPED_EARLIER="
tests/backend/app/__init__.py
tests/backend/app/test_app_sdk_module_identity.py
tests/backend/app/test_core_settings.py
tests/backend/app/test_main_global_exception_handler_unit.py
tests/backend/app/test_main_lifecycle_unit.py
tests/backend/app/test_settings.py
tests/frontend/app/app_routing.test.tsx
tests/frontend/app/e2e/landing/landing_page_browser.spec.ts
tests/frontend/app/e2e/legal/legal_pages_browser.spec.ts
tests/frontend/app/e2e/status_pages/status_pages_browser.spec.ts
tests/frontend/app/legal/legal_pages.test.tsx
tests/frontend/app/status_pages/status_pages.test.tsx
tests/scripts/app/__init__.py
"
  UNLISTED=""
  while IFS= read -r file; do
    grep -qxF "$file" <<<"$SHIPPED_EARLIER" && continue
    grep -qE "(^|[[:space:]|])${file//./\\.}[|)]" "$REAL_SCRIPT_DIR/sync-upstream-ownership.sh" && continue
    UNLISTED+=" $file"
  done < <(git -C "$REPO_ROOT" ls-files --cached --others --exclude-standard -- 'tests/*/app/*')
  [ -z "$UNLISTED" ] || fail "new template test(s) the sync guard would block; add to its reference test list:$UNLISTED"
  pass "reference tests: every template app test is named by the guard or shipped earlier"
fi
