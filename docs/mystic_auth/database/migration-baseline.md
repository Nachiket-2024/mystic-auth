# Migration Baseline
---

*New to a term here? See the [Infrastructure Glossary](../glossary/infrastructure.md).*

The migration history starts at one revision, `b45e11e00001` ([`b45e11e00001_baseline.py`](../../../backend/alembic/versions/b45e11e00001_baseline.py)). Every later change is its own revision on top of it.

| Your situation | What to do |
|---|---|
| New database | Nothing. `alembic upgrade head` runs the baseline. |
| Database already at `b45e11e00001`, or at a later revision created on top of it | Nothing extra. The usual `alembic upgrade head` applies what is newer. |
| `alembic upgrade head` says `Can't locate revision identified by '...'` for one of the older revisions | [Move the database](#moving-an-existing-database). |
| Your project added its own migrations before the baseline | [Finish them on your old code](#projects-with-their-own-migrations), reconnect them, then [move each database](#moving-an-existing-database). Do this **even if you see no error**. |

---

## What the baseline builds
---

The revision calls small modules in `backend/mystic_auth/database/baseline_schema/`:

| Module | Builds |
|---|---|
| `account_tables.py`, `authorization_tables.py` | All tables and indexes |
| `job_queue.py` | Procrastinate's queue tables, types and functions, from the installed package |
| `app_role.py` | The `mystic_auth_app` role, its grants, and the revokes that make audit logs and policy history append-only and `alembic_version` read-only |
| `seed_policies.py` | The eight starting policies |

**Do not edit these once a database has run them.** Alembic never runs a revision twice, so an edit would reach new databases only. Add a new migration instead.

---

## Moving an existing database
---

Your data stays where it is. `alembic stamp` changes only the one row in which Alembic records the database's revision. It does **not** check the schema, so the comparison in step 4 is what proves the database is ready.

```mermaid
flowchart TD
    Old["Old code: upgrade to its newest revision"] --> Backup["Back up and check the backup"]
    Backup --> Stop["Stop the app and worker, get the new code"]
    Stop --> Compare{"Matches a new database?"}
    Compare -- "no" --> Fix["Fix the differences, compare again"]
    Fix --> Compare
    Compare -- "yes" --> Stamp["alembic stamp --purge"]
    Stamp --> Start["upgrade head, check, start"]
```

Run the commands from the repository root. They use this shortcut for the dev stack. For another mode, change the Compose file name and the env file suffix (for example `docker-compose.prod.yml` and `.env.prod`).

```bash
DC="docker compose -f docker/mystic_auth/compose/docker-compose.dev.yml -f docker/app/compose/docker-compose.dev.yml --env-file env/mystic_auth/.env.dev --env-file env/app/.env.dev"
```

**1. Finish the old migrations.** While still on your **old** code, run `$DC run --rm alembic`. The last old revision of this template is `a1f4c7e2d9b6`. A checkout whose newest one is `b7d4e1a9c2f6` is also fine; step 5 adds what it lacks. If your project has its own migrations, its own newest revision is the one to reach.

**2. Back up, and check the backup.** Use the [backup scripts and restore drill](../deployment/database-backups.md). Do not continue without a backup you have restored successfully.

**3. Stop what writes to the database, then get the new code.**

```bash
$DC stop backend procrastinate_worker
# update your checkout now (see Syncing Upstream), then:
$DC build alembic
$DC up -d postgres
```

**4. Compare with a new database.** This builds an empty reference database next to yours, then prints both with [`schema-fingerprint.sql`](../../../scripts/mystic_auth/db/migration-baseline/schema-fingerprint.sql). The script only reads. It lists columns, constraints, indexes, triggers, functions, types, sequences, the app role's access and the seeded policies.

```bash
FP=scripts/mystic_auth/db/migration-baseline/schema-fingerprint.sql

$DC exec -T postgres sh -c 'createdb -U "$POSTGRES_USER" migration_reference'
$DC run --rm alembic sh -c 'DATABASE_URL="${DATABASE_URL%/*}/migration_reference" alembic upgrade head'

$DC exec -T postgres sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -At -v ON_ERROR_STOP=1' < $FP > fingerprint-yours.txt
$DC exec -T postgres sh -c 'psql -U "$POSTGRES_USER" -d migration_reference -At -v ON_ERROR_STOP=1' < $FP > fingerprint-new.txt
diff fingerprint-yours.txt fingerprint-new.txt
```

The second command assumes `DATABASE_URL` ends in the database name, with no `?options` after it.

Lines marked `<` are only in your database, and lines marked `>` only in the new one.

| Difference | Meaning |
|---|---|
| Procrastinate lines, such as a missing `lock_mode` column, type, function or index | Expected if the database was last migrated with Procrastinate 3.11. The `upgrade head` in step 6 adds them ([`c3d12f7a9b40`](../../../backend/alembic/versions/c3d12f7a9b40_upgrade_procrastinate_schema_to_3_12.py)). |
| `system-policy system_superuser ... description=` | Expected. Step 5 updates the text. |
| `system-policy ...` where **you** edited a seeded policy | Expected. Your edit is kept. |
| `system_superuser` lacks `users:list_all`, `users:update_any`, `users:deactivate_any`, `users:assign_role` | Expected from `b7d4e1a9c2f6`. Step 5 adds them. |
| Tables or other objects your project added by hand | Yours. Make sure a migration of your own creates them, or new installs will not have them. |
| **Anything else**, such as a missing column, index, grant, trigger or function | **Stop. Do not stamp.** Fix it, or go back to step 1. |

An extra `grant` line on an audit log, `policy_history` or `alembic_version` means the app role can rewrite history. Treat it as a real problem.

**5. Apply the seed changes.** Both statements are safe to run twice. The second leaves a description you edited yourself unchanged.

```bash
$DC exec -T postgres sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -v ON_ERROR_STOP=1' <<'SQL'
UPDATE policies
SET actions = actions || ARRAY(
    SELECT a FROM unnest(ARRAY['users:list_all','users:update_any','users:deactivate_any','users:assign_role']::varchar[])
        WITH ORDINALITY AS needed(a, n)
    WHERE NOT a = ANY(policies.actions) ORDER BY n)
WHERE name = 'system_superuser';

UPDATE policies
SET description = 'The most sensitive actions: assigning the system role and managing the authorization system itself.'
WHERE name = 'system_superuser'
  AND description = 'The most sensitive actions: assigning the system role, promoting to admin, and managing the authorization system itself.';
SQL
```

If step 4 showed missing actions, clear the cached authorization decisions after starting the app: see [Invalidating the authorization cache](../deployment/database-migrations.md#invalidating-the-authorization-cache-after-an-out-of-band-write) and use `--all-policies`.

**6. Stamp, check and start.**

```bash
$DC run --rm alembic alembic stamp --purge b45e11e00001
$DC run --rm alembic                 # upgrade head: applies anything newer than the baseline
$DC run --rm alembic alembic check   # must say: No new upgrade operations detected.
$DC exec -T postgres sh -c 'dropdb -U "$POSTGRES_USER" migration_reference'
rm fingerprint-yours.txt fingerprint-new.txt
$DC up -d --build
```

`--purge` is required. Without it, `stamp` fails with the same `Can't locate revision` error, because it first tries to read the old revision.

Then sign in and check that the app works.

### If something goes wrong

- **Before the stamp**, nothing has changed except the two step 5 statements. Your old code still runs.
- **After the stamp**, to return to the old code, check that code out and run `$DC run --rm alembic alembic stamp --purge <old revision>`. If any newer migration ran, restore the backup instead.

---

## Projects with their own migrations
---

> **No error does not mean the database is ready.** Once your files are reconnected, a database stamped with one of **your** revision IDs looks newer than the baseline. Alembic reports no error and never runs the template changes that database missed.

**Before you get the new code**, do [step 1](#moving-an-existing-database) on every database, so each one has run all the old template migrations and yours. Then back it up (step 2). If you already synced, run step 1 from a checkout of the commit before the sync.

Reconnecting is done once in your repository, before moving any of your databases.

Your first migration points (`down_revision`) at a template revision that no longer exists, so Alembic cannot build the history.

1. After syncing, make sure the old template files are gone from `backend/alembic/versions/` and that **your own** files are still there.
2. In each of **your** migrations whose `down_revision` names a removed template revision, change it to `"b45e11e00001"`. In a merge migration, `down_revision` is a pair: replace only the removed entry, and if both entries become `"b45e11e00001"`, keep a single one.
3. Run `scripts/mystic_auth/upstream-sync/check-alembic-heads.sh`. It names every revision that is still missing. Once none are, if it reports two heads, add a merge migration with `scripts/mystic_auth/upstream-sync/check-alembic-heads.sh --write-merge` (or `alembic merge heads` with the stack up).
4. Run `alembic upgrade head` on an **empty** database, then `alembic check`. A migration of yours that assumed a half-built template schema will fail here, before it can affect real data.

Then follow [Moving an existing database](#moving-an-existing-database) for every database, including one that raises no error, with two changes:

- In step 6, stamp the newest revision **whose changes the database already has**, not always the baseline. If it had all your migrations, that is the newest of your own migrations from before the sync, not a merge migration added afterwards, which would mark newer template migrations as already run. Stamping `b45e11e00001` would make `upgrade head` run your migrations a second time.
- In step 4, the reference database includes your migrations, so their tables should match too.

---

## Tests
---

- `tests/backend/mystic_auth/integration/core/test_migration_baseline_integration.py`: the seeded policies, the app role's access, the adoption path above on a database with data, and that the comparison script notices a missing grant.
- `tests/backend/mystic_auth/integration/core/test_migration_round_trip_integration.py`: upgrade, full downgrade and upgrade again.
- `tests/backend/mystic_auth/integration/core/test_job_queue_upgrade_integration.py`: a database on the Procrastinate 3.11 schema, including a half-finished upgrade, ends up matching a new one.
- `tests/backend/mystic_auth/unit/procrastinate_tasks/test_procrastinate_schema_migrations_unit.py`: fails when a newer Procrastinate release needs its own migration.
