# End-to-end coverage for management-side PUT /users/{email} and PATCH
# /users/{email}/role (user_management_update_routes.py), against the real
# ASGI app, real PostgreSQL, and real Valkey (see conftest.py), including
# the system-user and self-role-change guards no management capability can
# bypass. GET /users/ listing/filtering/sorting coverage lives in
# test_user_management_listing_integration.py, split out once this file passed
# the repo's file-length guideline; see test_user_list_and_update_integration.py
# for the base authorization-gate and role-as-metadata PBAC coverage.
import pytest

from backend.mystic_auth.database.connection import database
from backend.mystic_auth.user.user_crud_collector import user_crud
from backend.mystic_auth.user.user_model import UserRole

from .user_test_accounts import (
    PASSWORD,
    create_manager_with_manage_privileged,
    create_system_user,
    create_user_manager,
    create_user_with_extra_access,
    create_verified_user,
    unique_email,
)


@pytest.mark.asyncio
async def test_management_can_update_a_regular_user(client, created_emails):
    manager_email = unique_email("manager")
    target_email = unique_email("target")

    # Create the target first, in its own session, so logging in as the manager
    # afterward doesn't affect it.
    await create_verified_user(client, created_emails, target_email)
    await create_user_manager(client, created_emails, manager_email)

    resp = await client.put(f"/users/{target_email}", json={"name": "Renamed By Manager"})
    assert resp.status_code == 200
    assert resp.json()["name"] == "Renamed By Manager"


@pytest.mark.asyncio
async def test_management_cannot_modify_system_user(client, created_emails):
    # Regression test: update_any_user used to lack the system-user guard
    # that delete/role-update already had, so a manager could edit the
    # system account. This guard is a
    # target-resource invariant, not a PBAC decision; see
    # user_management_update_routes.py's UserRole import note.
    manager_email = unique_email("manager")
    system_email = unique_email("system")
    await create_system_user(client, created_emails, system_email)
    await create_user_manager(client, created_emails, manager_email)

    resp = await client.put(f"/users/{system_email}", json={"name": "Taken Over"})
    assert resp.status_code == 403

    # The system account still signs in with its own password.
    login_resp = await client.post(
        "/auth/login", json={"email": system_email, "password": PASSWORD}
    )
    assert login_resp.status_code == 200


@pytest.mark.asyncio
async def test_management_cannot_delete_system_user(client, created_emails):
    manager_email = unique_email("manager")
    system_email = unique_email("system")
    await create_system_user(client, created_emails, system_email)
    await create_user_manager(client, created_emails, manager_email)

    resp = await client.delete(f"/users/{system_email}")
    assert resp.status_code == 403


@pytest.mark.asyncio
async def test_management_cannot_change_system_user_role(client, created_emails):
    manager_email = unique_email("manager")
    system_email = unique_email("system")
    await create_system_user(client, created_emails, system_email)
    await create_user_manager(client, created_emails, manager_email)

    resp = await client.patch(f"/users/{system_email}/role", json={"role": "user"})
    assert resp.status_code == 403


@pytest.mark.asyncio
async def test_management_cannot_assign_system_role_to_another_user(client, created_emails):
    manager_email = unique_email("manager")
    target_email = unique_email("target")
    await create_verified_user(client, created_emails, target_email)
    await create_user_manager(client, created_emails, manager_email)

    resp = await client.patch(f"/users/{target_email}/role", json={"role": "system"})
    assert resp.status_code == 403


@pytest.mark.asyncio
async def test_management_cannot_change_own_role(client, created_emails):
    # Regression test: users:assign_role alone used to let its holder
    # relabel *themselves*, not just other users - harmless today since
    # UserRole is display-only everywhere in this codebase (confirmed by
    # test_management_can_promote_but_not_demote_without_manage_privileged
    # above having no other effect), but a future `if role == "admin"`
    # shortcut anywhere downstream would turn a self-relabel into a real
    # privilege escalation with no PBAC guard watching it. Self-role-changes
    # are blocked outright, independent of which role is requested.
    manager_email = unique_email("manager")
    await create_user_manager(client, created_emails, manager_email)

    resp = await client.patch(f"/users/{manager_email}/role", json={"role": "admin"})
    assert resp.status_code == 403
    assert resp.json()["code"] == "CANNOT_CHANGE_OWN_ROLE"

    async with database.async_session() as session:
        user = await user_crud.get_by_email(manager_email, session)
        assert user.role == UserRole.user  # unchanged


@pytest.mark.asyncio
async def test_role_label_can_be_set_and_removed_again_without_manage_privileged(client, created_emails):
    # The label grants nothing, so it protects nothing either.
    manager_email = unique_email("manager")
    target_email = unique_email("target")
    await create_verified_user(client, created_emails, target_email)
    await create_user_manager(client, created_emails, manager_email)

    for role in (UserRole.admin, UserRole.user):
        resp = await client.patch(f"/users/{target_email}/role", json={"role": role.value})
        assert resp.status_code == 200
        async with database.async_session() as session:
            assert (await user_crud.get_by_email(target_email, session)).role == role


@pytest.mark.asyncio
async def test_manage_privileged_holder_can_change_a_stronger_accounts_role(client, created_emails):
    actor_email = unique_email("manager-with-manage-privileged")
    target_email = unique_email("target")
    await create_user_with_extra_access(client, created_emails, target_email)
    await create_manager_with_manage_privileged(client, created_emails, actor_email)

    resp = await client.patch(f"/users/{target_email}/role", json={"role": "admin"})
    assert resp.status_code == 200

    async with database.async_session() as session:
        user = await user_crud.get_by_email(target_email, session)
        assert user.role == UserRole.admin
