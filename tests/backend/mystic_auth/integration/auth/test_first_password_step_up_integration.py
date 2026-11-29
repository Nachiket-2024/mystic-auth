# Setting a first password needs the same "confirm it's you" check as passkey
# changes, or a session could create a password and pass that check with it.
from urllib.parse import parse_qs, urlsplit

import pytest
from sqlalchemy import text

from backend.mystic_auth.authorization.caching.authorization_cache_service import authorization_cache_service
from backend.mystic_auth.authorization.policies.default_policies import SELF_SERVICE_POLICY_NAME
from backend.mystic_auth.database.connection import database
from backend.mystic_auth.user.user_crud_collector import user_crud

from ..authorization.authorization_test_accounts import create_verified_user, unique_email
from .test_passkey_google_step_up_integration import _age_session, _mock_google

NEW_PASSWORD = "AnotherStrongPass456!"


async def _passwordless_user(client, created_emails) -> str:
    email = unique_email("firstpw")
    await create_verified_user(client, created_emails, email, [SELF_SERVICE_POLICY_NAME])
    async with database.async_session() as db:
        await db.execute(text("UPDATE users SET hashed_password = NULL WHERE email = :e"), {"e": email})
        await db.commit()
    return email


async def _has_password(email: str) -> bool:
    async with database.async_session() as db:
        return (await user_crud.get_by_email(email, db)).hashed_password is not None


async def _audited_password_changes(email: str) -> int:
    async with database.async_session() as db:
        return await db.scalar(
            text(
                "SELECT count(*) FROM security_audit_log WHERE user_email = :e "
                "AND event_type = 'user_fields_updated' AND CAST(metadata AS TEXT) LIKE '%hashed_password%'"
            ),
            {"e": email},
        )


@pytest.mark.asyncio
async def test_fresh_login_sets_a_first_password_and_is_audited(client, created_emails):
    email = await _passwordless_user(client, created_emails)

    response = await client.put("/users/me", json={"password": NEW_PASSWORD})

    assert response.status_code == 200
    assert await _has_password(email)
    assert await _audited_password_changes(email) == 1


@pytest.mark.asyncio
async def test_old_session_cannot_set_a_first_password_but_can_still_rename(client, created_emails):
    email = await _passwordless_user(client, created_emails)
    await _age_session(email)

    response = await client.put("/users/me", json={"password": NEW_PASSWORD, "name": "Changed"})

    assert response.status_code == 403
    assert response.json()["code"] == "PASSKEY_STEP_UP_REQUIRED"
    assert not await _has_password(email)
    assert (await client.put("/users/me", json={"name": "Changed"})).status_code == 200


async def _start_with_password(client, password: str = NEW_PASSWORD):
    return await client.post("/auth/passkeys/step-up/google", json={"password": password})


def _state(started) -> str:
    return parse_qs(urlsplit(started.json()["authorization_url"]).query)["state"][0]


async def _callback(client, state: str) -> str:
    response = await client.get("/auth/oauth2/callback/google", params={"code": "c", "state": state})
    return response.headers["location"].split("/account-settings")[1]


async def _login_status(client, email: str) -> int:
    client.cookies.clear()
    return (await client.post("/auth/login", json={"email": email, "password": NEW_PASSWORD})).status_code


@pytest.mark.asyncio
async def test_google_step_up_saves_the_typed_password(client, created_emails, mocker):
    email = await _passwordless_user(client, created_emails)
    await _age_session(email)
    state = _state(await _start_with_password(client))
    assert not await _has_password(email)  # nothing is saved before Google confirms
    _mock_google(mocker, email)

    assert await _callback(client, state) == "?tab=password&stepup=password_saved"

    assert (await client.get("/auth/me")).status_code == 200  # this session survives with new cookies
    assert await _audited_password_changes(email) == 1
    assert await _login_status(client, email) == 200


@pytest.mark.asyncio
async def test_typed_password_is_dropped_when_google_confirms_another_account(client, created_emails, mocker):
    email = await _passwordless_user(client, created_emails)
    await _age_session(email)
    state = _state(await _start_with_password(client))
    _mock_google(mocker, "someone-else@example.com")

    assert await _callback(client, state) == "?tab=password&stepup=PASSKEY_STEP_UP_FAILED"
    assert not await _has_password(email)


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "change",
    [
        "UPDATE user_sessions SET revoked_at = now() WHERE user_id = (SELECT id FROM users WHERE email = :e)",
        "UPDATE users SET is_active = false WHERE email = :e",
        "UPDATE users SET hashed_password = 'set-elsewhere' WHERE email = :e",
        "DELETE FROM user_policies WHERE user_id = (SELECT id FROM users WHERE email = :e)",
    ],
    ids=["session_revoked", "deactivated", "password_set_meanwhile", "permission_removed"],
)
async def test_typed_password_is_not_saved_if_access_changed_during_the_google_visit(
    client, created_emails, mocker, change
):
    email = await _passwordless_user(client, created_emails)
    state = _state(await _start_with_password(client))
    async with database.async_session() as db:
        await db.execute(text(change), {"e": email})
        await db.commit()
        if "user_policies" in change:
            user = await user_crud.get_by_email(email, db)
            await authorization_cache_service.invalidate_user_policies(user.email)
    _mock_google(mocker, email)

    assert "password_saved" not in await _callback(client, state)
    async with database.async_session() as db:
        stored = (await user_crud.get_by_email(email, db)).hashed_password
    assert stored in (None, "set-elsewhere")
    assert await _audited_password_changes(email) == 0


@pytest.mark.asyncio
async def test_weak_password_and_existing_password_are_refused_before_google(client, created_emails):
    email = await _passwordless_user(client, created_emails)
    weak = await _start_with_password(client, "short")
    assert (weak.status_code, weak.json()["code"]) == (400, "PASSWORD_TOO_WEAK")

    async with database.async_session() as db:
        await db.execute(text("UPDATE users SET hashed_password = 'set' WHERE email = :e"), {"e": email})
        await db.commit()
    again = await _start_with_password(client)
    assert (again.status_code, again.json()["code"]) == (400, "FIRST_PASSWORD_ALREADY_SET")


@pytest.mark.asyncio
async def test_cancelling_at_google_returns_to_the_password_tab(client, created_emails):
    email = await _passwordless_user(client, created_emails)
    state = _state(await _start_with_password(client))

    cancelled = await client.get("/auth/oauth2/callback/google", params={"state": state, "error": "access_denied"})

    assert cancelled.headers["location"].endswith("/account-settings?tab=password&stepup=OAUTH_CANCELLED")
    assert not await _has_password(email)
