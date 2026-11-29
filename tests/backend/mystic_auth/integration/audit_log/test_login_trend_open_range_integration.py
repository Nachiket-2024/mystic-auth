# A login trend given a start but no end runs up to today.
from datetime import UTC, datetime, timedelta

import pytest

from backend.mystic_auth.audit_log.audit_log_repository import audit_log_repository
from backend.mystic_auth.database.connection import database


@pytest.mark.asyncio
async def test_start_without_end_covers_every_day_up_to_today():
    since = datetime.now(UTC) - timedelta(days=3)

    async with database.async_session() as db:
        trend = await audit_log_repository.get_login_trend(db, from_=since, user_email="nobody@example.com")

    assert [point["date"] for point in trend] == [
        (since + timedelta(days=offset)).date().isoformat() for offset in range(4)
    ]
