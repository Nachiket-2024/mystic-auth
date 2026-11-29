import traceback

from fastapi import Request
from fastapi.responses import RedirectResponse
from sqlalchemy.ext.asyncio import AsyncSession

from ...audit_log.audit_log_service import (
    OAUTH2_LOGIN_SUCCESS,
    OAUTH2_STATE_MISMATCH,
    log_security_event,
)
from ...core.settings import settings
from ...error_monitoring.sentry_service import capture_security_alert
from ...logging.logging_config import get_logger
from ..passkeys.passkey_google_step_up_handler import passkey_google_step_up_handler
from ..token_logic.token_cookie_handler import token_cookie_handler
from ..token_logic.token_schema import TokenPairResponseSchema
from .oauth2_service import OAUTH2_STATE_TTL_SECONDS, OAuth2LoginRejected, oauth2_service

logger = get_logger(__name__)


class OAuth2LoginHandler:
    """Drives the Google OAuth2 login flow: initiation and callback handling."""

    def __init__(self):
        self.oauth2_service = oauth2_service

    @staticmethod
    async def _log_state_rejection(db: AsyncSession | None, request: Request | None, reason: str) -> None:
        """Audit-logs and alerts on an OAuth2 callback rejected before any
        account identity is known (state/cookie mismatch or an
        invalid/expired state). user_email is always None here - unlike
        OAUTH2_LOGIN_SUCCESS/success=False, which fires only once a real
        target email exists. A log line alone would be invisible in both the
        audit-log UI and Bugsink, so a burst of these from one IP
        (state-replay/CSRF probing) would leave no queryable record."""
        try:
            await log_security_event(
                OAUTH2_STATE_MISMATCH, db, user_email=None, success=False, request=request,
                metadata={"reason": reason},
            )
            await capture_security_alert(OAUTH2_STATE_MISMATCH, metadata={"reason": reason})
        except Exception:
            logger.warning("Failed to log OAuth2 state rejection:\n%s", traceback.format_exc())

    @staticmethod
    def _redirect_to_login_clearing_state(error_code: str | None = None) -> RedirectResponse:
        # Every rejection branch below issues this same redirect; clearing the
        # short-lived oauth_state cookie here (not just on the success path)
        # keeps a cancelled/failed login from leaving it in the browser until
        # its own max_age expiry. error_code, when given, is surfaced as
        # ?error=<code> so the frontend can translate and display a real
        # reason (see OAuth2LoginButton.tsx) instead of a silent redirect.
        url = f"{settings.FRONTEND_BASE_URL}/login"
        if error_code:
            url += f"?error={error_code}"
        response = RedirectResponse(url=url)
        response.delete_cookie("oauth_state", httponly=True, secure=settings.secure_cookies, samesite="lax")
        return response

    async def handle_oauth2_login_initiate(self) -> RedirectResponse:
        try:
            state, code_challenge = await self.oauth2_service.generate_and_store_state()
            auth_url = self.oauth2_service.build_authorization_url(state, code_challenge)

            # SameSite=Lax (not Strict) is required here: this cookie must still be
            # sent when Google redirects the browser back to our callback as a
            # top-level cross-site navigation, which Strict cookies would be
            # dropped from.
            response = RedirectResponse(url=auth_url)
            response.set_cookie(
                key="oauth_state",
                value=state,
                httponly=True,
                secure=settings.secure_cookies,
                samesite="lax",
                max_age=OAUTH2_STATE_TTL_SECONDS,
            )
            return response

        except Exception:
            logger.error("Error initiating OAuth2 login:\n%s", traceback.format_exc())
            return RedirectResponse(url=f"{settings.FRONTEND_BASE_URL}/login")

    async def handle_oauth2_callback(
        self,
        code: str | None,
        state: str | None,
        oauth_state_cookie: str | None,
        error: str | None = None,
        db: AsyncSession | None = None,
        request: Request | None = None,
    ) -> RedirectResponse:
        """
        code/state come from Google's redirect query params; error is Google's
        error code (e.g. "access_denied" when the user cancels the consent
        screen). oauth_state_cookie is the state value stored in the short-lived
        cookie set during login initiation, compared against state to guard
        against CSRF/session fixation.
        """
        try:
            # Reject immediately on a provider-reported error (e.g. cancelled
            # consent) or a missing authorization code, before touching
            # state/Valkey at all, since neither exists meaningfully in this case.
            if error or not code:
                cancelled = await self.oauth2_service.consume_step_up_context(state) if state else None
                if state and cancelled:
                    await self.oauth2_service.consume_state(state)
                    return passkey_google_step_up_handler.return_to_settings("OAUTH_CANCELLED", cancelled.get("tab", "passkeys"))
                # `error` comes straight from the query string: strip CR/LF so it
                # cannot forge extra log lines.
                safe_error = (error or "").replace("\r", "").replace("\n", "")
                logger.info("OAuth2 callback did not complete: error=%s, code_present=%s", safe_error, bool(code))
                return self._redirect_to_login_clearing_state("OAUTH_CANCELLED")

            if not state or not oauth_state_cookie or state != oauth_state_cookie:
                logger.warning("OAuth2 callback rejected: state/cookie mismatch")
                await self._log_state_rejection(db, request, "state/cookie mismatch")
                return self._redirect_to_login_clearing_state("OAUTH_STATE_INVALID")

            code_verifier = await self.oauth2_service.consume_state(state)
            if not code_verifier:
                logger.warning("OAuth2 callback rejected: invalid or expired state")
                await self._log_state_rejection(db, request, "invalid or expired state")
                return self._redirect_to_login_clearing_state("OAUTH_STATE_INVALID")

            step_up_context = await self.oauth2_service.consume_step_up_context(state)
            if step_up_context:
                # A passkey step-up never logs in, creates, or links accounts.
                return await passkey_google_step_up_handler.handle_callback(
                    step_up_context, code, code_verifier, db, request
                )

            redirect_uri = settings.GOOGLE_REDIRECT_URI

            token_data = await self.oauth2_service.exchange_code_for_tokens(
                code,
                client_id=settings.GOOGLE_CLIENT_ID,
                client_secret=settings.GOOGLE_CLIENT_SECRET,
                redirect_uri=redirect_uri,
                code_verifier=code_verifier,
            )

            if not token_data or "access_token" not in token_data:
                return self._redirect_to_login_clearing_state("OAUTH_LOGIN_FAILED")

            access_token_google = token_data["access_token"]

            user_info = await self.oauth2_service.get_user_info(access_token_google)

            if not user_info or "email" not in user_info:
                return self._redirect_to_login_clearing_state("OAUTH_LOGIN_FAILED")

            # Account creation/linking is keyed entirely on email, so an
            # unverified address would let an attacker with an inbox-less
            # Google account take over an existing account of the same
            # email. Treat a missing field as False, not as trusted.
            if not user_info.get("email_verified"):
                logger.warning(
                    "OAuth2 callback rejected: unverified Google email for %s",
                    user_info.get("email"),
                )
                return self._redirect_to_login_clearing_state("OAUTH_EMAIL_NOT_VERIFIED")

            # login_or_create_user raises OAuth2LoginRejected for rejections
            # with a specific reason (deactivated account, system account)
            # and returns None otherwise. The audit entry must reflect that
            # outcome, or a blocked takeover attempt would read as a normal
            # login in the audit trail.
            try:
                jwt_tokens_dict = await self.oauth2_service.login_or_create_user(db, user_info, request=request)
            except OAuth2LoginRejected as rejection:
                await log_security_event(
                    OAUTH2_LOGIN_SUCCESS,
                    db,
                    user_email=user_info.get("email"),
                    success=False,
                    request=request,
                )
                return self._redirect_to_login_clearing_state(rejection.code)

            if not jwt_tokens_dict:
                await log_security_event(
                    OAUTH2_LOGIN_SUCCESS,
                    db,
                    user_email=user_info.get("email"),
                    success=False,
                    request=request,
                )
                return self._redirect_to_login_clearing_state("OAUTH_LOGIN_FAILED")

            await log_security_event(
                OAUTH2_LOGIN_SUCCESS,
                db,
                user_email=user_info.get("email"),
                success=True,
                request=request,
            )

            jwt_tokens = TokenPairResponseSchema(**jwt_tokens_dict)
            if not jwt_tokens or not jwt_tokens.access_token:
                return self._redirect_to_login_clearing_state("OAUTH_LOGIN_FAILED")

            response = RedirectResponse(url=f"{settings.FRONTEND_BASE_URL}/dashboard")

            token_cookie_handler.set_tokens_in_cookies(response, jwt_tokens)
            response.delete_cookie("oauth_state", httponly=True, secure=settings.secure_cookies, samesite="lax")

            return response

        except Exception:
            logger.error("Error handling OAuth2 callback:\n%s", traceback.format_exc())
            return self._redirect_to_login_clearing_state("OAUTH_LOGIN_FAILED")


oauth2_login_handler = OAuth2LoginHandler()
