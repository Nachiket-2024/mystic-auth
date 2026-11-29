from fastapi import APIRouter, Cookie, Depends, Request, Response, status
from sqlalchemy.ext.asyncio import AsyncSession

from ...auth.passkeys.passkey_step_up_handler import passkey_step_up_handler
from ...auth.password_logic.password_service import password_service
from ...auth.security.rate_limiting.rate_limiter_service import rate_limiter_service
from ...auth.token_logic.jwt_service import jwt_service
from ...auth.token_logic.token_cookie_handler import token_cookie_handler
from ...authorization.dependencies.authorization_dependency import require_authorization
from ...authorization.permissions import Permission
from ...core.errors import AppError
from ...database.connection import database
from ...user.user_crud_collector import user_crud
from ...user.user_crud_modules.user_update_payload_preparation import prepare_update_data

# UserRole is only used for the system-account guard on self-delete, same
# resource-protection reasoning as user_lifecycle_routes.py's identical
# import comment: it's metadata, not a caller-authorization decision.
from ...user.user_model import UserRole
from ...user.user_schema import UserRead, UserSelfDeleteRequest, UserSelfUpdateResponse, UserUpdate
from ...user.user_self_update_service import apply_self_update
from ...user_lifecycle.account_deletion_confirm_handler import account_deletion_confirm_handler
from ...user_lifecycle.account_deletion_confirm_schema import AccountDeleteConfirmSchema
from ...user_lifecycle.account_deletion_service import account_deletion_service
from ...user_lifecycle.user_self_deletion_service import finalize_self_deletion
from ..get_or_404.get_or_404 import get_or_404

# Self-service endpoints only (acting on current_user, never a
# path-parameterized user_email), so this router is never gated by anything
# beyond users:read_own/update_own. Kept separate from
# user_management_routes.py so the two permission tiers can't accidentally
# share a route by being defined in the same file.
router = APIRouter(prefix="/users", tags=["Users"])

_RESOURCE_TYPE = "users"


@router.get("/me", response_model=UserRead)
async def get_my_profile(
    current_user: dict = Depends(require_authorization(Permission.USERS_READ_OWN.value, _RESOURCE_TYPE)),
    db: AsyncSession = Depends(database.get_session)
):
    email = current_user["email"]
    user = await get_or_404(user_crud.get_by_email(email, db), "User not found", code="USER_NOT_FOUND")
    return user


@router.put("/me", response_model=UserSelfUpdateResponse)
async def update_my_profile(
    update_data: UserUpdate,
    request: Request,
    response: Response,
    current_user: dict = Depends(require_authorization(Permission.USERS_UPDATE_OWN.value, _RESOURCE_TYPE)),
    db: AsyncSession = Depends(database.get_session),
    access_token: str = Cookie(None),
):
    email = current_user["email"]
    user = await get_or_404(user_crud.get_by_email(email, db), "User not found", code="USER_NOT_FOUND")

    # A stolen access-token cookie (e.g. via XSS) is otherwise enough to
    # permanently lock the legitimate owner out by just setting a new
    # password: no proof of the old one required. Skipped for an
    # OAuth-only account (hashed_password is None) setting a password for
    # the first time, since there's nothing yet to confirm against; that
    # needs the passkey step-up instead (a recent login, a passkey or
    # Google), or the new password could be used to pass the step-up.
    if update_data.password is not None and user.hashed_password is None:
        await passkey_step_up_handler.require_step_up(email, access_token, db)
    if update_data.password is not None and user.hashed_password is not None:
        await passkey_step_up_handler.verify_current_password(
            user, update_data.current_password, "change_password", request, db
        )
        # Match password reset behavior: no-op password changes should not
        # succeed or revoke sessions.
        if await password_service.verify_password(update_data.password, user.hashed_password):
            raise AppError(
                status_code=status.HTTP_400_BAD_REQUEST,
                code="PASSWORD_MUST_DIFFER_FROM_CURRENT",
                detail="New password must be different from the current password",
            )

    prepared_data = await prepare_update_data(update_data)
    payload = await jwt_service.decode_payload(access_token) if access_token else None
    updated_user, sessions_revoked = await apply_self_update(
        user, prepared_data, payload.get("chain") if payload else None, request, response, db
    )

    response_payload = UserSelfUpdateResponse.model_validate(updated_user)
    response_payload.sessions_revoked = sessions_revoked
    return response_payload


@router.delete("/me")
async def delete_my_account(
    delete_request: UserSelfDeleteRequest,
    request: Request,
    response: Response,
    current_user: dict = Depends(require_authorization(Permission.USERS_UPDATE_OWN.value, _RESOURCE_TYPE)),
    db: AsyncSession = Depends(database.get_session),
):
    """
    Self-service soft delete: is_active=False + deleted_at=now, same
    mechanics as delete_any_user (user_lifecycle_routes.py), just acting on
    current_user's own row. Deliberately does NOT purge: permanent removal
    only happens via the scheduled grace-period job
    (procrastinate_tasks/account_purge_tasks.py) or a management purge's separate
    users:purge action, never synchronously here.

    An account with a password re-authenticates and is deleted immediately
    in this same request. An OAuth-only account (hashed_password is None)
    has no password to re-confirm with, so a stolen access-token cookie
    alone can't prove intent here; see account_deletion_service.py for its
    async, email-confirmed equivalent instead.
    """
    email = current_user["email"]
    user = await get_or_404(user_crud.get_by_email(email, db), "User not found", code="USER_NOT_FOUND")

    if user.role == UserRole.system:
        raise AppError(
            status_code=status.HTTP_403_FORBIDDEN,
            code="SYSTEM_USER_CANNOT_BE_DELETED",
            detail="System user cannot be deleted"
        )

    if user.hashed_password is not None:
        # Re-authentication: proves whoever is holding this session's
        # cookies is actually the account owner, same rationale (and same
        # reused hashing call) as the current-password gate on a
        # self-service password change above.
        await passkey_step_up_handler.verify_current_password(
            user, delete_request.current_password, "delete_account", request, db
        )

        await finalize_self_deletion(user, db, request=request)

        # The session was just revoked server-side above; without also
        # clearing these cookies the browser keeps holding now-dead ones,
        # same as logout_handler.py's own cookie clearing.
        token_cookie_handler.clear_tokens_from_cookies(response)

        return {"detail": "Your account has been deleted"}

    # OAuth-only: nothing to synchronously re-confirm with, so this doesn't
    # delete yet - it sends a confirmation link and leaves the account (and
    # this session) untouched until POST /users/me/confirm-delete redeems it.
    await account_deletion_service.send_deletion_email(user, db)

    return {
        "detail": "Check your email to confirm deleting your account",
        "confirmation_required": True,
    }


# POST with the token in the body, not a GET query param (same reasoning as
# /auth/verify-account): a token in a URL ends up in browser history, access
# logs, and Referer headers. Unauthenticated by design, same trust model as
# POST /auth/password-reset/confirm: the signed, single-use token is the
# proof of intent, so this link must work from whatever device/browser the
# caller opened their email in, not just the one that requested deletion.
@router.post("/me/confirm-delete")
@rate_limiter_service.rate_limited("account_delete_confirm")
async def confirm_delete_my_account(
    payload: AccountDeleteConfirmSchema, request: Request, db: AsyncSession = Depends(database.get_session)
):
    return await account_deletion_confirm_handler.handle_confirm_delete(payload.token, db=db, request=request)
