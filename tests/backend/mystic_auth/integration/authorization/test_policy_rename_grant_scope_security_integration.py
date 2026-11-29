# Regression coverage for update_policy()'s escalation guard now also
# triggering on a bare `name` change: a caller holding only
# policies:update (none of the target policy's own actions) must not be
# able to rename a non-baseline policy with no grant-scope check.
import pytest

from backend.mystic_auth.authorization.policies.default_policies import (
    SELF_SERVICE_POLICY_NAME,
)

from .authorization_test_accounts import (
    cleanup_test_policies,
    create_system_user,
    create_verified_user,
    unique_email,
    unique_policy_name,
)

__all__ = ["cleanup_test_policies"]


@pytest.mark.asyncio
async def test_policy_update_alone_cannot_rename_a_policy_whose_actions_it_does_not_hold(
    client, created_emails
):
    system_email = unique_email("system")
    await create_system_user(client, created_emails, system_email)

    target_name = unique_policy_name()
    create_resp = await client.post(
        "/authorization/policies",
        json={
            "name": target_name,
            "actions": ["projects:delete_any"],
            "resource_type": "projects",
        },
    )
    assert create_resp.status_code == 201

    update_only_policy_name = unique_policy_name()
    update_only_grant = await client.post(
        "/authorization/policies",
        json={
            "name": update_only_policy_name,
            "actions": ["policies:update"],
            "resource_type": "policies",
        },
    )
    assert update_only_grant.status_code == 201

    caller_email = unique_email("policy-update-only")
    # create_verified_user logs the shared client in as the new user, so do
    # the assignment while still authenticated as system, then switch.
    await create_verified_user(
        client, created_emails, caller_email,
        policy_names=[SELF_SERVICE_POLICY_NAME],
    )
    await client.post("/auth/login", json={"email": system_email, "password": "StrongPass123!"})
    assign_resp = await client.post(
        f"/authorization/users/{caller_email}/policies",
        json={"policy_name": update_only_policy_name},
    )
    assert assign_resp.status_code == 200

    await client.post("/auth/login", json={"email": caller_email, "password": "StrongPass123!"})

    new_name = unique_policy_name()
    rename_resp = await client.put(f"/authorization/policies/{target_name}", json={"name": new_name})
    assert rename_resp.status_code == 403, (
        "a caller holding only policies:update (none of the target "
        "policy's own actions) was able to rename it - this is F-002: "
        "update_policy's escalation guard doesn't trigger on a bare name "
        "change the way it does for actions/resource_type/conditions/"
        "is_active=False"
    )

    await client.post("/auth/login", json={"email": system_email, "password": "StrongPass123!"})
    get_resp = await client.get(f"/authorization/policies/{target_name}")
    assert get_resp.status_code == 200, "the policy must still be reachable under its original name"
