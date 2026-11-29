# A lost session row write must not turn the next token refresh into a "fresh
# login" (which skips the passkey step-up) or leave two rows for one login.
from datetime import UTC, datetime, timedelta

import pytest
from sqlalchemy import delete, select, update

from backend.mystic_auth.database.connection import database
from backend.mystic_auth.user.user_crud_collector import user_crud
from backend.mystic_auth.user_session.session_model import UserSession

from ..auth.auth_test_accounts import signup_verify_login, unique_email

PROTECTED = "/auth/passkeys/bulk-remove"


async def _rows(email: str) -> list[UserSession]:
    async with database.async_session() as db:
        user = await user_crud.get_by_email(email, db)
        return list((await db.scalars(select(UserSession).where(UserSession.user_id == user.id))).all())


async def _change_rows(email: str, statement) -> None:
    async with database.async_session() as db:
        user = await user_crud.get_by_email(email, db)
        await db.execute(statement.where(UserSession.user_id == user.id))
        await db.commit()


@pytest.mark.asyncio
async def test_refresh_after_a_lost_rotation_write_keeps_one_row_and_its_login_time(client, created_emails):
    email = unique_email()
    await signup_verify_login(client, created_emails, email)
    login_time = datetime.now(UTC) - timedelta(minutes=20)
    # The row still holds an older token id, as if the last rotation never saved.
    await _change_rows(email, update(UserSession).values(created_at=login_time, current_jti=f"stale-{email}"))

    assert (await client.post("/auth/refresh")).status_code == 200

    rows = await _rows(email)
    assert len(rows) == 1
    assert rows[0].created_at == login_time
    blocked = await client.post(PROTECTED, json={"all": True})
    assert blocked.json()["code"] == "PASSKEY_STEP_UP_REQUIRED"


@pytest.mark.asyncio
async def test_a_row_rebuilt_at_refresh_does_not_count_as_a_fresh_login(client, created_emails):
    email = unique_email()
    await signup_verify_login(client, created_emails, email)
    await _change_rows(email, delete(UserSession))

    assert (await client.post("/auth/refresh")).status_code == 200

    assert len(await _rows(email)) == 1
    blocked = await client.post(PROTECTED, json={"all": True})
    assert blocked.json()["code"] == "PASSKEY_STEP_UP_REQUIRED"
