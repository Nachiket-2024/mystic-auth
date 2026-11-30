# The single baseline migration must build what the app relies on beyond its
# models (seeded policies, the app role's limited access, the job queue), and the
# documented way to move an older database onto it must keep that database's data
# (docs/mystic_auth/database/migration-baseline.md).
import asyncio
import uuid
from contextlib import asynccontextmanager
from pathlib import Path

import asyncpg
import pytest
from sqlalchemy.engine import make_url

from backend.mystic_auth.authorization.permissions import Permission
from backend.mystic_auth.core.settings import settings

from .test_migration_round_trip_integration import _alembic

BASELINE = "b45e11e00001"
FINGERPRINT_SQL = (
    Path(__file__).resolve().parents[5] / "scripts" / "mystic_auth" / "db" / "migration-baseline" / "schema-fingerprint.sql"
)
SEEDED_POLICIES = [
    "self_service", "user_management", "system_superuser", "policy_management",
    "policy_maintainer", "rate_limit_management", "security_audit_access", "user_lifecycle",
]


@asynccontextmanager
async def _migrated_database():
    """A database of its own at the baseline, dropped afterwards. Yields (alembic url, connection).

    Not `head`: later migrations, such as a downstream project's own, would add to what these tests check."""
    base = make_url(settings.DATABASE_URL)
    name = f"migration_baseline_{uuid.uuid4().hex[:8]}"
    admin = await asyncpg.connect(base.set(drivername="postgresql").render_as_string(hide_password=False))
    try:
        await admin.execute(f'CREATE DATABASE "{name}"')
        try:
            url = base.set(database=name).render_as_string(hide_password=False)
            await _run(url, "upgrade", BASELINE)
            conn = await asyncpg.connect(
                base.set(drivername="postgresql", database=name).render_as_string(hide_password=False)
            )
            try:
                yield url, conn
            finally:
                await conn.close()
        finally:
            await admin.execute(f'DROP DATABASE IF EXISTS "{name}" WITH (FORCE)')
    finally:
        await admin.close()


async def _run(url: str, *args: str) -> str:
    result = await asyncio.to_thread(_alembic, url, *args)
    assert result.returncode == 0, f"alembic {' '.join(args)} failed:\n{result.stderr[-2000:]}"
    return result.stdout + result.stderr


async def _fingerprint(conn) -> list[str]:
    return [row["line"] for row in await conn.fetch(FINGERPRINT_SQL.read_text())]


@pytest.mark.asyncio
async def test_baseline_seeds_the_starting_policies():
    async with _migrated_database() as (_, conn):
        rows = await conn.fetch("SELECT * FROM policies ORDER BY id")
        assert [row["name"] for row in rows] == SEEDED_POLICIES
        assert all(row["is_active"] and row["created_by"] == "system" for row in rows)
        # SQL NULL, not a JSON null, which condition evaluation would treat differently.
        assert await conn.fetchval("SELECT count(*) FROM policies WHERE conditions IS NOT NULL") == 0

        known = {permission.value for permission in Permission}
        for row in rows:
            assert set(row["actions"]) <= known, row["name"]
            if row["resource_type"] != "*":
                assert {a.split(":")[0] for a in row["actions"]} == {row["resource_type"]}, row["name"]

        actions = {row["name"]: set(row["actions"]) for row in rows}
        assert actions["user_management"] <= actions["system_superuser"]
        assert not [row["name"] for row in rows if "admin" in row["description"].lower()]


@pytest.mark.asyncio
async def test_baseline_limits_the_app_role():
    async with _migrated_database() as (_, conn):

        async def allowed(table: str) -> set[str]:
            return {
                privilege
                for privilege in ("SELECT", "INSERT", "UPDATE", "DELETE", "TRUNCATE")
                if await conn.fetchval("SELECT has_table_privilege('mystic_auth_app', $1, $2)", table, privilege)
            }

        for table in ("security_audit_log", "authorization_audit_log", "policy_history"):
            assert await allowed(table) == {"SELECT", "INSERT"}, table
        assert await allowed("alembic_version") == {"SELECT"}
        for table in ("users", "user_sessions", "policies", "procrastinate_jobs"):
            assert await allowed(table) == {"SELECT", "INSERT", "UPDATE", "DELETE"}, table
        assert not await conn.fetchval("SELECT has_schema_privilege('mystic_auth_app', 'public', 'CREATE')")

        # A later migration's table gets ordinary access without its own grant.
        await conn.execute("CREATE TABLE added_later (id serial PRIMARY KEY)")
        assert await allowed("added_later") == {"SELECT", "INSERT", "UPDATE", "DELETE"}


@pytest.mark.asyncio
async def test_database_on_a_removed_revision_is_adopted_by_stamping_without_losing_data():
    async with _migrated_database() as (url, conn):
        await conn.execute(
            "INSERT INTO users (name, email, is_verified, is_active) VALUES ('Kept', 'kept@example.test', true, true)"
        )
        await conn.execute(
            "INSERT INTO procrastinate_jobs (queue_name, task_name, args) VALUES ('default', 'waiting', '{}')"
        )
        # What a database from the earlier chain looks like to Alembic.
        await conn.execute("UPDATE alembic_version SET version_num = 'a1f4c7e2d9b6'")

        for args in (("upgrade", "head"), ("stamp", BASELINE)):
            result = await asyncio.to_thread(_alembic, url, *args)
            assert result.returncode != 0
            assert "Can't locate revision" in result.stderr

        await _run(url, "stamp", "--purge", BASELINE)
        await _run(url, "upgrade", "head")
        await _run(url, "check")

        assert await conn.fetchval("SELECT count(*) FROM users WHERE email = 'kept@example.test'") == 1
        assert await conn.fetchval("SELECT count(*) FROM procrastinate_jobs WHERE task_name = 'waiting'") == 1
        # Later migrations may add policies, but the seeded ones must survive exactly once.
        names = [row["name"] for row in await conn.fetch("SELECT name FROM policies")]
        assert [names.count(name) for name in SEEDED_POLICIES] == [1] * len(SEEDED_POLICIES)


@pytest.mark.asyncio
async def test_schema_fingerprint_is_stable_and_notices_drift():
    async with _migrated_database() as (_, first), _migrated_database() as (_, second):
        baseline = await _fingerprint(first)
        assert baseline == await _fingerprint(second)
        for prefix in ("column ", "constraint ", "index ", "trigger ", "function ", "enum ", "sequence ",
                       "grant ", "default-grant ", "app-role ", "system-policy "):
            assert any(line.startswith(prefix) for line in baseline), prefix

        # Each of these passes `alembic check`, so only the fingerprint catches it.
        await second.execute("GRANT UPDATE ON security_audit_log TO mystic_auth_app")
        await second.execute("ALTER TABLE passkey_credentials ALTER COLUMN sign_count DROP DEFAULT")
        await second.execute("UPDATE policies SET actions = actions[2:] WHERE name = 'user_management'")
        drifted = await _fingerprint(second)

        assert "grant security_audit_log mystic_auth_app UPDATE" in set(drifted) - set(baseline)
        changed = "\n".join(set(baseline) - set(drifted))
        assert "passkey_credentials.sign_count" in changed
        assert "system-policy user_management" in changed
