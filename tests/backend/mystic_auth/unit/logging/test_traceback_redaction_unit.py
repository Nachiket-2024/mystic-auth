# Emails quoted inside exception tracebacks must not reach any log sink.
import io
import logging

from pythonjsonlogger import json as jsonlogger

from backend.mystic_auth.logging.logging_config import (
    PiiRedactionFilter,
    get_startup_logger,
)


def _log_failure(formatter: logging.Formatter) -> tuple[str, logging.LogRecord]:
    output = io.StringIO()
    handler = logging.StreamHandler(output)
    handler.setFormatter(formatter)
    handler.addFilter(PiiRedactionFilter())
    seen: list[logging.LogRecord] = []
    spy = logging.Handler()
    spy.emit = seen.append
    logger = logging.Logger("traceback-redaction")
    logger.addHandler(handler)
    logger.addHandler(spy)
    try:
        raise ValueError("Key (email)=(victim@example.org) already exists")
    except ValueError:
        logger.warning("write failed", exc_info=True)
    return output.getvalue(), seen[0]


def test_traceback_is_redacted_in_console_and_json_output():
    for formatter in (logging.Formatter("%(message)s"), jsonlogger.JsonFormatter("%(message)s")):
        text, original = _log_failure(formatter)

        assert "victim@example.org" not in text
        assert "<email:" in text
        assert "ValueError" in text
        # Other consumers still get the live exception object.
        assert original.exc_info is not None


def test_startup_logger_redacts_too():
    handler = get_startup_logger("startup-redaction-probe").handlers[0]

    assert any(isinstance(item, PiiRedactionFilter) for item in handler.filters)
