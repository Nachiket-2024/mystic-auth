# A repeated item must not trip uq_user_permission and fail the whole bulk grant.
import pytest

from backend.mystic_auth.authorization.policies.default_policies import (
    SELF_SERVICE_POLICY_NAME,
)

from .authorization_test_accounts import (
    PASSWORD,
    create_system_user,
    create_verified_user,
    unique_email,
)


@pytest.mark.asyncio
async def test_duplicate_item_in_one_batch_does_not_fail_the_other_items(client, created_emails):
    system_email = unique_email("system")
    target_a = unique_email("bulk-dup-a")
    target_b = unique_email("bulk-dup-b")
    await create_verified_user(client, created_emails, target_a, [SELF_SERVICE_POLICY_NAME])
    await create_verified_user(client, created_emails, target_b, [SELF_SERVICE_POLICY_NAME])
    await create_system_user(client, created_emails, system_email)
    await client.post("/auth/login", json={"email": system_email, "password": PASSWORD})

    grant = {"action": "users:list_all", "resource_type": "users"}
    resp = await client.post(
        "/authorization/bulk/permissions/assign",
        json={"items": [
            {"user_email": target_a, **grant},
            {"user_email": target_a, **grant},
            {"user_email": target_b, **grant},
        ]},
    )

    assert resp.status_code == 200
    assert [r["status"] for r in resp.json()["results"]] == ["success", "already_held", "success"]
