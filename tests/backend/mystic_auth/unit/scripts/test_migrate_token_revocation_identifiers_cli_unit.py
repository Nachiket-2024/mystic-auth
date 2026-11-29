import sys
from unittest.mock import AsyncMock

import pytest

from backend.mystic_auth.scripts import migrate_token_revocation_identifiers as script


def _run(monkeypatch, *args: str) -> None:
    monkeypatch.setattr(sys, "argv", ["migrate", *args])
    script.main()


@pytest.mark.parametrize(
    ("flag", "apply", "message"),
    [("--dry-run", False, "legacy rows found"), ("--apply", True, "migrated")],
)
def test_mode_flag_controls_whether_data_changes(monkeypatch, mocker, capsys, flag, apply, message):
    migrate = mocker.patch.object(script, "migrate", new=AsyncMock(return_value=2))

    _run(monkeypatch, flag)

    migrate.assert_awaited_once_with(apply=apply, batch_size=500)
    assert f"2 token revocation {message}" in capsys.readouterr().out


@pytest.mark.parametrize(
    "args", [(), ("--dry-run", "--apply"), ("--apply", "--batch-size", "0"), ("--apply", "--batch-size", "10001")]
)
def test_unsafe_arguments_are_refused_before_migrating(monkeypatch, mocker, args):
    migrate = mocker.patch.object(script, "migrate", new=AsyncMock())

    with pytest.raises(SystemExit):
        _run(monkeypatch, *args)

    migrate.assert_not_called()
