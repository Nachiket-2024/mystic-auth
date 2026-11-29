# Backend Integration Tests
---

*New to a term here? See the [Testing Glossary](../glossary/testing.md).*

These pytest modules exercise MysticAuth through real application
boundaries. Fixtures create database rows, issue requests, and use Valkey when
the workflow depends on sessions, rate limits, authorization caching, or
background state. The purpose is to prove that separately correct units still
behave correctly when transactions, persistence, cache invalidation, and
concurrent requests interact.

Test-account helpers that assign policies directly through the repository pass
the affected user's email so the authorization cache is invalidated exactly as
it is for an API assignment. This is required before issuing requests as the
newly privileged account; otherwise a cached pre-assignment policy list can
produce a misleading `403` in an otherwise valid integration test.

---

## Audit log

- `audit_log/test_audit_log_automatic_logging_integration.py` verifies that
  important authentication and authorization actions automatically create
  audit records with the right actor, target, outcome, and metadata.
- `audit_log/test_audit_log_query_api_integration.py` verifies authenticated
  audit-log querying, pagination, sorting, and scope restrictions.
- `audit_log/test_audit_log_query_edge_cases_integration.py` verifies empty
  results, malformed filters, boundary dates, and unusual pagination inputs.
- `audit_log/test_audit_read_rate_limits_integration.py` verifies that the six
  per-user and trend audit reads reject the 61st request in a minute.
- `audit_log/test_email_job_payload_retention_integration.py` verifies
  completed email-job payloads are scrubbed after delivery.
- `audit_log/test_security_audit_log_global_queries.py` covers global security-log
  filtering, ordering, and rate limits; `test_security_audit_log_user_queries.py`
  covers per-user scoping and access-change filtering.
- `audit_log/test_security_audit_log_integration.py` verifies security-event
  creation and access through the security audit API.

---

## Authentication

- `auth/test_first_password_step_up_integration.py` verifies that setting a
  first password needs a recent identity check.
- `auth/test_login_integration.py` verifies the complete login request,
  password check, token issuance, cookie state, and audit outcome.
- `auth/test_login_lockout_race_integration.py` verifies concurrent failed
  logins cannot bypass account or IP lockout thresholds.
- `auth/test_login_security_controls_integration.py` verifies rate limiting,
  generic errors, lockout, and security audit behavior together.
- `auth/test_logout_integration.py` verifies session invalidation and cookie
  clearing for logout and logout-all paths.
- `auth/test_oauth_integration.py` verifies provider callback handling,
  account linking, PKCE/state validation, and duplicate identity behavior.
- `auth/test_passkey_integration.py` verifies registration and authentication
  ceremonies, origin checks, recent-login step-up, and credential management
  against real database and Valkey state.
- `auth/test_passkey_bulk_remove_integration.py` verifies bounded and
  all-credential removal, ownership checks, and session effects.
- `auth/test_passkey_google_step_up_integration.py` verifies Google
  re-authentication for passkey changes, with only outbound Google calls
  mocked.
- `auth/test_password_reset_integration.py` verifies reset email initiation,
  token confirmation, expiry, replay prevention, and password change effects.
- `auth/test_protected_action_reservation_integration.py` verifies that
  sensitive actions reserve and consume the expected session/auth state.
- `auth/test_refresh_token_integration.py` verifies refresh rotation,
  replay-chain revocation, cookies, and persistence across requests.
- `auth/test_token_revocation_identifier_migration_integration.py` verifies
  legacy raw-email revocation keys migrate to keyed identifiers without
  reducing stored versions.
- `auth/test_signup_verify_concurrency_integration.py` verifies concurrent
  signup and verification requests do not create inconsistent accounts.

---

## Authorization and PBAC

- `authorization/test_authorization_cache_invalidation_integration.py`
  verifies policy, role, and direct-grant changes invalidate cached decisions.
- `authorization/test_authorization_check_integration.py` verifies route-level
  allow/deny decisions against persisted roles, policies, and grants.
- `authorization/test_bulk_permission_assignment_integration.py` verifies
  bulk direct-permission assignment, per-item results, and transactions.
- `authorization/test_bulk_policy_assignment_integration.py` verifies bulk
  policy assignment, partial failures, and authorization of the operation.
- `authorization/test_bulk_role_assignment_integration.py` verifies role bulk
  updates and their effect on effective permissions.
- `authorization/test_context_based_authorization_integration.py` verifies
  conditions using request, resource, network, and temporal context.
- `authorization/test_permission_assignment_integration.py` verifies direct
  grant and revoke persistence and effective permission changes.
- `authorization/test_permission_catalog_integration.py` verifies the exposed
  permission catalog matches persisted and default definitions.
- `authorization/test_permission_catalog_usage_integration.py` verifies usage
  counts and references reported for catalog permissions.
- `authorization/test_policy_action_revocation_integration.py` verifies that
  revoking one policy action removes only the intended effective action.
- `authorization/test_policy_action_separation_integration.py` verifies
  action-level separation between related policy permissions.
- `authorization/test_policy_assignment_integration.py` verifies policy
  assignment, removal, and resulting effective permissions.
- `authorization/test_policy_concurrency_integration.py` verifies concurrent
  policy mutations do not lose updates or bypass constraints.
- `authorization/test_policy_crud_integration.py` verifies policy creation,
  update, deletion, validation, and audit history through the API.
- `authorization/test_policy_list_integration.py` verifies policy listing,
  filtering, pagination, and authorization boundaries.
- `authorization/test_policy_rename_grant_scope_security_integration.py`
  verifies that renaming a policy alone requires the caller to already hold
  every action the policy currently grants, the same escalation guard that
  already applied to changing its actions/resource_type/conditions.
- `authorization/test_purge_cache_invalidation_integration.py` verifies user
  purge removes authorization cache state and stale grants.

---

## Core and rate limits

- `core/test_health_integration.py` verifies health endpoints against actual
  dependency checks and deployment configuration.
- `core/test_security_headers_integration.py` verifies security headers,
  CORS behavior, and response policy at the application boundary.
- `rate_limits/test_rate_limit_dashboard_edge_cases_integration.py` verifies
  malformed keys, scan limits, empty data, and safe dashboard aggregation.
- `rate_limits/test_rate_limit_routes_integration.py` verifies listing,
  filtering, reset idempotency, concurrency, and rate-limit permissions.
- `rate_limits/test_rate_limit_identifier_labels_integration.py` verifies that
  digest-keyed account, email, and lockout-pair counters are labelled with the
  account's email, including step-up counters and users beyond the first lookup
  batch, and that unmatched digests stay unlabelled.

---

## Users and lifecycle

- `user/test_account_purge_task_integration.py` verifies scheduled purge work
  removes expired accounts and dependent data.
- `user/test_account_lifecycle_outbox_retention_integration.py` verifies
  delivered events retain transition metadata but redact account and actor
  identifiers, while pending events remain retryable.
- `user/test_user_account_lifecycle_integration.py` verifies deletion,
  reactivation, and lifecycle permissions across persisted state.
- `user/test_user_management_lifecycle_valkey_outage_integration.py` verifies safe
  permission-protected lifecycle behavior when Valkey is unavailable.
- `user/test_management_password_refused_integration.py` verifies that the user
  management route accepts only a name and refuses a password for any account.
- `user/test_user_management_listing_integration.py` verifies permission-protected listing,
  filtering, pagination, and effective access data.
- `user/test_user_management_crud_integration.py` verifies permission-protected profile,
  role, status, and permission-management operations.
- `user/test_stripping_access_to_reach_an_account_security_integration.py` verifies that no route which takes access away (single or bulk revoke, carving out one action, deactivating, narrowing, rolling back or deleting a policy) lets a caller remove access they do not hold at least as widely, so an account's protection cannot be stripped first.
- `user/test_user_privilege_hierarchy_security_integration.py` verifies that
  acting on an account with access the caller lacks requires
  `users:manage_privileged` (update, deactivate, purge, reactivate), that a
  wider scope counts as more access, and that the role label changes nothing.
- `user/test_bulk_role_privilege_hierarchy_security_integration.py` verifies
  the same guard for the bulk role route (`POST
  /authorization/bulk/users/role`) and for `system_superuser` holders.
- `user/test_user_export_integration.py` verifies authorized export contents,
  filtering, and data handling.
- `user/test_user_list_and_update_integration.py` verifies user listing and
  update authorization, validation, and persistence.
- `user/test_user_self_service_account_deletion_integration.py` verifies the
  authenticated user's deletion flow and protected-account rules.
- `user/test_user_self_service_logout_after_password_change_integration.py`
  verifies password change invalidates the expected sessions.
- `user/test_user_self_service_routes_integration.py` verifies profile,
  password, and self-service routes with persisted user state.

---

## Sessions

- `user_session/test_manage_sessions_concurrency_integration.py` verifies
  concurrent session revocation remains consistent.
- `user_session/test_manage_sessions_integration.py` verifies session listing,
  current-device labeling, revoke behavior, and authorization.
- `user_session/test_session_geolocation_integration.py` verifies persisted
  geolocation lookup and privacy-safe fallback behavior.
- `user_session/test_session_row_cleanup_integration.py` verifies stale session
  rows are removed without deleting active sessions.

---

## Additional integration modules

- `tests/backend/mystic_auth/integration/core/test_migration_round_trip_integration.py` verifies upgrade, full downgrade and upgrade again on a database of its own.
- `tests/backend/mystic_auth/integration/core/test_migration_baseline_integration.py` verifies what the [baseline migration](../database/migration-baseline.md) builds (seeded policies, the app role's limited access), that a database on a removed revision is adopted by `alembic stamp --purge` with its data kept, and that the schema comparison script notices a missing default, an extra grant and a changed seeded policy.
- `tests/backend/mystic_auth/integration/test_finished_job_cleanup_integration.py` verifies the worker deletes succeeded jobs, the sweep keeps recent failures and removes old ones, and a job left `doing` by a dead worker is requeued while a live worker's job is not.

---

## Further regression modules

- `audit_log/test_login_trend_open_range_integration.py`: a sign-in trend with a start and no end covers every day up to today.
- `auth/test_passkey_rejection_paths_integration.py`: rejected passkey registration, sign-in, and rename cases, including another account's credential and a deactivated account.
- `auth/test_token_revocation_migration_safety_integration.py`: the identifier migration's dry run changes nothing, and an unreadable legacy key aborts its batch unchanged.
- `authorization/test_authorization_cache_race_security_integration.py`: an in-flight read cannot re-cache a revoked grant or an old policy definition.
- `authorization/test_bulk_permission_duplicate_item_integration.py`: a duplicate item in one batch does not fail the others.
- `authorization/test_last_superuser_race_integration.py`: concurrent removals cannot strip every superuser holder.
- `authorization/test_mixed_case_user_path_integration.py`: inspection routes ignore email casing.
- `authorization/test_policy_update_null_fields_integration.py`: `null` conditions removes them; `null` for a required field is a `422`.
- `user/test_current_password_lockout_integration.py`: repeated wrong current passwords lock out even the right one, and the audit entry records the attempted action.
- `user/test_profile_input_guards_integration.py`: an explicit `null` name is invalid input.
- `user/test_purge_batch_and_reactivate_errors_integration.py`: one failing account does not stop a purge batch, and reactivating a just-purged account is a `404`.
- `user/test_purge_reactivate_race_integration.py`: purge and reactivation of the same account cannot interleave.
- `user_session/test_session_row_recovery_security_integration.py`: a rebuilt session row stays single, keeps its login time, and never counts as a fresh login.

---

## See also

- [Backend Test Map](backend.md)
- [Backend Unit Tests](backend-unit.md)
- [Backend Security and Performance](backend-security-performance.md)
- [Testing Overview](overview.md)

---
