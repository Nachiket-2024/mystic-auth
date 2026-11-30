# Authentication Flows
---

*New to a term here? See the [Authentication & Sessions Glossary](../glossary/authentication.md).*

Covers the JWT/cookie mechanics shared by every flow, refresh-token rotation, and current-session
lookups. Each user-facing flow has its own doc, split out so every flow gets its own diagram
instead of competing for space in one long page:

- [Signup and Email Verification](signup-and-verification.md)
- [Login](login.md)
- [Logout and Logout-All](logout.md)
- [Password Reset and Password Change](password-reset.md)
- [Google OAuth2 / PKCE](oauth2-pkce.md)
- [Passkeys](passkeys.md): optional discoverable credentials, account management, and relying-party configuration
- [Session Management](session-management/README.md): active-session tracking, refresh-token rotation mirror, real-time revocation push
- [Account Deletion and Purge](account-deletion/README.md)

For *authorization* (what an authenticated caller is allowed to do, once identified), see
[../authorization/architecture/README.md](../authorization/architecture/README.md).

---

## Tokens and cookies

Every session is a pair of JWTs, delivered as httpOnly cookies: never readable by frontend JavaScript, never stored in `localStorage`/Zustand (see `frontend/src/mystic_auth/store/authStore.ts`, which holds only the profile/permissions `GET /auth/me` returns, not tokens).

| Cookie | Path | Attributes | Purpose |
|---|---|---|---|
| `access_token` | `/` | `httponly`, `secure` outside development, `samesite=Strict` | Sent on every request; verified by `get_current_user` on each one (see below). |
| `refresh_token` | `/auth` (scoped; never sent to non-auth routes) | `httponly`, `secure` outside development, `samesite=Strict` | Only used to mint a new token pair via `POST /auth/refresh/`. |

The development Docker stack uses plain HTTP, so `ENVIRONMENT=development` deliberately
omits `Secure`; browsers otherwise reject the cookies before they can be sent. Local-prod
and production stacks use HTTPS and set `Secure`.

Expiry is configured via `ACCESS_TOKEN_EXPIRE_MINUTES`/`REFRESH_TOKEN_EXPIRE_MINUTES` (`env/mystic_auth/.env.dev.example`) and encoded in each JWT's own `exp` claim. The cookie's `max_age` is a separate, independent browser-side hint, not the source of truth; a request with an expired-but-not-yet-cookie-cleared token is still rejected by signature/`exp` verification (`jwt_service.verify_token`).

**Claims**: `email`, `type` (`"access"` or `"refresh"`; a refresh token can never be used where an access token is expected, and vice versa), `jti` (unique ID, used for durable refresh-token single-use claims; see below), `chain` (stable per-login-session id, see [Session Management](session-management/README.md#source-of-truth)), `exp`, `iss`/`aud` (`JWT_ISSUER`/`JWT_AUDIENCE`, `.env`, typically both `BACKEND_BASE_URL`; distinguishes this deployment's tokens from any other service/environment that happens to share `SECRET_KEY`). Signed with `HS256` using `SECRET_KEY` (`.env`, required, no default). Deliberately no `role` claim: role is display-only metadata, resolved fresh from the database on every request (alongside PBAC permissions) rather than trusted from a token that could go stale, see [Authorization Model](../authorization/architecture/README.md).

`verify_token` checks `iss`/`aud` itself (`has_valid_issuer_and_audience`), not PyJWT's own `issuer=`/`audience=` kwargs. Both claims must be present and exactly match the configured `JWT_ISSUER` and `JWT_AUDIENCE`; tokens minted before those claims were added are rejected and the user must sign in again. Access and refresh tokens must also include `email`, `chain`, `jti`, `account_ver`, and `chain_ver`. Missing or malformed version claims are rejected instead of being filled from current server state, because doing so could let a token minted before revocation survive a logout or session revoke.

---

## Refresh token rotation

`POST /auth/refresh/` -> `refresh_token_service.refresh_tokens`:

```mermaid
%%{init: {"themeVariables": {"lineColor": "#334155"}} }%%
flowchart TD
    A["POST /auth/refresh/"] --> B["Decode refresh token claims (once)"]
    B --> C{"account_ver/chain_ver<br/>still current?"}
    C -- "no (stale)" --> S["Reject - simply invalid,<br/>not treated as reuse"]
    C -- "yes" --> D{"jti already<br/>claimed?"}
    D -- "yes (reused/stolen)" --> E["Bump that chain's version"]
    E --> F["Log at critical"]
    D -- "no (clean)" --> G["Claim jti, issue new<br/>access + refresh pair<br/>(same chain_id)"]
    linkStyle default stroke:#334155,stroke-width:2px
```
---

1. Decode the refresh token's claims once.
2. **Version check first**: if the token's embedded `account_ver`/`chain_ver` has already fallen behind the durable PostgreSQL version after logout, logout-all, password change, or a targeted Manage Sessions revoke, it is rejected as stale. Valkey only caches these versions. This runs *before* the reuse check below, so an intentionally ended session is not treated as suspected theft.
3. **Reuse detection**: refresh tokens are still single-use, enforced by an atomic per-`jti` claim (`claim_jti_for_rotation`), independent of the version check above. If a token whose `jti` is *already* claimed is presented again, a same-IP retry within the configured grace window is rejected without minting another pair or revoking the first request's chain. Older or cross-IP reuse bumps that token's own `chain_ver` (`revoke_chain_for_user`) and logs the incident at `critical`. Tokens without the required chain/version claims are rejected before reuse detection. See [Session Management](session-management/token-lifecycle.md#rotation-chains-and-reuse-detection) for why revocation stays scoped to the compromised chain instead of every session on the account.
4. On a clean (non-reused, current-version) token: claim the old `jti`, issue a new access+refresh pair carrying the same `chain_id` forward.

After a successful rotation, the session mirror compares the request IP address and User-Agent with the values previously recorded for that chain. A difference writes a `refresh_token_context_changed` security audit event and sends a metadata-only security alert. This is a review signal, not proof of theft: users can change networks or browsers. The event metadata records only which fields changed; IP and User-Agent remain in the audit row's standard columns permanently, never anonymized (see [Security Decisions: Infrastructure](../security/decisions-infra.md#account-deletion-never-anonymizes-the-audit-trail)).

Token validity is version-based, governed by durable Postgres (`account_ver`/`chain_ver` counters, not a registry of live tokens); Valkey is only a best-effort cache. Refresh-token single-use claims are also durable in Postgres and expire with the token. `refresh_tokens()` does not re-check `is_active`/account existence itself. The `user_sessions` table mirrors the current `jti`/`chain_id` only for display and targeted revoke in the Manage Sessions card. See [Session Management](session-management/README.md) for the full source-of-truth breakdown.

---

## Current-session lookups (`GET /auth/me`)

Every call re-verifies the JWT *and* re-queries the database for the user row. This is deliberate, not just "how it happened to be written": it's what makes `is_active=False` (deactivation, soft delete) take effect on the *very next request*, rather than only once the access token's own `exp` is reached. See [Security Decisions](../security/decisions-auth.md#why-current-user-lookups-re-query-the-database-every-time).

The response includes the caller's effective permissions from assigned policies and direct grants, `active_sessions`, and `is_system_superuser`. That flag is true only when the caller holds the protected `system_superuser` policy; the frontend uses it to mirror the grant guard, not for ordinary access checks. The account role remains display metadata.

Server-side revocation (logout-all, password change, account deactivation, refresh-token reuse detection) is effective immediately: the very next request from an affected session gets `401`. Noticing that client-side is a separate concern. `useCurrentUserQuery` (`frontend/src/mystic_auth/auth/current_user/useCurrentUserQuery.ts`) is mounted once, at the app root, for the app's whole lifetime, so it does not re-run just because the user navigates between pages inside the SPA, and each page's own data query independently caches for the same 30s `staleTime`. Without a background poll, a tab that already had every page's data cached could sit showing "signed in" for a while after being revoked elsewhere, since nothing it does would happen to issue a fresh request that could actually surface the resulting `401`. `refetchInterval`/`refetchIntervalInBackground` on that query is what actually notices a revocation on its own, independent of user interaction or window focus.

---
