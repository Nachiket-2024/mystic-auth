# Two concurrent revokes of the last two superuser assignments must not both
# pass the lockout guard. The guard is pointed at a disposable policy so the
# real system_superuser rows are never touched.
import asyncio

import pytest

from backend.mystic_auth.api.pbac_routes.policies import policy_assignment_routes
from backend.mystic_auth.authorization.policies.default_policies import SELF_SERVICE_POLICY_NAME
from backend.mystic_auth.authorization.repositories.policy_repository import policy_repository
from backend.mystic_auth.database.connection import database

from .authorization_test_accounts import (
    cleanup_test_policies,
    create_system_user,
    create_verified_user,
    unique_email,
    unique_policy_name,
)

__all__ = ["cleanup_test_policies"]


@pytest.mark.asyncio
async def test_concurrent_removals_cannot_strip_every_holder(client, created_emails, mocker):
    policy_name = unique_policy_name()
    async with database.async_session() as session:
        policy = await policy_repository.create(
            {"name": policy_name, "actions": ["users:read_own"], "resource_type": "users", "conditions": None},
            session,
        )
    holders = [unique_email("holder"), unique_email("holder")]
    for email in holders:
        await create_verified_user(client, created_emails, email, [SELF_SERVICE_POLICY_NAME, policy_name])
    await create_system_user(client, created_emails, unique_email("system"))
    mocker.patch.object(policy_assignment_routes, "SYSTEM_SUPERUSER_POLICY_NAME", policy_name)

    # Hold each request just after its guard so the two overlap.
    original = policy_repository.remove_policy_from_user

    async def slow_remove(*args, **kwargs):
        await asyncio.sleep(0.5)
        return await original(*args, **kwargs)

    mocker.patch.object(policy_repository, "remove_policy_from_user", slow_remove)

    responses = await asyncio.gather(
        *(client.delete(f"/authorization/users/{email}/policies/{policy_name}") for email in holders)
    )

    assert sorted(r.status_code for r in responses) == [200, 409]
    async with database.async_session() as session:
        assert await policy_repository.count_assignments(policy.id, session) == 1
