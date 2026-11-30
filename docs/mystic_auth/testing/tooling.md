# Test Tooling and CI
---

*New to a term here? See the [Testing Glossary](../glossary/testing.md).*

Tooling tests protect the scripts that make the test environment reproducible.
They are not product behavior tests, but a broken helper can invalidate every
backend or browser result. CI workflow files are described here because they
define which boundary is authoritative and which checks are informational.

---

## Shell regression tests

- `tests/scripts/mystic_auth/env-tools/test-env-tooling.sh` verifies
  environment-tool behavior and safe handling of configured values.
- `tests/scripts/mystic_auth/db/test-restore-drill.sh` verifies disposable
  restores of the configured app and Bugsink databases, HMAC checks, populated
  database row-count parity, the empty dev Bugsink case, scratch cleanup, and
  a configured `POSTGRES_USER` rather than a hardcoded `postgres` role.
- `tests/scripts/mystic_auth/lint/check-script-paths.sh` verifies repository
  path references in CI, scripts, docs, and tests remain resolvable. The CI
  entrypoint is `ci/mystic_auth/tooling.sh script-paths`.
- `tests/scripts/mystic_auth/lint/check-split-paths.sh` verifies split-file
  references and generated paths remain usable.
- `tests/scripts/mystic_auth/lint/check-image-digests.sh` verifies every
  `@sha256:...`-pinned image digest in `docker/{mystic_auth,app}/compose/*.yml`
  is a syntactically valid 64-character digest, so a malformed pin fails CI
  instead of `docker pull`/`docker compose up` on a clean host.
- `tests/scripts/mystic_auth/lint/check-log-rotation.sh` verifies every
  Compose service sets bounded `json-file` log rotation.
- `tests/scripts/mystic_auth/lint/check-third-party-notices.sh` verifies every
  `THIRD_PARTY_NOTICES/backend/<name>-<version>.txt` matches the version pinned
  in `backend/requirements.txt`, `THIRD_PARTY_NOTICES/backend/README.md` names
  the pinned Psycopg version, and `THIRD_PARTY_NOTICES/frontend/` has exactly
  one file per production package in `frontend/package-lock.json`. A dependency
  bump that leaves a notice behind fails CI.
- `tests/scripts/mystic_auth/lint/check-ci-action-pinning.sh` verifies every
  third-party GitHub Actions reference uses a commit SHA instead of a mutable
  tag.
- `tests/scripts/mystic_auth/lint/check-readonly-rootfs.sh` verifies the
  production-shaped services declare `read_only: true`; services that need a
  writable location use an explicit volume or tmpfs instead.
- `tests/scripts/mystic_auth/upstream-sync/test-sync-upstream.sh` verifies
  upstream synchronization: history handling, the safety nets (silent partial
  apply, executable-bit self-heal, a missing stage file), the ownership
  guard, and the workflow (stage-only with no auto-commit, out-of-date sync
  tools, a blocked second sync, and `--abort`, including that it keeps
  uncommitted work and ignores older stashes). It sources the
  `test-sync-upstream-history.sh`, `test-sync-upstream-safety.sh`,
  `test-sync-upstream-ownership.sh`, `test-sync-upstream-references.sh`, and
  `test-sync-upstream-workflow.sh` phases beside it, so run it through the
  entry point. The references phase checks that new template tests under
  `tests/*/app/` reach older projects. In this repository only, it also fails
  when such a test is missing from the guard's list. The safety phase also
  loads `test-sync-upstream-recovery.sh`, which runs the recovery commands the
  sync prints after a failed apply, and checks that the project's README
  survives them and that `--finish` restores executable bits.
- `tests/scripts/mystic_auth/db/test-backup-freshness.sh` verifies the
  backup-freshness check script correctly flags a stale or missing backup.
- `tests/scripts/mystic_auth/db/test-backup-encryption-check.sh` verifies the
  artifact check rejects plaintext dumps, missing or malformed HMAC sidecars,
  and mismatched HMACs when the key is supplied.
- `tests/scripts/mystic_auth/docker/test-backend-host-run.sh` verifies the
  host-run helper derives localhost service URLs from configured host ports
  without rewriting the configured application database name; its fixture uses
  `example_app_db` so a hardcoded `mystic_auth` suffix cannot pass unnoticed.
- `tests/scripts/mystic_auth/lint/check-platform-wrappers.sh` verifies every
  operator-facing script entry point exists for Bash, PowerShell and Windows
  Command Prompt.
- `tests/scripts/mystic_auth/env-tools/test-setup-env.ps1` is the PowerShell
  counterpart of the env-tooling test: it runs `setup-env.ps1` in a scratch
  copy and checks the generated files, including the database URL shape.
- `tests/scripts/mystic_auth/env-tools/test-env-field-tools.ps1` checks that
  the PowerShell `set-env-field`, `copy-env-values` and `rotate-secrets` keep
  special characters and write UTF-8.
- `tests/scripts/mystic_auth/db/test-backup-compose-network.sh` verifies the
  scheduled backup uploader is attached to both the private database network
  and a non-internal egress network.
- `tests/scripts/mystic_auth/db/test-backup-roundtrip.sh` runs the real
  encrypted manual-backup path against the CI database, using a temporary host
  directory so it never writes into the repository's backup archive. It also checks that
  restoring broken plain SQL fails.
- `tests/scripts/mystic_auth/db/test-backup-compose-cleanup.sh` runs each
  production-shaped `db_backup` loop with fake tools and checks that success and
  failure both leave no unencrypted dump.
- `tests/scripts/mystic_auth/docker/test-postgres-healthcheck.sh` checks that
  all five Compose Postgres healthchecks connect over TCP.
- `tests/scripts/mystic_auth/docker/test-frontend-e2e-stack.sh` verifies
  `ci/mystic_auth/frontend-e2e-stack.sh` isolation: `prepare` applies the E2E
  overrides and matching URLs, including over values set in `env/app`, `up`
  refuses a project, subnet or port in use, conflicting shell variables are
  refused (including before `down`), and a run that never started a stack
  cannot query or delete one. It runs in a
  temporary copy with a fake `docker` and its own app env fixture, so a
  downstream app's `env/app` files do not change the result.
- `tests/scripts/mystic_auth/docker/test-frontend-csp.sh` verifies the frontend
  image's CSP build step: no DSN changes nothing, a DSN adds only its origin to
  every app policy, and values that could inject nginx config fail.
- `tests/scripts/mystic_auth/docker/test-geoip-profile.{sh,ps1}` verify when
  the start scripts add the `geoip` profile. The shell test also checks that
  the updater retries a failed download, and that every Compose mode makes
  `backend` wait for it and fixes the GeoIP volume's ownership with the IDs set
  in `geoipupdate.Dockerfile`.
- `tests/scripts/mystic_auth/accessibility/` holds the helpers that seed the
  accessibility-scan account (`seed-accessibility-user.{sh,ps1,cmd}`) and
  `invoke-bash.ps1`, which runs them from PowerShell.

The workflow-facing wrappers are split by ownership: `ci/mystic_auth/` owns
template backend, browser, tooling, and backup checks; `ci/app/` owns app
backend and frontend checks. `ci/mystic_auth/frontend-e2e-stack.sh` prepares,
boots, seeds, smoke-checks, logs, and tears down the isolated Compose stack
used by each browser E2E job. `.github/workflows/ci.yml` remains the shared
orchestrator for the browser project matrix, services, and combined
Docker/Compose checks.

---

## Collection boundaries

Backend pytest modules live under `tests/backend/`. Frontend Vitest modules
live under `tests/frontend/`, while Playwright files use the `*.spec.ts`
pattern under `tests/frontend/**/e2e/`. The application-owned frontend tests
are intentionally included in the frontend collection but documented
separately from MysticAuth feature tests.

The real-account permission matrix is an environment-dependent browser test:
it needs the dev stack and the seeded accounts. After migrations, seed those
accounts with the upstream-owned
`local-scripts/mystic_auth/seed-user-permission-matrix.py` helper. The local
Docker command sequence is in [CI Local Validation](../cicd/local-validation.md).
Keep downstream project helpers under `local-scripts/app/`; the shared fixture
must not be moved back into that downstream-owned directory. The live
deployment smoke is opt-in. A normal mocked browser run must not be interpreted
as proof of backend authorization.

---

## Dependency updates

Dependency updates are manual and batched on purpose. No update bot is used: one was tried and removed because bumping related packages independently (for example TypeScript without the ESLint parser plugins) caused version-skew breakage. Related groups are bumped together and the full suite runs once. `pip-audit` and `npm audit` in CI catch known CVEs in the pinned versions, but a non-CVE release waits for the next maintenance pass.

---

## CI interpretation

The workflow under `.github/workflows/ci.yml` calls the ownership-specific
entrypoints under `ci/mystic_auth/` and `ci/app/`, then assembles the shared
lint, type checking, backend pytest, frontend Vitest, Playwright, shell
regressions, Docker, and security checks. Read the job's ownership label and
test command together with its name. Performance checks are diagnostic and
may be non-blocking; skipped live or deployment-specific checks are expected
unless their environment is configured.

When a test changes, update the nearest catalogue page and the relevant
cross-cutting coverage page if the behavior spans more than one layer. Keep
the source path in the documentation so a rename is easy to detect during
review.

There is no checked-in path/behavior index lint: CI can catch a deleted test
file when its command runs, but it does not detect a renamed or semantically
stale catalogue entry. This is a real maintenance gap. Until such a check is
added, review every test rename/addition against [Testing Map](README.md) and
the boundary page as part of the PR.

---

## See also

- [Test Catalogue](README.md)
- [Testing Overview](overview.md)
- [Frontend Browser E2E Tests](frontend-e2e.md)

---
