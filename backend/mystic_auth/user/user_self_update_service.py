from fastapi import Request, Response
from sqlalchemy.ext.asyncio import AsyncSession

from ..audit_log.audit_log_service import USER_FIELDS_UPDATED, log_security_event
from ..auth.refresh_token_logic.refresh_token_service import refresh_token_service
from ..auth.token_logic.jwt_service import jwt_service
from ..auth.token_logic.token_cookie_handler import token_cookie_handler
from ..auth.token_logic.token_schema import TokenPairResponseSchema
from ..auth.token_logic.token_version_store import TokenVersionUnavailableError
from ..logging.logging_config import get_logger
from ..user_session.session_service import session_service
from .user_crud_collector import user_crud
from .user_model import User

logger = get_logger(__name__)


async def apply_self_update(
    user: User, prepared_data: dict, chain_id: str | None, request: Request, response: Response, db: AsyncSession
) -> tuple[User, bool | None]:
    """Writes the caller's own change. Authorization and identity checks are the caller's job.

    Returns the user and `sessions_revoked`: None when the password did not change,
    False when it did but the other sessions could not be revoked.
    """
    email = user.email
    updated_user = await user_crud.update(db_obj=user, update_data=prepared_data, db=db)
    if "hashed_password" not in prepared_data:
        return updated_user, None

    # Old credentials may be compromised, so revoke other sessions. The current
    # chain proved who it is, so keep it and reissue its tokens. The password
    # write stands even if revoking fails; the caller is told instead.
    sessions_revoked = True
    try:
        if chain_id:
            await refresh_token_service.revoke_all_tokens_for_user_except_chain(email, chain_id, db)
        else:
            await refresh_token_service.revoke_all_tokens_for_user(email, db)
    except TokenVersionUnavailableError:
        sessions_revoked = False
        logger.error("Could not confirm other-session revocation on password change for %s", email)

    if chain_id:
        new_access_token = await jwt_service.create_access_token(email, chain_id)
        new_refresh_token = await jwt_service.create_refresh_token(email, chain_id)
        token_cookie_handler.set_tokens_in_cookies(
            response,
            TokenPairResponseSchema(access_token=new_access_token, refresh_token=new_refresh_token),
        )

        # Keep Manage Sessions in sync without changing create_refresh_token's API.
        new_refresh_payload = await jwt_service.decode_payload(new_refresh_token)
        if new_refresh_payload and new_refresh_payload.get("jti") and new_refresh_payload.get("exp"):
            await session_service.rotate_session_by_chain(
                db, chain_id, new_refresh_payload["jti"], new_refresh_payload["exp"], email=email
            )

    await log_security_event(
        USER_FIELDS_UPDATED,
        db,
        user_email=email,
        request=request,
        metadata={"updated_by": email, "fields": sorted(prepared_data), "sessions_revoked": sessions_revoked},
    )
    return updated_user, sessions_revoked
