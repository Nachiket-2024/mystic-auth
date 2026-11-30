# Database Restore and Recovery
---

*New to a term here? See the [Infrastructure Glossary](../glossary/infrastructure.md).*

---

## Restoring into a new server
---

A database dump does not contain database roles. On a new Postgres volume, create
the app's role before restoring the app database. Otherwise every grant to it
fails. A restored database is already at its current schema, so Alembic will not
create the role later.

Start only `postgres`, then run this once, with the same `-f` and `--env-file`
flags as the stack. This example is for the dev stack. The password is read from
`APP_DB_PASSWORD` inside the container:

```bash
docker compose \
  -f docker/mystic_auth/compose/docker-compose.dev.yml \
  -f docker/app/compose/docker-compose.dev.yml \
  --env-file env/mystic_auth/.env.dev \
  --env-file env/app/.env.dev \
  exec -T postgres sh -c 'psql -v ON_ERROR_STOP=1 -v pw="$APP_DB_PASSWORD" -v db="$POSTGRES_DB" -U "$POSTGRES_USER" -d "$POSTGRES_DB"' <<'SQL'
CREATE ROLE mystic_auth_app LOGIN PASSWORD :'pw';
GRANT CONNECT ON DATABASE :"db" TO mystic_auth_app;
SQL
```

Restoring over an existing stack does not need this, because the role is already there.

---

## After a restore
---

Restart `backend` and `procrastinate_worker` after `database-restore.sh` finishes
(`docker compose ... restart backend procrastinate_worker`, with the same `-f` and
`--env-file` flags as the stack). Their pooled connections still hold query plans for
the replaced tables, so the first requests on them can fail. Signup answers with its
usual generic message even then, so a quick signup test does not show the problem.

---

## Restore drill
---

A backup nobody has tried to restore is a hope, not a guarantee.
`scripts/mystic_auth/db/database-restore/database-restore-drill.sh` proves both
backed-up databases actually restore: it dumps the configured application
database and `bugsink`, encrypts and authenticates each dump, then restores
each into a disposable scratch database on the same Postgres server. It checks
that the application schema and `users` table exist, compares public table
names and row counts for populated databases, then drops the scratch
databases. The development stack does not start Bugsink, so its separate
database is empty there; the drill verifies that an empty Bugsink dump
restores as empty. A populated deployment Bugsink database follows the same
table and row-count checks as the application database.
Concurrent drills do not collide, and cleanup never drops a pre-existing
database.

```mermaid
%%{init: {"themeVariables": {"lineColor": "#334155"}} }%%
flowchart TD
    Dump["pg_dump app and<br/>Bugsink databases"]
    Scratch["Restore into a disposable<br/>scratch database<br/>(same Postgres server)"]
    Smoke["Verify HMAC, schema,<br/>table names, and row counts"]
    Pass{"All checks pass?"}
    Drop["Drop the scratch database"]
    Fail["Exit non-zero<br/>(dump/restore/schema/row-count mismatch)"]

    Dump --> Scratch --> Smoke --> Pass
    Pass -- "yes" --> Drop
    Pass -- "no" --> Fail

    classDef decision fill:#eff6ff,stroke:#3b82f6,color:#1e3a8a
    classDef caution fill:#fef9c3,stroke:#ca8a04,color:#713f12
    classDef terminal fill:#dcfce7,stroke:#16a34a,color:#14532d
    class Pass decision
    class Fail caution
    class Drop terminal
    linkStyle default stroke:#334155,stroke-width:2px
```

Neither real database is overwritten by the drill. It proves both backups
restore without risking the data they protect.

The drill reads both `POSTGRES_DB` and `POSTGRES_USER` from the selected
environment (or the corresponding exported variables). Keep those values
aligned with the database container; the scripts intentionally do not assume
the role is named `postgres`.

```bash
# Prove the dev stack's own database is restorable
scripts/mystic_auth/db/database-restore/database-restore-drill.sh

# Same, against a production-shaped stack
scripts/mystic_auth/db/database-restore/database-restore-drill.sh docker-compose.local-prod-ngrok.yml
```

Exits non-zero on any failure (dump, HMAC, restore, missing schema, or table
parity), so a broken backup path fails loudly here instead of only
being discovered mid-incident. `tests/scripts/mystic_auth/db/test-restore-drill.sh`
runs this as a regression test in CI's `browser-e2e` Chromium desktop job,
against both databases in the dev stack, on every push. It verifies the
application restore, accepts an empty dev Bugsink database, and checks that
both scratch databases are removed after the drill exits.

Both scripts write custom-format dumps by redirecting `pg_dump` stdout. Do
not use `pg_dump --file=-`: the bundled client can create an empty file
instead of writing the dump to stdout.

---
