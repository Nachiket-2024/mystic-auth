# The Rate Limits page filters by exact endpoint name, so its fixed list must
# hold every name the backend limits.
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[6]
LIST_FILE = ROOT / "frontend/src/mystic_auth/rate_limits/rateLimitEndpoints.ts"


def test_the_filter_list_matches_every_rate_limited_endpoint():
    backend = {
        name
        for source in (ROOT / "backend/mystic_auth").rglob("*.py")
        for name in re.findall(r'^@rate_limiter_service\.rate_limited\(\s*"(\w+)"', source.read_text(), re.MULTILINE)
    }
    # login_lock is written by the login handler, not through the decorator.
    backend.add("login_lock")
    body = LIST_FILE.read_text().split("RATE_LIMIT_ENDPOINTS = [")[1].split("]")[0]

    assert sorted(re.findall(r'"(\w+)"', body)) == sorted(backend)
