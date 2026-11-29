# A narrow management permission (the seeded user_management policy) must not
# reach an account that has access its holder lacks: no edit, role change,
# deactivate, purge or reactivate without users:manage_privileged. Only access
# decides this, never the role label. See authorization/privilege_hierarchy.py.
import pytest
from sqlalchemy import select

from backend.mystic_auth.audit_log.audit_log_model import AuditLog
from backend.mystic_auth.database.connection import database
from backend.mystic_auth.user.user_crud_collector import user_crud
from backend.mystic_auth.user.user_model import UserRole

from .user_test_accounts import (
    PASSWORD,
    create_manager_with_manage_privileged,
    create_user_manager,
    create_user_with_extra_access,
    create_verified_user,
    grant_direct,
    unique_email,
)


@pytest.mark.asyncio
async def test_bare_user_management_cannot_edit_a_stronger_account(client, created_emails):
    attacker_email = unique_email("attacker")
    target_email = unique_email("target-stronger")
    await create_user_with_extra_access(client, created_emails, target_email)
    await create_user_manager(client, created_emails, attacker_email)

    resp = await client.put(f"/users/{target_email}", json={"name": "Pwned"})
    assert resp.status_code == 403
    assert resp.json()["code"] == "INSUFFICIENT_PERMISSIONS"

    async with database.async_session() as session:
        user = await user_crud.get_by_email(target_email, session)
        assert user.name != "Pwned"


@pytest.mark.asyncio
async def test_bare_user_management_cannot_deactivate_a_stronger_account(client, created_emails):
    attacker_email = unique_email("attacker")
    target_email = unique_email("target-stronger")
    await create_user_with_extra_access(client, created_emails, target_email)
    await create_user_manager(client, created_emails, attacker_email)

    resp = await client.delete(f"/users/{target_email}")
    assert resp.status_code == 403
    assert resp.json()["code"] == "INSUFFICIENT_PERMISSIONS"

    async with database.async_session() as session:
        user = await user_crud.get_by_email(target_email, session)
        assert user.is_active is True
        assert user.deleted_at is None


@pytest.mark.asyncio
async def test_bare_user_management_cannot_purge_a_stronger_account(client, created_emails):
    attacker_email = unique_email("attacker")
    target_email = unique_email("target-stronger")
    await create_user_with_extra_access(client, created_emails, target_email)
    await create_user_manager(client, created_emails, attacker_email)

    resp = await client.delete(f"/users/{target_email}/purge")
    assert resp.status_code == 403
    assert resp.json()["code"] == "INSUFFICIENT_PERMISSIONS"

    async with database.async_session() as session:
        user = await user_crud.get_by_email(target_email, session)
        assert user is not None  # still exists - not purged


@pytest.mark.asyncio
async def test_bare_user_management_cannot_reactivate_a_deactivated_stronger_account(client, created_emails):
    privileged_email = unique_email("privileged")
    attacker_email = unique_email("attacker")
    target_email = unique_email("target-stronger")
    await create_user_with_extra_access(client, created_emails, target_email)
    await create_manager_with_manage_privileged(client, created_emails, privileged_email)
    await create_user_manager(client, created_emails, attacker_email)

    # Deactivate the target first, as the privileged actor - re-login since
    # the last create_user_manager() call above switched the session to attacker.
    resp = await client.post("/auth/login", json={"email": privileged_email, "password": PASSWORD})
    assert resp.status_code == 200
    resp = await client.delete(f"/users/{target_email}")
    assert resp.status_code == 200

    # Switch to the bare-user_management attacker and attempt reactivate.
    resp = await client.post("/auth/login", json={"email": attacker_email, "password": PASSWORD})
    assert resp.status_code == 200

    resp = await client.patch(f"/users/{target_email}/reactivate")
    assert resp.status_code == 403
    assert resp.json()["code"] == "INSUFFICIENT_PERMISSIONS"

    async with database.async_session() as session:
        user = await user_crud.get_by_email(target_email, session)
        assert user.deleted_at is not None  # still deactivated


@pytest.mark.asyncio
async def test_manage_privileged_holder_can_update_a_stronger_account(client, created_emails):
    actor_email = unique_email("manager-with-manage-privileged")
    target_email = unique_email("target-stronger")
    await create_user_with_extra_access(client, created_emails, target_email)
    await create_manager_with_manage_privileged(client, created_emails, actor_email)

    resp = await client.put(f"/users/{target_email}", json={"name": "Renamed By Privileged Actor"})
    assert resp.status_code == 200
    assert resp.json()["name"] == "Renamed By Privileged Actor"


@pytest.mark.asyncio
async def test_bare_user_management_can_still_fully_manage_an_ordinary_user(client, created_emails):
    """The fix must not regress the common case: a bare user_management
    grant still needs no extra permission to manage an account it covers.
    (Reactivate isn't covered here - it needs users:reactivate, a separate
    policy user_management doesn't include; unrelated to this fix.)"""
    attacker_email = unique_email("manager")
    target_email = unique_email("ordinary-user")
    await create_verified_user(client, created_emails, target_email)
    await create_user_manager(client, created_emails, attacker_email)

    resp = await client.put(f"/users/{target_email}", json={"name": "Renamed"})
    assert resp.status_code == 200

    resp = await client.delete(f"/users/{target_email}")
    assert resp.status_code == 200


@pytest.mark.asyncio
async def test_management_field_update_is_logged_to_security_audit_log(client, created_emails):
    """Regression for a second finding in the same audit: PUT
    /users/{email} previously wrote no security_audit_log row at all,
    unlike its sibling routes (role change, deactivate, reactivate)."""
    actor_email = unique_email("manager")
    target_email = unique_email("target")
    await create_verified_user(client, created_emails, target_email)
    await create_user_manager(client, created_emails, actor_email)

    resp = await client.put(f"/users/{target_email}", json={"name": "Audited Name"})
    assert resp.status_code == 200

    async with database.async_session() as session:
        result = await session.execute(
            select(AuditLog).where(
                AuditLog.user_email == target_email,
                AuditLog.event_type == "user_fields_updated",
            )
        )
        rows = result.scalars().all()
        assert len(rows) == 1
        assert rows[0].event_metadata["updated_by"] == actor_email
        assert rows[0].event_metadata["fields"] == ["name"]
        # Never log the password value itself, only that it changed.
        assert "password" not in str(rows[0].event_metadata)


@pytest.mark.asyncio
@pytest.mark.parametrize("role", [UserRole.user, UserRole.admin])
async def test_role_label_neither_protects_nor_exposes_an_account(client, created_emails, role):
    covered, stronger = unique_email("covered"), unique_email("stronger")
    await create_verified_user(client, created_emails, covered, role=role)
    await create_verified_user(client, created_emails, stronger, role=role)
    await grant_direct(stronger, "policies:assign", "policies")
    await create_user_manager(client, created_emails, unique_email("manager"))

    assert (await client.put(f"/users/{covered}", json={"name": "Renamed"})).status_code == 200
    assert (await client.put(f"/users/{stronger}", json={"name": "Renamed"})).status_code == 403


@pytest.mark.asyncio
async def test_a_wider_scope_than_the_callers_own_is_not_covered(client, created_emails):
    limited_condition = {"context_attributes": {"ip_address": "127.0.0.1"}}
    wide, narrow, manager = unique_email("wide"), unique_email("narrow"), unique_email("limited")
    await create_verified_user(client, created_emails, wide)
    await grant_direct(wide, "projects:read", "projects")
    await create_verified_user(client, created_emails, narrow)
    await grant_direct(narrow, "projects:read", "projects", limited_condition)
    await create_user_manager(client, created_emails, manager)
    await grant_direct(manager, "projects:read", "projects", limited_condition)

    assert (await client.put(f"/users/{narrow}", json={"name": "Renamed"})).status_code == 200
    assert (await client.put(f"/users/{wide}", json={"name": "Renamed"})).status_code == 403
