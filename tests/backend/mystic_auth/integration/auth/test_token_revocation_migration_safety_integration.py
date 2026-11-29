# The dry run changes nothing, and one unreadable legacy key aborts the whole batch.
from uuid import uuid4

import pytest
from sqlalchemy import text

from backend.mystic_auth.database.connection import database
from backend.mystic_auth.scripts.migrate_token_revocation_identifiers import migrate
from backend.mystic_auth.valkey.client import valkey_client


async def _insert(*keys: str) -> None:
    async with database.async_session() as session:
        for key in keys:
            await session.execute(
                text("INSERT INTO token_revocation_versions (key, version) VALUES (:key, 3)"), {"key": key}
            )
        await session.commit()


async def _present(*keys: str) -> set[str]:
    async with database.async_session() as session:
        result = await session.execute(
            text("SELECT key FROM token_revocation_versions WHERE key = ANY(:keys)"), {"keys": list(keys)}
        )
        return {str(row.key) for row in result}


async def _remove(*keys: str) -> None:
    async with database.async_session() as session:
        await session.execute(
            text("DELETE FROM token_revocation_versions WHERE key = ANY(:keys)"), {"keys": list(keys)}
        )
        await session.commit()
    await valkey_client.delete(*keys)


@pytest.mark.asyncio
async def test_dry_run_counts_legacy_rows_and_cache_keys_without_changing_them():
    key = f"account_ver:dry-run-{uuid4().hex}@example.test"
    before = await migrate(apply=False, batch_size=10)
    await _insert(key)
    await valkey_client.set(key, 3)
    try:
        assert await migrate(apply=False, batch_size=10) == before + 2
        assert await _present(key) == {key}
        assert await valkey_client.get(key) is not None
    finally:
        await _remove(key)


@pytest.mark.asyncio
async def test_unreadable_legacy_key_aborts_without_changing_its_batch():
    # Sorted by key, the valid one is processed first, so this also proves the rollback.
    valid = f"account_ver:abort-{uuid4().hex}@example.test"
    unreadable = f"chain_ver:no-chain-id-{uuid4().hex}"
    await _insert(valid, unreadable)
    try:
        with pytest.raises(ValueError, match="unrecognized legacy token revocation key"):
            await migrate(apply=True, batch_size=10)
        assert await _present(valid, unreadable) == {valid, unreadable}
    finally:
        await _remove(valid, unreadable)
