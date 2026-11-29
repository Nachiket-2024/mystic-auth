# The current-password check on self-service routes must lock after repeated
# failures, or a stolen session cookie could guess the password there.
import pytest
from sqlalchemy import select

from backend.mystic_auth.audit_log.audit_log_model import AuditLog
from backend.mystic_auth.auth.security.login_protection_service import login_protection_service
from backend.mystic_auth.authorization.policies.default_policies import SELF_SERVICE_POLICY_NAME
from backend.mystic_auth.database.connection import database

from ..authorization.authorization_test_accounts import PASSWORD, create_verified_user, unique_email

LIMIT = login_protection_service.MAX_FAILED_LOGIN_ATTEMPTS_PER_IP


@pytest.mark.asyncio
@pytest.mark.parametrize("method", ["PUT", "DELETE"])
async def test_repeated_wrong_current_password_locks_even_the_right_one(client, created_emails, method, open_hash_gate):
    email = unique_email("guess")
    await create_verified_user(client, created_emails, email, [SELF_SERVICE_POLICY_NAME])

    async def attempt(current_password):
        body = {"current_password": current_password}
        if method == "PUT":
            body["password"] = "AnotherStrongPass456!"
        return await client.request(method, "/users/me", json=body)

    statuses = [(await attempt("WrongPass999!")).status_code for _ in range(LIMIT)]
    assert statuses == [400] * LIMIT

    locked = await attempt(PASSWORD)
    assert locked.status_code == 429
    assert locked.json()["code"] == "LOGIN_THROTTLED"


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "method,path,body,action",
    [
        ("PUT", "/users/me", {"password": "AnotherStrongPass456!", "current_password": "WrongPass999!"}, "change_password"),
        ("DELETE", "/users/me", {"current_password": "WrongPass999!"}, "delete_account"),
        ("POST", "/auth/passkeys/step-up/password", {"password": "WrongPass999!"}, "confirm_identity"),
    ],
)
async def test_failed_and_locked_checks_record_what_was_attempted(
    client, created_emails, open_hash_gate, method, path, body, action
):
    email = unique_email("attempted")
    await create_verified_user(client, created_emails, email, [SELF_SERVICE_POLICY_NAME])

    for _ in range(LIMIT + 1):
        await client.request(method, path, json=body)

    query = select(AuditLog).where(
        AuditLog.user_email == email,
        AuditLog.event_type.in_(("passkey_step_up_failure", "login_ip_locked")),
    )
    async with database.async_session() as session:
        rows = (await session.execute(query)).scalars().all()
    assert {row.event_type for row in rows} == {"passkey_step_up_failure", "login_ip_locked"}
    assert [row.event_metadata for row in rows] == [{"attempted_action": action}] * len(rows)
