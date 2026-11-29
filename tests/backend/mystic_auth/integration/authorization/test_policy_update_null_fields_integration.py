# In a policy update, null clears conditions (and description) but is rejected
# for fields that must always have a value.
import pytest

from backend.mystic_auth.authorization.repositories.policy_repository import policy_repository
from backend.mystic_auth.database.connection import database

from .authorization_test_accounts import (
    cleanup_test_policies,
    create_system_user,
    unique_email,
    unique_policy_name,
)

__all__ = ["cleanup_test_policies"]


async def _policy_as_superuser(client, created_emails) -> str:
    name = unique_policy_name()
    async with database.async_session() as session:
        await policy_repository.create(
            {"name": name, "actions": ["users:read_own"], "resource_type": "users",
             "conditions": {"self_only": True}},
            session,
        )
    await create_system_user(client, created_emails, unique_email("system"))
    return name


@pytest.mark.asyncio
async def test_null_conditions_removes_them(client, created_emails):
    name = await _policy_as_superuser(client, created_emails)

    response = await client.put(f"/authorization/policies/{name}", json={"conditions": None})

    assert response.status_code == 200, response.text
    assert response.json()["conditions"] is None


@pytest.mark.parametrize("field", ["name", "actions", "resource_type", "is_active"])
@pytest.mark.asyncio
async def test_null_for_a_required_field_is_a_422(client, created_emails, field):
    name = await _policy_as_superuser(client, created_emails)

    response = await client.put(f"/authorization/policies/{name}", json={field: None})

    assert response.status_code == 422, response.text
