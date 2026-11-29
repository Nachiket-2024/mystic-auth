# PUT /users/{email} edits profile details only. Whoever picks a password can
# sign in with it, so the route refuses one for any target, the caller included.
import pytest

from backend.mystic_auth.authorization.policies.default_policies import SELF_SERVICE_POLICY_NAME
from backend.mystic_auth.user.user_model import UserRole

from .user_test_accounts import PASSWORD, create_user_manager, create_verified_user, unique_email

NEW_PASSWORD = "ChosenByManager456!"


async def _login(client, email, password) -> int:
    client.cookies.clear()
    return (await client.post("/auth/login", json={"email": email, "password": password})).status_code


@pytest.mark.asyncio
@pytest.mark.parametrize("body", [{"password": NEW_PASSWORD}, {"name": "Renamed", "password": NEW_PASSWORD}])
async def test_manager_cannot_set_another_users_password(client, created_emails, body):
    target = unique_email("target")
    await create_verified_user(
        client, created_emails, target, role=UserRole.user, policy_names=[SELF_SERVICE_POLICY_NAME]
    )
    await create_user_manager(client, created_emails, unique_email("manager"))

    response = await client.put(f"/users/{target}", json=body)

    assert response.status_code == 422
    assert await _login(client, target, NEW_PASSWORD) == 401
    assert await _login(client, target, PASSWORD) == 200


@pytest.mark.asyncio
@pytest.mark.parametrize("field", ["password", "current_password", "brand_color"])
async def test_manager_route_refuses_the_field_on_their_own_account(client, created_emails, field):
    me = unique_email("manager")
    await create_user_manager(client, created_emails, me)
    value = "#112233" if field == "brand_color" else NEW_PASSWORD

    response = await client.put(f"/users/{me}", json={field: value})

    assert response.status_code == 422
    assert await _login(client, me, PASSWORD) == 200


@pytest.mark.asyncio
async def test_manager_can_still_rename_a_user(client, created_emails):
    target = unique_email("target")
    await create_verified_user(
        client, created_emails, target, role=UserRole.user, policy_names=[SELF_SERVICE_POLICY_NAME]
    )
    await create_user_manager(client, created_emails, unique_email("manager"))

    response = await client.put(f"/users/{target}", json={"name": "Renamed"})

    assert response.status_code == 200
    assert response.json()["name"] == "Renamed"
