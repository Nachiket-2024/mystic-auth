"""baseline

Revision ID: b45e11e00001
Revises:
Create Date: 2026-11-27 00:00:00.000000

The starting point of the migration history: all tables, the Procrastinate job
queue, the least-privilege app role and the default policies. Every later change
gets its own revision on top of this one.

A database created by the earlier migration chain already has all of this and is
moved over with `alembic stamp`, never by running this revision. See
docs/mystic_auth/database/migration-baseline.md.
"""
from collections.abc import Sequence

from alembic import op
from mystic_auth.database.baseline_schema.account_tables import create_account_tables
from mystic_auth.database.baseline_schema.app_role import create_app_role, drop_app_role
from mystic_auth.database.baseline_schema.authorization_tables import create_authorization_tables
from mystic_auth.database.baseline_schema.job_queue import create_job_queue_schema, drop_job_queue_schema
from mystic_auth.database.baseline_schema.seed_policies import seed_policies

revision: str = "b45e11e00001"
down_revision: str | Sequence[str] | None = None
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

# Newest Procrastinate schema migration included here. A newer release needs its
# own revision that sets this name too (see the baseline doc).
PROCRASTINATE_SCHEMA_VERSION = "03.12.00"

# Children before the tables they reference.
_TABLES = (
    "user_sessions", "passkey_challenges", "passkey_credentials", "user_permissions", "user_policies",
    "users", "policies", "policy_history", "authorization_audit_log", "security_audit_log",
    "consumed_refresh_tokens", "token_revocation_versions", "account_lifecycle_outbox",
)


def upgrade() -> None:
    create_account_tables()
    create_authorization_tables()
    create_job_queue_schema()
    # After every table, so its grants cover all of them.
    create_app_role()
    seed_policies()


def downgrade() -> None:
    drop_job_queue_schema()
    drop_app_role()
    for table in _TABLES:
        op.drop_table(table)
    op.execute("DROP TYPE IF EXISTS userrole")
