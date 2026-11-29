# A user email typed with different casing in the URL names the same account,
# so the per-user inspection routes must show that account's data.
import pytest

from backend.mystic_auth.authorization.policies.default_policies import SELF_SERVICE_POLICY_NAME
from backend.mystic_auth.authorization.repositories.authorization_audit_log_repository import (
    authorization_audit_log_repository,
)
from backend.mystic_auth.database.connection import database

from .authorization_test_accounts import create_system_user, create_verified_user, unique_email


@pytest.mark.asyncio
async def test_inspection_routes_ignore_email_casing(client, created_emails):
    target = unique_email("casing")
    await create_verified_user(client, created_emails, target, [SELF_SERVICE_POLICY_NAME])
    await create_system_user(client, created_emails, unique_email("system"))
    shouted = target.upper()

    policies = await client.get(f"/authorization/users/{shouted}/policies")
    assert [p["name"] for p in policies.json()["policies"]] == [SELF_SERVICE_POLICY_NAME]
    assert policies.json()["user_email"] == target

    grants = await client.get(f"/authorization/users/{shouted}/permissions")
    assert grants.json()["user_email"] == target

    check = await client.post(
        f"/authorization/users/{shouted}/authorization-check",
        json={"action": "users:read_own", "resource_type": "users"},
    )
    assert check.json()["authorized"] is True
    assert check.json()["user_email"] == target

    # Written directly: real decisions reach this table through the worker queue.
    async with database.async_session() as session:
        await authorization_audit_log_repository.create_entry(
            {"user_email": target, "action": "users:read_own", "resource_type": "users", "allowed": True},
            session,
        )
    history = await client.get(f"/authorization/audit-log/users/{shouted}")
    assert history.json() and all(entry["user_email"] == target for entry in history.json())

    bulk = await client.post(
        "/authorization/bulk/policies/assign",
        json={"items": [{"user_email": shouted, "policy_name": SELF_SERVICE_POLICY_NAME}]},
    )
    assert bulk.json()["results"][0]["status"] == "already_held"
