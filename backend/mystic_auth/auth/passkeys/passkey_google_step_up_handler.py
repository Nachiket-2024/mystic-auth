import traceback
from urllib.parse import quote

from fastapi import Request, Response, status
from fastapi.responses import RedirectResponse
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from ...audit_log.audit_log_service import PASSKEY_STEP_UP_FAILURE, log_security_event
from ...authorization.context.request_context_builder import build_authorization_context
from ...authorization.permissions import Permission
from ...authorization.services.authorization_service import authorization_service
from ...core.errors import AppError
from ...core.settings import settings
from ...logging.logging_config import get_logger
from ...user.user_crud_collector import user_crud
from ...user.user_crud_modules.user_update_payload_preparation import prepare_update_data
from ...user.user_model import User
from ...user.user_schema import UserUpdate
from ...user.user_self_update_service import apply_self_update
from ...user_session.session_model import UserSession
from ..current_user.current_user_handler import current_user_handler
from ..oauth2.oauth2_service import OAUTH2_STATE_TTL_SECONDS, oauth2_service
from .passkey_step_up_handler import passkey_step_up_handler

logger = get_logger(__name__)


class PasskeyGoogleStepUpHandler:
    """Google re-authentication that unlocks passkey changes and setting a first
    password, for accounts with no password. A normal OAuth2 round trip, except the stored state carries a
    step-up context, so the shared callback hands the result here instead of
    logging anyone in. Flow and security notes: docs/mystic_auth/authentication/passkeys.md."""

    @staticmethod
    def return_to_settings(result: str, tab: str = "passkeys") -> RedirectResponse:
        """Back to the tab that asked. `result` is "ok" or an error code the frontend translates."""
        tab = "password" if tab == "password" else "passkeys"  # never echo other input into the URL
        response = RedirectResponse(url=f"{settings.FRONTEND_BASE_URL}/account-settings?tab={tab}&stepup={result}")
        response.delete_cookie("oauth_state", httponly=True, secure=settings.secure_cookies, samesite="lax")
        return response

    @staticmethod
    async def _google_url(context: dict[str, str]) -> tuple[str, str]:
        """(state, URL). `prompt=login` makes Google ask again even if its own
        session is still warm, so this is a real re-check and not a silent redirect."""
        state, code_challenge = await oauth2_service.generate_and_store_state(step_up_context=context)
        hint = quote(context["email"], safe="")
        return state, oauth2_service.build_authorization_url(state, code_challenge, f"&prompt=login&login_hint={hint}")

    @staticmethod
    def _set_state_cookie(response: Response, state: str) -> None:
        # Lax, not Strict: the cookie must survive Google's cross-site redirect back to the callback.
        response.set_cookie(
            key="oauth_state",
            value=state,
            httponly=True,
            secure=settings.secure_cookies,
            samesite="lax",
            max_age=OAUTH2_STATE_TTL_SECONDS,
        )

    async def initiate(self, access_token: str | None, db: AsyncSession) -> RedirectResponse:
        try:
            if not access_token:
                return self.return_to_settings("PASSKEY_STEP_UP_FAILED")
            current = await current_user_handler.get_current_user(access_token, db=db)
            context = await passkey_step_up_handler.google_step_up_context(current["email"], access_token, db)
            state, url = await self._google_url(context)
            response = RedirectResponse(url=url)
            self._set_state_cookie(response, state)
            return response
        except Exception:
            logger.info("Google step-up could not start:\n%s", traceback.format_exc())
            return self.return_to_settings("PASSKEY_STEP_UP_FAILED")

    async def initiate_with_password(
        self, email: str, access_token: str, password: str, response: Response, db: AsyncSession
    ) -> dict[str, str]:
        """For a first password typed before the Google check. Only its hash is kept,
        with the single-use OAuth state, and the callback saves it."""
        context = await passkey_step_up_handler.google_step_up_context(email, access_token, db)
        user = await user_crud.get_by_email(email, db)
        if user is None or user.hashed_password is not None:
            raise AppError(
                status_code=status.HTTP_400_BAD_REQUEST,
                code="FIRST_PASSWORD_ALREADY_SET",
                detail="This account already has a password.",
            )
        prepared = await prepare_update_data(UserUpdate(password=password))
        context.update(tab="password", password_hash=prepared["hashed_password"])
        state, url = await self._google_url(context)
        self._set_state_cookie(response, state)
        return {"authorization_url": url}

    @staticmethod
    async def _save_first_password(
        context: dict[str, str], user: User, request: Request, response: Response, db: AsyncSession
    ) -> str:
        """Same permission check and side effects as PUT /users/me. Returns the result code."""
        await authorization_service.require(
            user_email=user.email,
            action=Permission.USERS_UPDATE_OWN.value,
            resource_type="users",
            db=db,
            context=build_authorization_context(request),
        )
        # Re-read under a lock: the session may have been revoked, or a password
        # set, while the browser was at Google.
        locked = await db.scalar(
            select(User).where(User.id == user.id).with_for_update().execution_options(populate_existing=True)
        )
        live_session = await db.scalar(
            select(UserSession.id).where(
                UserSession.user_id == user.id,
                UserSession.chain_id == context["chain"],
                UserSession.revoked_at.is_(None),
            )
        )
        if locked is None or not locked.is_active or locked.hashed_password is not None or live_session is None:
            await db.rollback()
            return "PASSKEY_STEP_UP_FAILED"
        _, sessions_revoked = await apply_self_update(
            locked, {"hashed_password": context["password_hash"]}, context["chain"], request, response, db
        )
        return "password_saved" if sessions_revoked else "password_saved_sessions_kept"

    async def handle_callback(
        self, context: dict[str, str], code: str, code_verifier: str, db: AsyncSession | None, request: Request | None
    ) -> RedirectResponse:
        tab = context.get("tab", "passkeys")
        try:
            if db is None or request is None:
                return self.return_to_settings("PASSKEY_STEP_UP_FAILED", tab)
            token_data = await oauth2_service.exchange_code_for_tokens(
                code,
                client_id=settings.GOOGLE_CLIENT_ID,
                client_secret=settings.GOOGLE_CLIENT_SECRET,
                redirect_uri=settings.GOOGLE_REDIRECT_URI,
                code_verifier=code_verifier,
            )
            if not token_data or "access_token" not in token_data:
                return self.return_to_settings("OAUTH_LOGIN_FAILED", tab)
            user_info = await oauth2_service.get_user_info(token_data["access_token"])
            if not user_info or "email" not in user_info:
                return self.return_to_settings("OAUTH_LOGIN_FAILED", tab)
            if not user_info.get("email_verified"):
                return self.return_to_settings("OAUTH_EMAIL_NOT_VERIFIED", tab)

            user = await user_crud.get_by_email(context["email"], db)
            same_account = user_info["email"].strip().casefold() == context["email"].strip().casefold()
            if user is None or not user.is_active or not same_account:
                await log_security_event(
                    PASSKEY_STEP_UP_FAILURE,
                    db,
                    user_email=context["email"],
                    success=False,
                    request=request,
                    metadata={"method": "google", "attempted_action": "confirm_identity"},
                )
                return self.return_to_settings("PASSKEY_STEP_UP_FAILED", tab)

            await passkey_step_up_handler.record_step_up(context["chain"], user, "google", request, db)
            if "password_hash" not in context:
                return self.return_to_settings("ok", tab)
            response = self.return_to_settings("ok", tab)
            result = await self._save_first_password(context, user, request, response, db)
            response.headers["location"] = self.return_to_settings(result, tab).headers["location"]
            return response
        except AppError as error:
            return self.return_to_settings(error.code, tab)
        except Exception:
            logger.error("Error handling Google step-up callback:\n%s", traceback.format_exc())
            return self.return_to_settings("PASSKEY_STEP_UP_FAILED", tab)


passkey_google_step_up_handler = PasskeyGoogleStepUpHandler()
