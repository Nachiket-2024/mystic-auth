# Every failure in the Google step-up must return to settings without granting the step-up.
from unittest.mock import AsyncMock, MagicMock

import pytest

from backend.mystic_auth.auth.passkeys.passkey_google_step_up_handler import passkey_google_step_up_handler

MODULE = "backend.mystic_auth.auth.passkeys.passkey_google_step_up_handler"
CONTEXT = {"email": "a@example.com", "chain": "chain-1", "tab": "password"}


@pytest.fixture
def record_step_up(mocker):
    return mocker.patch(f"{MODULE}.passkey_step_up_handler.record_step_up", new_callable=AsyncMock)


def _location(response) -> str:
    return response.headers["location"].split("/account-settings")[1]


@pytest.mark.asyncio
async def test_start_failure_returns_to_the_passkeys_tab(mocker):
    mocker.patch(f"{MODULE}.current_user_handler.get_current_user", side_effect=RuntimeError("down"))

    response = await passkey_google_step_up_handler.initiate("token", MagicMock())

    assert _location(response) == "?tab=passkeys&stepup=PASSKEY_STEP_UP_FAILED"


def test_unknown_tab_is_never_echoed_into_the_redirect():
    response = passkey_google_step_up_handler.return_to_settings("ok", "x&stepup=ok#")

    assert _location(response) == "?tab=passkeys&stepup=ok"


@pytest.mark.asyncio
@pytest.mark.parametrize(("db", "request_"), [(None, MagicMock()), (MagicMock(), None)])
async def test_callback_without_database_or_request_fails_closed(record_step_up, db, request_):
    response = await passkey_google_step_up_handler.handle_callback(CONTEXT, "code", "verifier", db, request_)

    assert _location(response) == "?tab=password&stepup=PASSKEY_STEP_UP_FAILED"
    record_step_up.assert_not_called()


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("tokens", "user_info"),
    [(None, None), ({}, None), ({"access_token": "t"}, None), ({"access_token": "t"}, {"name": "G"})],
)
async def test_callback_with_incomplete_google_replies_fails_closed(mocker, record_step_up, tokens, user_info):
    mocker.patch(f"{MODULE}.oauth2_service.exchange_code_for_tokens", new_callable=AsyncMock, return_value=tokens)
    mocker.patch(f"{MODULE}.oauth2_service.get_user_info", new_callable=AsyncMock, return_value=user_info)

    response = await passkey_google_step_up_handler.handle_callback(
        CONTEXT, "code", "verifier", MagicMock(), MagicMock()
    )

    assert _location(response) == "?tab=password&stepup=OAUTH_LOGIN_FAILED"
    record_step_up.assert_not_called()


@pytest.mark.asyncio
async def test_callback_error_fails_closed(mocker, record_step_up):
    mocker.patch(f"{MODULE}.oauth2_service.exchange_code_for_tokens", side_effect=RuntimeError("down"))

    response = await passkey_google_step_up_handler.handle_callback(
        CONTEXT, "code", "verifier", MagicMock(), MagicMock()
    )

    assert _location(response) == "?tab=password&stepup=PASSKEY_STEP_UP_FAILED"
    record_step_up.assert_not_called()
