from fastapi import Request
from sqlalchemy.ext.asyncio import AsyncSession

from ..core.errors import AppError
from .context.request_context_builder import build_authorization_context
from .permissions import Permission
from .services.authorization_grant_guard import assert_authorized_to_grant
from .services.authorization_service import authorization_service

_RESOURCE_TYPE = "users"


async def caller_covers_target(
    caller_email: str, target_email: str, db: AsyncSession, context: dict | None = None, cache: dict | None = None
) -> bool:
    """True if the caller holds everything the target holds, from policies and
    direct grants, with a scope at least as wide. The comparison is the grant
    guard's: you may act on access only if you could have granted it. Anything
    it cannot prove counts as not covered.

    `cache` is shared across the targets of one bulk request, see
    assert_authorized_to_grant.
    """
    if caller_email == target_email:
        return True
    cache = {} if cache is None else cache
    for grant in await authorization_service.get_effective_policies(target_email, db):
        try:
            await assert_authorized_to_grant(
                caller_email, grant.actions or [], grant.resource_type, db,
                context=context, conditions=grant.conditions, cache=cache,
            )
        except AppError as error:
            if error.status_code != 403:
                raise
            return False
    return True


async def guard_privileged_target(current_user: dict, target_email: str, request: Request, db: AsyncSession) -> None:
    """Before a route changes another account (edit, role label, deactivate,
    purge, reactivate, passkey removal): the caller must cover the target's
    access, or hold users:manage_privileged. Otherwise a narrow management
    permission would reach accounts with more access than its holder.

    Only access decides this, never `role`. The system account has its own
    unconditional guard at each call site, applied before this one.
    """
    context = build_authorization_context(request)
    if await caller_covers_target(current_user["email"], target_email, db, context=context):
        return

    await authorization_service.require(
        user_email=current_user["email"],
        action=Permission.USERS_MANAGE_PRIVILEGED.value,
        resource_type=_RESOURCE_TYPE,
        db=db,
        context=context,
    )
