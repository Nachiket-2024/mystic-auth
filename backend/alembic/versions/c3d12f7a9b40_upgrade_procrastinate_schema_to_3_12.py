"""upgrade the job queue schema to Procrastinate 3.12

Revision ID: c3d12f7a9b40
Revises: b45e11e00001
Create Date: 2026-12-14 00:00:00.000000

The baseline creates the job queue from whichever Procrastinate package is
installed, so a new database already has the 3.12 schema. A database created
under 3.11 and then moved onto the baseline keeps the 3.11 schema, and every
attempt to queue a job fails on it. This applies Procrastinate's own 3.12.00
scripts to such a database.

Each step is checked on its own, so a healthy database is left alone and a run
that stopped part way can simply be repeated. Both the "pre" and "post" scripts
run here because Alembic finishes before the backend and worker start.
"""
from collections.abc import Sequence
from importlib import resources

import sqlalchemy as sa
from sqlalchemy.util import await_only

from alembic import op

revision: str = "c3d12f7a9b40"
down_revision: str | Sequence[str] | None = "b45e11e00001"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

# Newest Procrastinate migration this revision applies.
PROCRASTINATE_SCHEMA_VERSION = "03.12.00"

_NEW_INDEX = "procrastinate_jobs_todo_doing_lock_idx_v1"
_OLD_INDEX = "procrastinate_jobs_id_lock_idx_v1"


def upgrade() -> None:
    new_index_is_valid = _index_is_valid(_NEW_INDEX)
    if new_index_is_valid and _index_is_valid(_OLD_INDEX) is None:
        return  # already on the 3.12 schema

    if not _exists("SELECT to_regtype('procrastinate_lock_mode')"):
        _run("01_pre", "02_pre")
    if not new_index_is_valid:
        # Procrastinate requires its index scripts to run outside a transaction.
        with op.get_context().autocommit_block():
            # A concurrent build that was interrupted leaves an invalid index behind.
            if new_index_is_valid is False:
                op.execute(f"DROP INDEX CONCURRENTLY {_NEW_INDEX}")
            _run("03_pre")
    _run("50_post")
    with op.get_context().autocommit_block():
        _run("51_post")


def downgrade() -> None:
    # The new column and functions cannot be removed without losing queued jobs'
    # lock modes. The baseline's downgrade drops the whole job queue anyway.
    pass


def _exists(query: str) -> bool:
    return op.get_bind().execute(sa.text(query)).scalar() is not None


def _index_is_valid(name: str) -> bool | None:
    """None when there is no such index."""
    query = sa.text("SELECT indisvalid FROM pg_index WHERE indexrelid = to_regclass(:name)")
    return op.get_bind().execute(query, {"name": name}).scalar()


def _run(*steps: str) -> None:
    migrations = resources.files("procrastinate").joinpath("sql/migrations")
    # Alembic's own asyncpg connection: a second one would wait on its locks, and
    # SQLAlchemy cannot prepare a script that holds several statements.
    connection = op.get_bind().connection.driver_connection
    assert connection is not None
    for step in steps:
        prefix = f"{PROCRASTINATE_SCHEMA_VERSION}_{step}_"
        script = next((f for f in migrations.iterdir() if f.name.startswith(prefix)), None)
        if script is None:
            raise RuntimeError(f"The installed procrastinate package has no {prefix}*.sql migration.")
        await_only(connection.execute(script.read_text(), timeout=300))
