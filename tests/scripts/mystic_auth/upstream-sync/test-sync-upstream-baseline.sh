# Sourced by test-sync-upstream.sh; not run on its own. Uses its helpers
# (install_script, pass, fail, BASE).

echo "=== Baseline: upstream rewrote a commit that a consumer had synced ==="
BL_SYNC="scripts/mystic_auth/upstream-sync/sync-upstream.sh"

cd "$BASE"
mkdir bl-upstream && cd bl-upstream
git init -q -b main
git config user.email up@test.com; git config user.name Upstream
mkdir -p mystic_auth
echo "v1" > mystic_auth/core.py
install_script "$BASE/bl-upstream"
git add -A && git commit -q -m "upstream 1"

cd "$BASE"
mkdir bl-consumer && cd bl-consumer
git init -q -b main
git config user.email me@test.com; git config user.name Consumer
cp -r ../bl-upstream/mystic_auth .
install_script "$BASE/bl-consumer"

# The recorded baseline is a commit no repository has.
BL_MISSING=1111111111111111111111111111111111111111
echo "$BL_MISSING" > .mystic-auth-sync-state
git add -A && git commit -q -m "Initial commit from template"
set +e
"./$BL_SYNC" "$BASE/bl-upstream" >"$BASE/bl-missing.log" 2>&1 </dev/null
BL_EXIT=$?
set -e
[ "$BL_EXIT" -eq 1 ] || { cat "$BASE/bl-missing.log"; fail "missing baseline: expected exit 1, got $BL_EXIT"; }
grep -q 'recorded sync baseline is not available' "$BASE/bl-missing.log" || fail "missing baseline: no explanation"
grep -q "git branch mystic-auth-baseline $BL_MISSING" "$BASE/bl-missing.log" || fail "missing baseline: no recovery command"
if grep -q 'Invalid revision range' "$BASE/bl-missing.log"; then fail "missing baseline: raw git error shown"; fi
[ -z "$(git status --porcelain)" ] || fail "missing baseline: the project was changed"
pass "missing baseline stops with recovery steps and changes nothing"

# Upstream amends the synced commit. A clone that still has it can continue.
cd "$BASE/bl-upstream"
echo "v2" > mystic_auth/core.py
git commit -q -am "upstream 2"
BL_OLD="$(git rev-parse HEAD)"
cd "$BASE/bl-consumer"
git fetch -q upstream
echo "v2" > mystic_auth/core.py
echo "$BL_OLD" > .mystic-auth-sync-state
git commit -q -am "synced upstream 2"
cd "$BASE/bl-upstream"
echo "v3" > mystic_auth/core.py
git commit -q -a --amend -m "upstream 2 amended"
cd "$BASE/bl-consumer"
set +e
yes | MYSTIC_AUTH_SYNC_COMMIT=0 "./$BL_SYNC" "$BASE/bl-upstream" >"$BASE/bl-rewritten.log" 2>&1
BL_EXIT=${PIPESTATUS[1]}
set -e
[ "$BL_EXIT" -eq 0 ] || { cat "$BASE/bl-rewritten.log"; fail "rewritten history: sync failed"; }
grep -q 'upstream rewrote its history' "$BASE/bl-rewritten.log" || fail "rewritten history: no notice"
[ "$(cat mystic_auth/core.py)" = "v3" ] || fail "rewritten history: the amended change was not applied"
pass "rewritten history syncs from a clone that has the baseline, with a notice"
