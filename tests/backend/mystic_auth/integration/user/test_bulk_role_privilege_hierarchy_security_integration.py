# Regression coverage for the two privilege-hierarchy bypasses fixed in
# privilege_hierarchy.py and bulk_role_routes.py: bulk_update_role now
# applies the same users:manage_privileged guard the single-item
# PATCH /{email}/role route already applied, and the guard itself now
# checks real PBAC privilege (holding system_superuser), not just the
# display-only role column. Reuses test_user_privilege_hierarchy_security_
# integration.py's helpers and fixtures.
import pytest

from backend.mystic_auth.authorization.policies.default_policies import (
    SELF_SERVICE_POLICY_NAME,
    SYSTEM_SUPERUSER_POLICY_NAME,
)
from backend.mystic_auth.authorization.repositories.policy_repository import (
    policy_repository,
)
from backend.mystic_auth.database.connection import database
from backend.mystic_auth.user.user_crud_collector import user_crud
from backend.mystic_auth.user.user_model import UserRole

from .user_test_accounts import (
    create_user_manager,
    create_user_with_extra_access,
    create_verified_user,
    unique_email,
)


@pytest.mark.asyncio
async def test_bulk_role_route_cannot_relabel_a_stronger_account_without_manage_privileged(
    client, created_emails
):
    """The bulk route must apply the same guard_privileged_target check the
    single-item PATCH /{email}/role route already applies. Before the fix,
    this call succeeds (200) and silently defeats every other route's
    protection of target_email from then on."""
    attacker_email = unique_email("attacker")
    target_email = unique_email("target-stronger")
    await create_user_with_extra_access(client, created_emails, target_email)
    await create_user_manager(client, created_emails, attacker_email)

    resp = await client.post(
        "/authorization/bulk/users/role",
        json={"items": [{"user_email": target_email, "role": "admin"}]},
    )
    assert resp.status_code == 200
    body = resp.json()
    statuses = {r["user_email"]: (r["status"], r["error"]) for r in body["results"]}
    assert statuses[target_email] == ("error", "INSUFFICIENT_PERMISSIONS"), (
        "bulk_update_role relabeled a stronger account without "
        "users:manage_privileged - this is the F-001 escalation's first step"
    )

    async with database.async_session() as session:
        user = await user_crud.get_by_email(target_email, session)
        assert user.role == UserRole.user


@pytest.mark.asyncio
async def test_bulk_role_relabel_then_takeover_is_fully_blocked_end_to_end(
    client, created_emails
):
    """Even if the bulk-role call above were (incorrectly) allowed through,
    the takeover step that follows it must independently fail. This is the
    full chain from 03-redteam/role-laundering-chain.md, asserted as a single
    test so a partial fix (guard added to bulk route, but with a logic bug)
    cannot pass silently."""
    attacker_email = unique_email("attacker")
    target_email = unique_email("target-stronger")
    await create_user_with_extra_access(client, created_emails, target_email)
    await create_user_manager(client, created_emails, attacker_email)

    await client.post(
        "/authorization/bulk/users/role",
        json={"items": [{"user_email": target_email, "role": "admin"}]},
    )

    takeover_resp = await client.put(
        f"/users/{target_email}", json={"name": "Pwned"}
    )
    assert takeover_resp.status_code == 403

    async with database.async_session() as session:
        user = await user_crud.get_by_email(target_email, session)
        assert user.name != "Pwned"
        assert user.role == UserRole.user, (
            "target's role label must be unchanged - if it was relabeled to "
            "by the bulk call, that is itself F-001's step 1 and this "
            "assertion is the signal, even if the edit below "
            "also correctly failed"
        )


@pytest.mark.asyncio
async def test_system_superuser_holder_with_non_admin_role_is_still_protected(
    client, created_emails
):
    """guard_privileged_target() must check real PBAC privilege (does the
    target hold a protected policy such as system_superuser), not only the
    display-only role column. A system_superuser holder whose role is
    anything other than "admin" - the normal shape for a seed-/CLI-created
    superuser - must be just as protected as one with role=admin. Before
    the fix, a bare users:update_any caller can edit this
    account with zero extra steps."""
    attacker_email = unique_email("attacker")
    target_email = unique_email("target-superuser-no-admin-role")
    await create_verified_user(
        client, created_emails, target_email,
        role=UserRole.user,
        policy_names=[SELF_SERVICE_POLICY_NAME, SYSTEM_SUPERUSER_POLICY_NAME],
    )
    await create_user_manager(client, created_emails, attacker_email)

    resp = await client.put(f"/users/{target_email}", json={"name": "Pwned"})
    assert resp.status_code == 403, (
        "a system_superuser-holding target with role != admin was not "
        "protected by guard_privileged_target - this is F-001's second, "
        "independent bypass path"
    )

    async with database.async_session() as session:
        user = await user_crud.get_by_email(target_email, session)
        assert user.name != "Pwned"


@pytest.mark.asyncio
async def test_self_grant_of_system_superuser_requires_manage_privileged(
    client, created_emails
):
    """Persistence step: granting system_superuser to one's own account (or
    any account) must require the caller to already hold an action that
    lets them grant it (assert_authorized_to_grant semantics) - a bare
    policy_management-less caller must not be able to self-grant their way
    to system_superuser as a durable fallback after the direct takeover
    above is blocked."""
    attacker_email = unique_email("attacker")
    await create_user_manager(client, created_emails, attacker_email)

    resp = await client.post(
        f"/authorization/users/{attacker_email}/policies",
        json={"policy_name": SYSTEM_SUPERUSER_POLICY_NAME},
    )
    assert resp.status_code == 403

    # The attacker (plain create_user_manager grants) legitimately cannot read
    # policy lists via the API either, so verify the rejected grant left no
    # trace directly against the repository instead.
    async with database.async_session() as session:
        held = await policy_repository.get_policies_for_user(attacker_email, session)
    assert SYSTEM_SUPERUSER_POLICY_NAME not in {p.name for p in held}
