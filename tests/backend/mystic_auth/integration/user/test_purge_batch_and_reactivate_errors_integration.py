# One failing account must not stop the nightly purge, and a reactivation that
# loses to a purge gets a clear 404, not a server error.
from datetime import UTC, datetime, timedelta

import pytest

from backend.mystic_auth.api.user_routes import user_lifecycle_routes
from backend.mystic_auth.database.connection import database
from backend.mystic_auth.procrastinate_tasks import account_purge_tasks
from backend.mystic_auth.user.user_crud_collector import user_crud

from ..authorization.authorization_test_accounts import create_system_user, unique_email


async def _soft_deleted(created_emails, email: str, days_ago: int) -> None:
    created_emails.append(email)
    async with database.async_session() as db:
        await user_crud.create(
            {"name": "Gone", "email": email, "hashed_password": "x", "is_verified": True,
             "is_active": False, "deleted_at": datetime.now(UTC) - timedelta(days=days_ago)},
            db,
        )


async def _exists(email: str) -> bool:
    async with database.async_session() as db:
        return await user_crud.get_by_email(email, db) is not None


@pytest.mark.asyncio
async def test_one_failing_account_does_not_stop_the_rest_of_the_batch(mocker, created_emails):
    emails = [unique_email("purge-fail"), unique_email("purge-ok")]
    for email in emails:
        await _soft_deleted(created_emails, email, days_ago=400)
    real_purge = account_purge_tasks.purge_user_account

    async def purge(user, db, **kwargs):
        if user.email == emails[0]:
            # Fail with the row lock held, as a real mid-purge error would.
            await user_crud.lock_by_id(user.id, db)
            raise RuntimeError("unexpected")
        return await real_purge(user, db, **kwargs)

    # Only this test's accounts, in a fixed order.
    async def batch(cutoff, db):
        return [await user_crud.get_by_email(email, db) for email in emails]

    mocker.patch.object(account_purge_tasks, "purge_user_account", purge)
    mocker.patch.object(user_crud, "get_deleted_before", batch)

    assert await account_purge_tasks.purge_expired_soft_deleted_accounts(0) == 1
    assert await _exists(emails[0])
    assert not await _exists(emails[1])


@pytest.mark.asyncio
async def test_reactivating_an_account_purged_mid_request_is_a_404(client, mocker, created_emails):
    email = unique_email("purge-won")
    await _soft_deleted(created_emails, email, days_ago=1)
    await create_system_user(client, created_emails, unique_email("system"))
    real_guard = user_lifecycle_routes.guard_privileged_target

    async def guard_then_purged(*args, **kwargs):
        await real_guard(*args, **kwargs)
        async with database.async_session() as db:
            await user_crud.delete(await user_crud.get_by_email(email, db), db)

    mocker.patch.object(user_lifecycle_routes, "guard_privileged_target", guard_then_purged)

    response = await client.patch(f"/users/{email}/reactivate")

    assert response.status_code == 404, response.text
    assert response.json()["code"] == "USER_NOT_FOUND"
