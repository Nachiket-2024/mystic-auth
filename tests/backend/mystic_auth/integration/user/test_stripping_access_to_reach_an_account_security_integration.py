# Account protection depends on what the target holds, so removing that access
# first must not be a way around it: every route that takes access away requires
# the caller to cover it (the grant guard), including its scope.
import uuid

import pytest

from backend.mystic_auth.authorization.repositories.policy_repository import policy_repository
from backend.mystic_auth.database.connection import database

from .user_test_accounts import (
    assign_policies,
    create_user_manager,
    create_verified_user,
    grant_direct,
    unique_email,
)

_ACTION, _RESOURCE = "projects:archive", "projects"
_REVOKER_GRANTS = (
    ("policies:revoke", "policies"), ("policies:update", "policies"), ("policies:delete", "policies"),
    ("policies:read", "policies"),
    ("permissions:revoke", "permissions"), ("permissions:grant", "permissions"),
)


async def _create_policy(name: str, actions: list[str], is_active: bool = True) -> None:
    async with database.async_session() as session:
        await policy_repository.create(
            {"name": name, "actions": actions, "resource_type": _RESOURCE, "is_active": is_active}, session
        )


async def _delete_policy(name: str) -> None:
    async with database.async_session() as session:
        policy = await policy_repository.get_by_name(name, session)
        if policy:
            await policy_repository.delete(policy, session)


async def _attacker_with_every_removal_route(client, created_emails) -> str:
    """A user manager that may call every route that takes access away."""
    email = unique_email("revoker")
    await create_user_manager(client, created_emails, email)
    for action, resource_type in _REVOKER_GRANTS:
        await grant_direct(email, action, resource_type)
    return email


async def _assert_still_protected(client, target: str) -> None:
    resp = await client.put(f"/users/{target}", json={"name": "Pwned"})
    assert resp.status_code == 403
    assert resp.json()["code"] == "INSUFFICIENT_PERMISSIONS"


@pytest.mark.asyncio
async def test_no_removal_route_strips_access_the_caller_does_not_hold(client, created_emails):
    policy = f"extra-{uuid.uuid4().hex}"
    await _create_policy(policy, [_ACTION, "projects:view"])
    try:
        target = unique_email("target")
        await create_verified_user(client, created_emails, target)
        await grant_direct(target, _ACTION, _RESOURCE)
        await assign_policies(target, [policy])
        await _attacker_with_every_removal_route(client, created_emails)
        await _assert_still_protected(client, target)
        base = "/authorization"

        single = [
            await client.delete(f"{base}/users/{target}/permissions/{_ACTION}?resource_type={_RESOURCE}"),
            await client.delete(f"{base}/users/{target}/policies/{policy}"),
            await client.post(f"{base}/users/{target}/policies/{policy}/revoke-action", json={"action": _ACTION}),
            await client.put(f"{base}/policies/{policy}", json={"is_active": False}),
            await client.put(f"{base}/policies/{policy}", json={"actions": ["projects:view"]}),
        ]
        for resp in single:
            assert resp.status_code == 403, (resp.request.url, resp.text)
            assert resp.json()["code"] == "CANNOT_GRANT_UNHELD_ACTION"

        history = await client.get(f"{base}/policies/{policy}/history")
        assert history.status_code == 200, history.text
        entry = history.json()[0]["id"]
        rollback = await client.post(f"{base}/policies/{policy}/history/{entry}/rollback")
        assert rollback.status_code == 403, rollback.text
        assert rollback.json()["code"] == "CANNOT_GRANT_UNHELD_ACTION"

        bulk = [
            await client.post(f"{base}/bulk/permissions/remove", json={"items": [
                # Extra `conditions` must not narrow what the removal is checked against.
                {"user_email": target, "action": _ACTION, "resource_type": _RESOURCE,
                 "conditions": {"network": {"allowed_ips": ["127.0.0.0/8"]}}},
            ]}),
            await client.post(f"{base}/bulk/policies/remove", json={"items": [
                {"user_email": target, "policy_name": policy},
            ]}),
        ]
        for resp in bulk:
            assert resp.status_code == 200, resp.text
            assert resp.json()["success_count"] == 0, resp.json()

        async with database.async_session() as session:
            held = await policy_repository.get_active_policies_for_user(target, session)
            assert policy in {p.name for p in held}
            assert set((await policy_repository.get_by_name(policy, session)).actions) == {_ACTION, "projects:view"}
        await _assert_still_protected(client, target)
    finally:
        await _delete_policy(policy)


@pytest.mark.asyncio
async def test_an_inactive_policy_cannot_be_deleted_by_a_caller_who_does_not_hold_it(client, created_emails):
    policy = f"inactive-{uuid.uuid4().hex}"
    await _create_policy(policy, [_ACTION], is_active=False)
    try:
        await _attacker_with_every_removal_route(client, created_emails)

        resp = await client.delete(f"/authorization/policies/{policy}")

        assert resp.status_code == 403
        assert resp.json()["code"] == "CANNOT_GRANT_UNHELD_ACTION"
    finally:
        await _delete_policy(policy)


@pytest.mark.asyncio
async def test_a_narrower_scope_does_not_allow_removing_a_wider_grant(client, created_emails):
    """The caller holds the same action, but only from certain addresses, and the
    request comes from one of them."""
    target = unique_email("target-wide")
    await create_verified_user(client, created_emails, target)
    await grant_direct(target, _ACTION, _RESOURCE)
    attacker = await _attacker_with_every_removal_route(client, created_emails)
    await grant_direct(attacker, _ACTION, _RESOURCE, conditions={"network": {"allowed_ips": ["127.0.0.0/8"]}})

    single = await client.delete(f"/authorization/users/{target}/permissions/{_ACTION}?resource_type={_RESOURCE}")
    bulk = await client.post("/authorization/bulk/permissions/remove", json={"items": [
        {"user_email": target, "action": _ACTION, "resource_type": _RESOURCE,
         "conditions": {"network": {"allowed_ips": ["127.0.0.0/8"]}}},
    ]})

    # This code proves the caller's own grant matched and only its scope was too narrow.
    assert single.status_code == 403
    assert single.json()["code"] == "CANNOT_GRANT_BROADER_CONDITIONS"
    assert bulk.json()["success_count"] == 0
    await _assert_still_protected(client, target)
