# Late or tampered passkey ceremonies must be refused. Real Postgres, real WebAuthn verification.
import pytest
from cryptography.hazmat.primitives.asymmetric import ec
from sqlalchemy import func, select, update

from backend.mystic_auth.auth.passkeys import passkey_service as service_module
from backend.mystic_auth.auth.passkeys.passkey_model import PasskeyCredential
from backend.mystic_auth.auth.passkeys.passkey_service import passkey_service
from backend.mystic_auth.core.settings import settings
from backend.mystic_auth.database.connection import database
from backend.mystic_auth.user.user_crud_collector import user_crud
from backend.mystic_auth.user.user_model import User

from .auth_test_accounts import signup_verify_login, unique_email
from .test_passkey_integration import ORIGIN, _authentication_credential, _b64url, _registration_credential


@pytest.fixture(autouse=True)
def relying_party(monkeypatch):
    monkeypatch.setattr(settings, "WEBAUTHN_RP_ID", "testserver")
    monkeypatch.setattr(settings, "WEBAUTHN_ORIGINS", ORIGIN)


async def _user(client, created_emails, db) -> User:
    email = unique_email()
    await signup_verify_login(client, created_emails, email)
    return await user_crud.get_by_email(email, db)


async def _attempt_registration(user, db, key, credential_id=None) -> bool:
    options = await passkey_service.registration_options(user, db)
    credential = _registration_credential(options["challenge"], credential_id or f"cred-{user.id}".encode(), key)
    return await passkey_service.finish_registration(user, "Key", credential, db, ORIGIN)


async def _count(db, user_id: int) -> int:
    return await db.scalar(
        select(func.count()).select_from(PasskeyCredential).where(PasskeyCredential.user_id == user_id)
    )


async def _sign_in(db, user_id, key, credential_id=None, user_handle=None):
    options = await passkey_service.authentication_options(db)
    credential = _authentication_credential(
        options["challenge"],
        credential_id or f"cred-{user_id}".encode(),
        key,
        _b64url(str(user_id).encode()) if user_handle is None else user_handle,
    )
    return await passkey_service.finish_authentication(credential, db, ORIGIN)


@pytest.mark.asyncio
@pytest.mark.parametrize("response", [{}, {"clientDataJSON": ""}, {"clientDataJSON": "bm90LWpzb24"}])
async def test_registration_rejects_unreadable_client_data(client, created_emails, response):
    async with database.async_session() as db:
        user = await _user(client, created_emails, db)
        assert await passkey_service.finish_registration(user, "Key", {"response": response}, db, ORIGIN) is False
        assert await _count(db, user.id) == 0


@pytest.mark.asyncio
@pytest.mark.parametrize("column", ["is_active", "is_verified"])
async def test_registration_rejects_an_account_disabled_after_the_ceremony_started(client, created_emails, column):
    async with database.async_session() as db:
        user = await _user(client, created_emails, db)
        options = await passkey_service.registration_options(user, db)
        credential = _registration_credential(
            options["challenge"], b"late-disable", ec.generate_private_key(ec.SECP256R1())
        )
        await db.execute(update(User).where(User.id == user.id).values({column: False}))
        await db.commit()
        db.expire_all()
        await db.refresh(user)

        assert await passkey_service.finish_registration(user, "Key", credential, db, ORIGIN) is False
        assert await _count(db, user.id) == 0


@pytest.mark.asyncio
async def test_registration_stops_at_the_per_account_limit(client, created_emails, monkeypatch):
    monkeypatch.setattr(service_module, "MAX_PASSKEYS_PER_USER", 1)
    key = ec.generate_private_key(ec.SECP256R1())
    async with database.async_session() as db:
        user = await _user(client, created_emails, db)
        assert await _attempt_registration(user, db, key, f"first-{user.id}".encode())
        await db.refresh(user)
        assert not await _attempt_registration(user, db, key, f"second-{user.id}".encode())
        assert await _count(db, user.id) == 1


@pytest.mark.asyncio
async def test_registration_rejects_a_credential_already_linked_to_another_account(client, created_emails):
    key = ec.generate_private_key(ec.SECP256R1())
    async with database.async_session() as db:
        first = await _user(client, created_emails, db)
        first_id = first.id
        shared = f"shared-{first_id}".encode()
        assert await _attempt_registration(first, db, key, shared)
        second = await _user(client, created_emails, db)
        second_id = second.id

        assert not await _attempt_registration(second, db, key, shared)
        assert (await _count(db, first_id), await _count(db, second_id)) == (1, 0)


@pytest.mark.asyncio
async def test_sign_in_rejects_unknown_credentials_and_wrong_or_missing_user_handles(client, created_emails):
    key = ec.generate_private_key(ec.SECP256R1())
    async with database.async_session() as db:
        user = await _user(client, created_emails, db)
        user_id = user.id
        assert await _attempt_registration(user, db, key)

        assert await _sign_in(db, user_id, key, credential_id=b"never-registered") is None
        # Valid signature, but the handle names another account, is missing or does not decode.
        for handle in (_b64url(str(user_id + 1).encode()), "", "a"):
            assert await _sign_in(db, user_id, key, user_handle=handle) is None
            await db.rollback()
        assert (await _sign_in(db, user_id, key)) is not None


@pytest.mark.asyncio
async def test_sign_in_rejects_a_deactivated_account(client, created_emails):
    key = ec.generate_private_key(ec.SECP256R1())
    async with database.async_session() as db:
        user = await _user(client, created_emails, db)
        user_id = user.id
        assert await _attempt_registration(user, db, key)
        await db.execute(update(User).where(User.id == user_id).values(is_active=False))
        await db.commit()
        db.expire_all()

        assert await _sign_in(db, user_id, key) is None


@pytest.mark.asyncio
async def test_sign_in_rejects_unreadable_client_data(client):
    async with database.async_session() as db:
        credential = {"rawId": "aWQ", "response": {"clientDataJSON": "bm90LWpzb24"}}
        assert await passkey_service.finish_authentication(credential, db, ORIGIN) is None


@pytest.mark.asyncio
async def test_renaming_another_accounts_passkey_changes_nothing(client, created_emails):
    async with database.async_session() as db:
        owner = await _user(client, created_emails, db)
        owner_id = owner.id
        assert await _attempt_registration(owner, db, ec.generate_private_key(ec.SECP256R1()))
        credential_pk = (await passkey_service.list_credentials(owner_id, db))[0].id

        assert await passkey_service.rename_credential(owner_id + 1, credential_pk, "Taken", db) is False
        assert (await passkey_service.list_credentials(owner_id, db))[0].name == "Key"
