"""Procrastinate's own queue tables, types and functions, from the installed package."""

from importlib import resources

import sqlalchemy as sa
from sqlalchemy.util import await_only

from alembic import op


def create_job_queue_schema() -> None:
    schema_sql = resources.files("procrastinate").joinpath("sql/schema.sql").read_text()
    # The script holds many statements, which SQLAlchemy's asyncpg dialect refuses
    # to prepare, so it goes to Alembic's own asyncpg connection. That keeps it in
    # the migration's transaction: a failed first run leaves nothing behind.
    connection = op.get_bind().connection.driver_connection
    if connection is None:
        raise RuntimeError("Creating the job queue schema needs a live database connection.")
    await_only(connection.execute(schema_sql, timeout=300))


def drop_job_queue_schema() -> None:
    # Routine and type names change between Procrastinate releases, so they are
    # found in the catalog instead of being listed here.
    op.execute(
        sa.text(
            """
            DO $$
            DECLARE
                r record;
            BEGIN
                FOR r IN
                    SELECT p.oid::regprocedure AS signature, p.prokind
                    FROM pg_proc p
                    JOIN pg_namespace n ON n.oid = p.pronamespace
                    WHERE n.nspname = 'public' AND p.proname LIKE 'procrastinate\\_%'
                LOOP
                    EXECUTE format(
                        'DROP %s IF EXISTS %s CASCADE',
                        CASE r.prokind WHEN 'p' THEN 'PROCEDURE' ELSE 'FUNCTION' END,
                        r.signature
                    );
                END LOOP;
            END $$
            """
        )
    )
    for table in ("events", "periodic_defers", "jobs", "workers"):
        op.execute(f"DROP TABLE IF EXISTS procrastinate_{table} CASCADE")
    op.execute(
        sa.text(
            """
            DO $$
            DECLARE
                r record;
            BEGIN
                FOR r IN
                    SELECT t.oid::regtype AS type_name
                    FROM pg_type t
                    JOIN pg_namespace n ON n.oid = t.typnamespace
                    WHERE n.nspname = 'public'
                      AND t.typname LIKE 'procrastinate\\_%'
                      AND t.typtype IN ('e', 'c')
                      AND (t.typrelid = 0
                           OR (SELECT c.relkind FROM pg_class c WHERE c.oid = t.typrelid) = 'c')
                LOOP
                    EXECUTE format('DROP TYPE IF EXISTS %s CASCADE', r.type_name);
                END LOOP;
            END $$
            """
        )
    )
