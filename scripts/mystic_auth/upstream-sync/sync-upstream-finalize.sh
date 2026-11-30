complete_sync_tree "$UPSTREAM_SHA"

# A clean merge/apply says nothing about whether two migrations now share a
# parent, so check separately regardless of conflict status. `-f` + explicit
# `bash` invocation, not `-x` + direct execution: a missing executable bit
# must fail loud here, not silently skip the check.
ALEMBIC_OK=1
ALEMBIC_LOG=""
if [ -f "$REPO_ROOT/scripts/mystic_auth/upstream-sync/check-alembic-heads.sh" ]; then
  if ! ALEMBIC_LOG="$(bash "$REPO_ROOT/scripts/mystic_auth/upstream-sync/check-alembic-heads.sh" 2>&1)"; then
    ALEMBIC_OK=0
  fi
fi

# Record the upstream commit this sync brought us to, regardless of which
# path ran or whether it ended clean or conflicted -- resolving a conflict
# by hand still means "we've now incorporated upstream up to this SHA".
record_sync_baseline "$UPSTREAM_SHA"

if [ "$CONFLICT" -eq 1 ]; then
  echo ""
  echo "Conflicts staged above -- resolve them in your working tree, then:"
  echo "  git add <resolved files>"
  echo "  git commit -m \"Sync upstream template updates (mystic-auth@${UPSTREAM_SHA_SHORT})\""
  echo "(${SYNC_STATE_FILE} is already staged with the new upstream commit -- nothing to do for it.)"
  if [ "$ALEMBIC_OK" -eq 0 ]; then
    echo ""
    echo "Also, once the above is resolved, check the migration history:"
    echo "$ALEMBIC_LOG"
  fi
  exit 1
fi

if [ "$ALEMBIC_OK" -eq 0 ]; then
  echo ""
  echo "$ALEMBIC_LOG"
  echo ""
  echo "Not committing -- fix the migration history above first, then:"
  echo "  git add backend/alembic/versions/"
  echo "  git commit -m \"Sync upstream template updates (mystic-auth@${UPSTREAM_SHA_SHORT})\""
  echo "(${SYNC_STATE_FILE} and everything else from the sync are already staged -- nothing else to do for them.)"
  exit 1
fi

if [ "$COMMIT_SYNC" -eq 1 ]; then
  git commit -m "Sync upstream template updates (mystic-auth@${UPSTREAM_SHA_SHORT})"
  RESULT_LINE="Synced and committed as a single commit (mystic-auth@${UPSTREAM_SHA_SHORT}). Your history stays yours; no upstream commits were imported."
else
  RESULT_LINE="Synced to mystic-auth@${UPSTREAM_SHA_SHORT}. The result is staged and NOTHING was committed, so you can review it first."
fi

# Starting the new code migrates the database, so say so before the rebuild step.
MIGRATION_NOTE=""
case $'\n'"$EXPECTED_FILES" in
  *$'\n'backend/alembic/*)
    MIGRATION_NOTE="NOTE: this sync changes database migrations. Before starting the stack against a
database that holds data, read docs/mystic_auth/deployment/database-migrations.md,
and docs/mystic_auth/database/migration-baseline.md if older migrations were removed."
    ;;
esac

cat <<EOF

${RESULT_LINE}
${MIGRATION_NOTE}

What to do next:
  1. Look at what changed:      git diff --cached --stat
  2. Run the full checks (rebuild and rerun the test suite). A sync can change
     behavior underneath you even when every file merged automatically:

  BACKEND_BUILD_TARGET=test docker compose -f docker/mystic_auth/compose/docker-compose.dev.yml -f docker/app/compose/docker-compose.dev.yml --env-file env/mystic_auth/.env.dev --env-file env/app/.env.dev up -d --build
  scripts/mystic_auth/docker/dev/backend-exec.sh sh -c 'export DATABASE_URL=\$(sed -n s/^DATABASE_URL=//p env/mystic_auth/.env.dev); python -m pytest tests/backend/mystic_auth/unit tests/backend/mystic_auth/integration tests/backend/mystic_auth/security'
  # BACKEND_BUILD_TARGET=test adds pytest to the backend image; see
  # docs/mystic_auth/docker/dev-workflow.md#running-pytest-in-the-backend-container
  # frontend: see docs/mystic_auth/testing/overview.md for the equivalent commands
  # scripts/mystic_auth/docker/dev/backend-exec.sh wraps the two Windows/Git Bash and native-Linux
  # workarounds documented in
  # docs/mystic_auth/docker/dev-workflow.md#running-a-one-off-command-inside-a-container
  # -- safe to use on every platform.

EOF
if [ "$COMMIT_SYNC" -ne 1 ]; then
  cat <<EOF
  3. When you are happy, commit it yourself:
       git commit -m "Sync upstream template updates (mystic-auth@${UPSTREAM_SHA_SHORT})"
     If you want to throw the sync away instead, run:
       scripts/mystic_auth/upstream-sync/sync-upstream.sh --abort
EOF
fi
