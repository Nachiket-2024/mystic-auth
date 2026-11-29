# The per-IP connection cap counts an IPv6 /64 as one source, like rate limits do.
from unittest.mock import AsyncMock

import pytest

from backend.mystic_auth.user_session import session_event_leases as leases


@pytest.mark.asyncio
async def test_ipv6_addresses_in_one_64_share_the_ip_lease_key(mocker):
    evaluate = mocker.patch.object(leases.valkey_client, "eval", AsyncMock(return_value=1))

    await leases.acquire_session_event_lease("a@example.com", "2001:db8:1:2::1")
    await leases.acquire_session_event_lease("b@example.com", "2001:db8:1:2:ffff::9")

    first, second = (call.args[3] for call in evaluate.await_args_list)
    assert first == second
