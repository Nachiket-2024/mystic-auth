"""The policies every new database starts with. Frozen: add a new migration to change them."""

import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

from alembic import op

# (name, resource_type, actions, description), in id order.
_POLICIES: tuple[tuple[str, str, tuple[str, ...], str], ...] = (
    (
        "self_service",
        "users",
        ("users:read_own", "users:update_own"),
        "Baseline access every account gets: read and update one's own user profile.",
    ),
    (
        "user_management",
        "users",
        ("users:list_all", "users:update_any", "users:deactivate_any", "users:assign_role"),
        "Manage other users' accounts: list, update, delete, assign non-system roles.",
    ),
    (
        "system_superuser",
        "*",
        (
            "users:assign_system_role", "policies:read", "policies:create", "policies:update",
            "policies:delete", "policies:assign", "policies:revoke", "security_audit:read",
            "users:delete_any", "users:reactivate", "rate_limits:read", "rate_limits:reset",
            "permissions:grant", "permissions:revoke", "permissions:read", "users:manage_privileged",
            "users:manage_passkeys", "users:list_all", "users:update_any", "users:deactivate_any",
            "users:assign_role",
        ),
        "The most sensitive actions: assigning the system role and managing the authorization system itself.",
    ),
    (
        "policy_management",
        "policies",
        (
            "policies:read", "policies:create", "policies:update", "policies:delete",
            "policies:assign", "policies:revoke",
        ),
        "Manage the policy system itself and grant/revoke policies on other users: list/create/edit/delete "
        "policy definitions, and assign or revoke them.",
    ),
    (
        "policy_maintainer",
        "policies",
        ("policies:read", "policies:update", "policies:revoke"),
        "Fix or lock down existing policies and their assignments (view, edit, revoke) without being able "
        "to create new policies, delete them, or assign new grants.",
    ),
    (
        "rate_limit_management",
        "rate_limits",
        ("rate_limits:read", "rate_limits:reset"),
        "View and reset rate-limit entries.",
    ),
    (
        "security_audit_access",
        "security_audit",
        ("security_audit:read",),
        "View the security audit log and dashboard login-trend data.",
    ),
    (
        "user_lifecycle",
        "users",
        ("users:delete_any", "users:reactivate"),
        "Hard-purge a deleted user, or reactivate a deactivated one.",
    ),
)


def seed_policies() -> None:
    policies = sa.table(
        "policies",
        sa.column("name", sa.String),
        sa.column("description", sa.String),
        sa.column("actions", postgresql.ARRAY(sa.String)),
        sa.column("resource_type", sa.String),
        sa.column("is_active", sa.Boolean),
        sa.column("created_by", sa.String),
    )
    # One insert per row keeps the ids in the order above. `conditions` is left
    # out so it is SQL NULL, not a JSON null.
    for name, resource_type, actions, description in _POLICIES:
        op.execute(
            policies.insert().values(
                name=name,
                description=description,
                actions=list(actions),
                resource_type=resource_type,
                is_active=True,
                created_by="system",
            )
        )
