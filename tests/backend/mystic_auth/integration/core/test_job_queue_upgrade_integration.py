# A database created while Procrastinate 3.11 was pinned keeps that schema until
# a migration upgrades it. It must end up identical to a new database and keep
# its queued jobs, also when an earlier attempt stopped part way.
import re
from importlib import resources

import pytest

from backend.mystic_auth.database.baseline_schema.job_queue import drop_job_queue_schema

from .test_migration_baseline_integration import _fingerprint, _migrated_database, _run


def _packaged_scripts(after: str, up_to: str) -> list[str]:
    migrations = resources.files("procrastinate").joinpath("sql/migrations")
    names = sorted(f.name for f in migrations.iterdir() if re.match(r"^\d{2}\.\d{2}\.\d{2}_.*\.sql$", f.name))
    return [migrations.joinpath(n).read_text() for n in names if after < n[: len(up_to)] <= up_to]


async def _drop_job_queue(conn) -> None:
    """Runs the baseline's own drop statements outside Alembic."""
    statements: list[str] = []
    with pytest.MonkeyPatch.context() as patch:
        patch.setattr(
            "backend.mystic_auth.database.baseline_schema.job_queue.op.execute",
            lambda statement: statements.append(str(statement)),
        )
        drop_job_queue_schema()
    for statement in statements:
        await conn.execute(statement)


async def _downgrade_to_3_11(conn) -> None:
    await _drop_job_queue(conn)
    for sql in _packaged_scripts("", "03.11.00"):
        await conn.execute(sql)
    await conn.execute(
        "INSERT INTO procrastinate_jobs (queue_name, task_name, args) VALUES ('default', 'queued_before', '{}')"
    )


async def _stop_after_pre_scripts(conn) -> None:
    """What a failed index build leaves: the first scripts applied and an invalid index."""
    for sql in _packaged_scripts("03.11.00", "03.12.00_03"):
        await conn.execute(sql)
    await conn.execute(
        "UPDATE pg_index SET indisvalid = false "
        "WHERE indexrelid = 'procrastinate_jobs_todo_doing_lock_idx_v1'::regclass"
    )


@pytest.mark.asyncio
@pytest.mark.parametrize("interrupted", [False, True], ids=["3.11", "interrupted"])
async def test_database_on_the_3_11_job_queue_is_upgraded_to_match_a_new_one(interrupted):
    async with _migrated_database() as (old_url, old), _migrated_database() as (new_url, new):
        await _downgrade_to_3_11(old)
        if interrupted:
            await _stop_after_pre_scripts(old)
        assert await _fingerprint(old) != await _fingerprint(new)

        await _run(old_url, "upgrade", "head")
        await _run(new_url, "upgrade", "head")

        assert await _fingerprint(old) == await _fingerprint(new)
        assert await old.fetchval(
            "SELECT count(*) FROM pg_index WHERE indrelid = 'procrastinate_jobs'::regclass AND NOT indisvalid"
        ) == 0
        row = await old.fetchrow(
            "SELECT status::text, lock_mode::text FROM procrastinate_jobs WHERE task_name = 'queued_before'"
        )
        assert tuple(row) == ("todo", "ordered")
