# A revoke that lands while another request is between its database read and
# its cache write must not leave the revoked access cached.
import pytest

from backend.mystic_auth.authorization.repositories.policy_repository import policy_repository
from backend.mystic_auth.authorization.repositories.user_permission_repository import user_permission_repository
from backend.mystic_auth.database.connection import database
from backend.mystic_auth.user.user_crud_collector import user_crud

from .authorization_test_accounts import (
    cleanup_test_policies,
    create_system_user,
    unique_email,
    unique_policy_name,
)

__all__ = ["cleanup_test_policies"]


async def _read_with_change_in_between(read, email, change):
    """Runs `change` right after the read's database query returns."""
    async with database.async_session() as db:
        execute = db.execute

        async def execute_then_change(*args, **kwargs):
            result = await execute(*args, **kwargs)
            await change()
            return result

        db.execute = execute_then_change
        return await read(email, db)


async def _user(client, created_emails):
    email = unique_email("cache-race")
    await create_system_user(client, created_emails, email)
    async with database.async_session() as db:
        return email, (await user_crud.get_by_email(email, db)).id


@pytest.mark.asyncio
async def test_revoked_direct_permission_is_not_cached_by_an_in_flight_read(client, created_emails):
    email, user_id = await _user(client, created_emails)
    async with database.async_session() as db:
        await user_permission_repository.assign_permission_to_user(
            user_id, "users:list_all", "users", None, db, user_email=email
        )

    async def revoke():
        async with database.async_session() as db:
            await user_permission_repository.remove_permission_from_user(
                user_id, "users:list_all", "users", db, user_email=email
            )

    read = user_permission_repository.get_active_permissions_for_user
    assert len(await _read_with_change_in_between(read, email, revoke)) == 1
    async with database.async_session() as db:
        assert await read(email, db) == []


@pytest.mark.parametrize("edit_definition", [False, True])
@pytest.mark.asyncio
async def test_policy_change_is_not_cached_over_by_an_in_flight_read(client, created_emails, edit_definition):
    email, user_id = await _user(client, created_emails)
    name = unique_policy_name()
    async with database.async_session() as db:
        policy = await policy_repository.create(
            {"name": name, "actions": ["users:list_all"], "resource_type": "users"}, db
        )
        await policy_repository.assign_policy_to_user(user_id, policy.id, db, user_email=email)

    async def change():
        async with database.async_session() as db:
            current = await policy_repository.get_by_name(name, db)
            if edit_definition:
                await policy_repository.update(current, {"is_active": False}, db)
            else:
                await policy_repository.remove_policy_from_user(user_id, current.id, db, user_email=email)

    read = policy_repository.get_active_policies_for_user
    assert name in [p.name for p in await _read_with_change_in_between(read, email, change)]
    async with database.async_session() as db:
        assert name not in [p.name for p in await read(email, db)]
