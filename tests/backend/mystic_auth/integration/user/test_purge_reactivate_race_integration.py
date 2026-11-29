# A reactivation arriving in the middle of a purge must not end with a
# reactivated account being hard-deleted.
import asyncio
from datetime import UTC, datetime, timedelta

import pytest

from backend.mystic_auth.database.connection import database
from backend.mystic_auth.user.user_crud_collector import user_crud
from backend.mystic_auth.user_lifecycle import user_purge_service
from backend.mystic_auth.user_session.session_model import UserSession


@pytest.mark.asyncio
async def test_reactivation_during_purge_cannot_commit_before_the_delete(mocker, created_emails):
    email = "purge-race@example.com"
    created_emails.append(email)
    async with database.async_session() as db:
        user = await user_crud.create(
            {"name": "Race", "email": email, "hashed_password": "x", "is_verified": True,
             "is_active": False, "deleted_at": datetime.now(UTC)},
            db,
        )
        user_id = user.id
        # A session row the purge must revoke while the user row is locked.
        db.add(UserSession(user_id=user_id, current_jti="purge-race-jti", chain_id="purge-race-chain",
                           expires_at=datetime.now(UTC) + timedelta(hours=1)))
        await db.commit()

    async def reactivate() -> bool:
        async with database.async_session() as other:
            row = await user_crud.lock_by_id(user_id, other)
            if row is None:
                return False
            await user_crud.reactivate(row, other)
            return True

    original_log = user_purge_service.log_security_event
    attempts: list[asyncio.Task] = []
    finished_mid_purge: list[bool] = []

    async def log_then_race(*args, **kwargs):
        # Runs after every step that precedes the delete.
        await original_log(*args, **kwargs)
        attempts.append(asyncio.create_task(reactivate()))
        done, _ = await asyncio.wait(attempts, timeout=1.0)
        finished_mid_purge.append(bool(done))

    mocker.patch.object(user_purge_service, "log_security_event", log_then_race)

    async with database.async_session() as db:
        target = await user_crud.get_by_email(email, db)
        await user_purge_service.purge_user_account(target, db, purged_by="system:grace_period_purge")

    assert finished_mid_purge == [False], "reactivation committed while the purge was still deleting"
    assert await attempts[0] is False


@pytest.mark.asyncio
async def test_purge_sees_a_reactivation_committed_after_the_user_was_loaded(created_emails):
    email = "purge-stale@example.com"
    created_emails.append(email)
    async with database.async_session() as db:
        await user_crud.create(
            {"name": "Stale", "email": email, "hashed_password": "x", "is_verified": True,
             "is_active": False, "deleted_at": datetime.now(UTC)},
            db,
        )

    async with database.async_session() as db:
        # The nightly job holds objects read well before it purges them.
        stale = await user_crud.get_by_email(email, db)
        async with database.async_session() as other:
            await user_crud.reactivate(await user_crud.get_by_email(email, other), other)

        with pytest.raises(user_purge_service.AccountNoLongerEligibleForPurgeError):
            await user_purge_service.purge_user_account(stale, db, purged_by="system:grace_period_purge")
