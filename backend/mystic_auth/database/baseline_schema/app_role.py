"""The least-privilege database role the running app connects as.

Migrations run as the owner (DATABASE_URL); the app and worker connect as this
role (APP_DATABASE_URL), which cannot change the schema or rewrite history.
Its password comes from APP_DB_PASSWORD and is never stored in this file.
"""

import os

from alembic import op

APP_ROLE = "mystic_auth_app"

# Taken back after the blanket grant. Audit logs and policy history are
# append-only, and only a migration may move the Alembic version marker.
_REVOKES = (
    ("UPDATE, DELETE", "security_audit_log"),
    ("UPDATE, DELETE", "authorization_audit_log"),
    ("UPDATE, DELETE", "policy_history"),
    ("INSERT, UPDATE, DELETE", "alembic_version"),
)


def create_app_role() -> None:
    """Creates the role if needed and grants it access. Run after all tables exist."""
    password = os.environ.get("APP_DB_PASSWORD")
    if not password:
        raise RuntimeError(
            "APP_DB_PASSWORD must be set in the environment to run this migration "
            f"(it sets the password of the least-privilege '{APP_ROLE}' Postgres role)."
        )

    # A role belongs to the whole Postgres cluster, so it may already exist.
    # The only value put into this SQL is the APP_ROLE constant.
    # format(), not an f-string: Bandit warns about its own marker on an f-string.
    role_lookup = "SELECT FROM pg_roles WHERE rolname = '{}'".format(APP_ROLE)  # noqa: UP032  # nosec B608
    op.execute(
        f"""
        DO $$
        BEGIN
            IF NOT EXISTS ({role_lookup}) THEN
                CREATE ROLE {APP_ROLE} LOGIN;
            END IF;
        END
        $$
        """
    )
    # ALTER ROLE does not accept a bind parameter, so the password is embedded as
    # a SQL string literal with single quotes doubled.
    escaped_password = password.replace("'", "''")
    op.execute(f"ALTER ROLE {APP_ROLE} WITH PASSWORD '{escaped_password}'")
    _on_current_database(f"GRANT CONNECT ON DATABASE %I TO {APP_ROLE}")

    op.execute(f"GRANT USAGE ON SCHEMA public TO {APP_ROLE}")
    op.execute(f"GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO {APP_ROLE}")
    op.execute(f"GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO {APP_ROLE}")
    # Tables from later migrations get the same access without their own grant.
    op.execute(
        f"ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO {APP_ROLE}"
    )
    op.execute(f"ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO {APP_ROLE}")

    for privileges, table in _REVOKES:
        op.execute(f"REVOKE {privileges} ON {table} FROM {APP_ROLE}")


def drop_app_role() -> None:
    op.execute(
        f"ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE SELECT, INSERT, UPDATE, DELETE ON TABLES FROM {APP_ROLE}"
    )
    op.execute(f"ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE USAGE, SELECT ON SEQUENCES FROM {APP_ROLE}")  # nosec B608
    op.execute(f"REVOKE ALL ON ALL TABLES IN SCHEMA public FROM {APP_ROLE}")
    op.execute(f"REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM {APP_ROLE}")
    op.execute(f"REVOKE USAGE ON SCHEMA public FROM {APP_ROLE}")
    _on_current_database(f"REVOKE CONNECT ON DATABASE %I FROM {APP_ROLE}")
    # Another database in the cluster may still grant the role access. Keep it
    # then: this database holds no grant for it, and upgrade reuses it.
    op.execute(
        f"""
        DO $$
        BEGIN
            BEGIN
                DROP ROLE IF EXISTS {APP_ROLE};
            EXCEPTION WHEN dependent_objects_still_exist THEN
                RAISE NOTICE 'role {APP_ROLE} kept: other databases still grant it privileges';
            END;
        END
        $$
        """
    )


def _on_current_database(statement: str) -> None:
    op.execute(f"DO $$ BEGIN EXECUTE format('{statement}', current_database()); END $$")
