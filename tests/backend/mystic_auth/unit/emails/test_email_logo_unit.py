import os

import pytest

from backend.mystic_auth.core.settings import settings
from backend.mystic_auth.emails import email_logo
from backend.mystic_auth.emails.brand_logo import render_brand_logo_png

PNG = b"\x89PNG\r\n\x1a\n" + b"data"


@pytest.fixture
def logo(tmp_path, monkeypatch):
    """The path the sender reads, pointed at a temp file that does not exist yet."""
    email_logo._load_custom_logo.cache_clear()
    path = tmp_path / "logo.png"
    monkeypatch.setattr(email_logo, "LOGO_PATH", path)
    monkeypatch.setattr(settings, "BRAND_COLOR", "#336699")
    yield path
    email_logo._load_custom_logo.cache_clear()


def test_the_default_path_is_the_web_apps_logo_file():
    assert email_logo.LOGO_PATH.parts[-3:] == ("frontend", "public", "logo.png")
    assert (email_logo.LOGO_PATH.parent / "favicon.svg").is_file()


def test_without_a_logo_file_the_generated_badge_is_used(logo, caplog):
    with caplog.at_level("WARNING"):
        assert email_logo.load_email_logo() == render_brand_logo_png("#336699")
    assert caplog.text == ""


def test_the_logo_file_is_used_and_a_replacement_needs_no_restart(logo):
    logo.write_bytes(PNG)
    assert email_logo.load_email_logo() == PNG
    logo.write_bytes(PNG + b"-v2")
    os.utime(logo, ns=(1, 2_000_000_000))
    assert email_logo.load_email_logo() == PNG + b"-v2"


@pytest.mark.parametrize("content", [PNG + b"x" * email_logo.MAX_LOGO_BYTES, b"<svg></svg>"], ids=["too_big", "not_png"])
def test_an_unusable_file_falls_back_to_the_badge_and_warns(logo, caplog, content):
    logo.write_bytes(content)
    with caplog.at_level("WARNING"):
        assert email_logo.load_email_logo() == render_brand_logo_png("#336699")
    assert "logo.png" in caplog.text
