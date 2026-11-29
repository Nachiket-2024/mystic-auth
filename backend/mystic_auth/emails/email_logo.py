"""The image shown at the top of transactional emails.

A project with its own logo saves it as frontend/public/logo.png, the same file
the web app shows. Without it, a badge is drawn from BRAND_COLOR (brand_logo.py).
Mail clients block remote and data: images, so the file is attached to each
message. The backend image and the dev Compose mounts provide it at this path.
"""
from functools import lru_cache
from pathlib import Path

from ..core.settings import settings
from ..logging.logging_config import get_logger
from .brand_logo import render_brand_logo_png

logger = get_logger(__name__)

# Three levels up is the repository root on a host, and "/" inside a container.
LOGO_PATH = Path(__file__).resolve().parents[3] / "frontend" / "public" / "logo.png"
MAX_LOGO_BYTES = 256 * 1024
_PNG_SIGNATURE = b"\x89PNG\r\n\x1a\n"


@lru_cache(maxsize=4)
def _load_custom_logo(path: Path, mtime_ns: int) -> bytes | None:
    """The file's bytes, or None (with a warning) if it is unusable.

    mtime_ns is part of the cache key so replacing the file is picked up without a restart.
    """
    try:
        data = path.read_bytes()
    except OSError as exc:
        logger.warning("%s cannot be read (%s); emails use the generated badge", path, exc.__class__.__name__)
        return None
    if len(data) > MAX_LOGO_BYTES:
        logger.warning("%s is larger than %d bytes; emails use the generated badge", path, MAX_LOGO_BYTES)
        return None
    if not data.startswith(_PNG_SIGNATURE):
        logger.warning("%s is not a PNG; emails use the generated badge", path)
        return None
    return data


def load_email_logo() -> bytes:
    """PNG bytes to attach inline as cid:brand-logo."""
    try:
        mtime_ns = LOGO_PATH.stat().st_mtime_ns
    except FileNotFoundError:
        return render_brand_logo_png(settings.BRAND_COLOR)
    except OSError:
        mtime_ns = -1
    return _load_custom_logo(LOGO_PATH, mtime_ns) or render_brand_logo_png(settings.BRAND_COLOR)
