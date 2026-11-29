# The six audit read routes allow 60 requests a minute and reject the next one.
import pytest

from .audit_log_test_accounts import _cleanup_audit_log, create_system_user, unique_email

__all__ = ["_cleanup_audit_log"]

ROUTES = [
    ("authorization_audit_log_me", "/authorization/audit-log/me"),
    ("authorization_audit_log_user", "/authorization/audit-log/users/{email}"),
    ("security_log_user", "/audit/security-log/users/{email}"),
    ("security_log_login_trend", "/audit/security-log/login-trend"),
    ("security_log_my_login_trend", "/audit/security-log/me/login-trend"),
    ("security_log_me", "/audit/security-log/me"),
]


@pytest.mark.asyncio
@pytest.mark.parametrize(("endpoint", "path"), ROUTES, ids=[name for name, _ in ROUTES])
async def test_the_61st_read_in_a_minute_is_rejected(client, created_emails, endpoint, path):
    email = unique_email("audit-read-limit")
    await create_system_user(client, created_emails, email)
    url = path.format(email=email)

    statuses = [(await client.get(url)).status_code for _ in range(60)]
    rejected = await client.get(url)

    assert statuses == [200] * 60
    assert rejected.status_code == 429
    assert rejected.json()["params"] == {"endpoint": endpoint}
