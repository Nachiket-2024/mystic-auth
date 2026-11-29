from time import perf_counter

from starlette.middleware.base import BaseHTTPMiddleware
from starlette.types import ASGIApp

from ..logging.logging_config import get_logger

logger = get_logger()


class LoggingMiddleware(BaseHTTPMiddleware):
    """Logs each HTTP request and its response status and duration."""

    def __init__(self, app: ASGIApp) -> None:
        super().__init__(app)

    async def dispatch(self, request, call_next):
        request_path = request.url.path
        started_at = perf_counter()
        request_context = {
            "http_method": request.method,
            "http_path": request_path,
        }
        logger.info("Incoming request", extra=request_context)

        # Exceptions propagate to the global handler in main.py, which logs the
        # traceback and returns the 500 response.
        response = await call_next(request)
        duration_ms = round((perf_counter() - started_at) * 1000, 2)
        logger.info(
            "Response",
            extra={**request_context, "http_status": response.status_code, "duration_ms": duration_ms},
        )
        return response
