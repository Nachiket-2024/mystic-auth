# A null name on a profile update is a validation error rather than a database
# failure.
import pytest

from ..authorization.authorization_test_accounts import create_system_user, unique_email


@pytest.mark.asyncio
async def test_explicit_null_name_is_rejected_as_invalid_input(client, created_emails):
    await create_system_user(client, created_emails, unique_email("system"))

    response = await client.put("/users/me", json={"name": None})

    assert response.status_code == 422
