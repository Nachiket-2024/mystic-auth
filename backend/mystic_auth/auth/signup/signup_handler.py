import asyncio
import time
import traceback

from fastapi import Request
from fastapi.responses import JSONResponse
from sqlalchemy.ext.asyncio import AsyncSession

from ...audit_log.audit_log_service import SIGNUP, log_security_event
from ...core.errors import AppError
from ...logging.logging_config import get_logger
from ..password_logic.password_service import password_service
from ..verify_account.account_verification_service import account_verification_service
from .signup_service import signup_service

logger = get_logger(__name__)

# Floor for the create-account/already-registered branch, measured against the
# dev stack: an existing email returns in ~75-95ms (hash only), a new one in
# ~95-135ms (hash plus the user insert, policy assignment, and verification
# email dispatch). That ~30-40ms gap is a real, reliably measurable
# enumeration channel since the response body is identical either way.
# Padding both branches up to this floor removes the signal; set well above
# the slower branch's measured ceiling so normal load doesn't exceed it and
# reintroduce the gap.
_MIN_SIGNUP_RESPONSE_SECONDS = 0.25


class SignupHandler:
    """Handles user signup: validation, account creation, and verification email dispatch."""

    @staticmethod
    async def handle_signup(
        name: str, email: str, password: str, db: AsyncSession | None = None, request: Request | None = None
    ):
        """
        Always returns the same generic response regardless of whether the
        account already existed. Returning a different status code or message
        for "email already registered" would let an attacker enumerate which
        emails have accounts on this site, the same reason
        password_reset_request_handler always returns a generic message too.
        """
        if not name or not email or not password:
            return JSONResponse(
                content={
                    "detail": "Name, email, and password are required",
                    "code": "NAME_EMAIL_PASSWORD_REQUIRED",
                },
                status_code=400
            )

        # Runs regardless of whether the email is already registered, so it
        # carries no enumeration signal: unlike the "email already
        # registered" case, telling a user their own chosen password is weak
        # doesn't reveal anything about other accounts.
        if not await password_service.validate_password_strength(password):
            return JSONResponse(
                content={
                    "detail": "Password does not meet minimum strength requirements",
                    "code": "PASSWORD_TOO_WEAK",
                },
                status_code=400
            )

        # Timed from here, not from handle_signup's start: the validation
        # checks above return before touching user_crud and carry no
        # enumeration signal of their own, so padding them would only slow
        # down a plain 400 for no reason.
        started_at = time.monotonic()
        try:
            # Role is hardcoded to UserRole.user inside signup_service, not passed here.
            user_created = await signup_service.signup(
                name=name,
                email=email,
                password=password,
                db=db
            )

            # Only send a verification email for a genuinely new account, never
            # for an email that's already registered, so repeated signup
            # attempts can't be used to spam an existing user's inbox.
            if user_created:
                await account_verification_service.send_verification_email(email)
                await log_security_event(SIGNUP, db, user_email=email, success=True, request=request)

            return JSONResponse(
                content={
                    "message": "If this email is not already registered, we've sent a verification link to it."
                },
                status_code=200
            )

        except AppError:
            # Overload (503 + Retry-After): nothing was created, so do not claim success.
            raise

        except Exception:
            logger.error("Error during signup logic:\n%s", traceback.format_exc())
            return JSONResponse(
                content={"detail": "Internal Server Error", "code": "INTERNAL_SERVER_ERROR"},
                status_code=500
            )

        finally:
            # Same floor regardless of which branch above returned, so an
            # overload/error path can't reopen the timing gap this closes.
            remaining = _MIN_SIGNUP_RESPONSE_SECONDS - (time.monotonic() - started_at)
            if remaining > 0:
                await asyncio.sleep(remaining)


signup_handler = SignupHandler()
