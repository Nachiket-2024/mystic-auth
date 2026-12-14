# Background Email Delivery
---

*New to a term here? See the [Infrastructure Glossary](../glossary/infrastructure.md).*

---

## Purpose

Offloads slow, failure-prone SMTP work from the request/response cycle, so signup, verification, and password-reset requests return without waiting on a mail server round trip. It also runs scheduled account purge, expired-session cleanup, refresh-claim cleanup, passkey-challenge cleanup, and lifecycle-outbox reconciliation jobs.

The queue is [Procrastinate](https://procrastinate.readthedocs.io/), which stores jobs in the same Postgres database as everything else. See [Security Decisions: Postgres job queue](../security/decisions-infra.md#background-task-queue-procrastinate-on-postgres) for why it was chosen over a Valkey broker.

---

## Architecture

Request handlers enqueue mail by calling `backend/mystic_auth/procrastinate_tasks/email_tasks.py::send_email_task.defer_async(...)`. Procrastinate inserts the job as a row in the `procrastinate_jobs` table (in the same Postgres database everything else here already uses), and the `procrastinate_worker` container's worker process picks it up.

`backend/mystic_auth/procrastinate_tasks/procrastinate_app.py` defines the `procrastinate.App` and its connector, split into its own module so the `App` instance exists before any `@app.task`/`@app.periodic` decorator runs (every task module imports `app` from here, which avoids circular imports):

```python
connector = PsycopgConnector(
    conninfo=settings.procrastinate_worker_database_url,
    min_size=1,
    max_size=10,
)

app = App(
    connector=connector,
    import_paths=[
        "mystic_auth.procrastinate_tasks.email_tasks",
        "mystic_auth.procrastinate_tasks.account_purge_tasks",
        "mystic_auth.procrastinate_tasks.audit_log_tasks",
        "mystic_auth.procrastinate_tasks.alert_tasks",
        "mystic_auth.procrastinate_tasks.maintenance_tasks",
        "mystic_auth.procrastinate_tasks.account_lifecycle_tasks",
        # plus the paths from PROCRASTINATE_TASK_IMPORT_PATHS
    ],
)
```

`settings.procrastinate_worker_database_url` (`core/settings.py`) takes `APP_DATABASE_URL` (or `DATABASE_URL` if that is empty) and translates its SQLAlchemy `postgresql+asyncpg://` dialect prefix into the bare `postgresql://` DSN Procrastinate's `PsycopgConnector` expects. The connector opens its own psycopg connection pool, entirely separate from the SQLAlchemy engine `database/connection.py` builds: two independent pools onto the same database, not a shared one.

The FastAPI process itself needs this connector open too, since request handlers call `.defer_async(...)` directly: `backend/app/main.py`'s lifespan opens it (`await procrastinate_app.open_async()`) before serving traffic and closes it on shutdown, the same pattern as the Valkey client and the SQLAlchemy engine.

The API imports the configured task modules from `main.py`, after the public
`app.sdk` module has finished initializing. Configured worker middleware is
also loaded lazily. This ordering is deliberate: downstream task and
middleware modules are allowed to import `app.sdk`, so importing them from
`procrastinate_app.py` while the SDK is still loading would create a
partial-module circular import. The Procrastinate worker performs its
configured task imports when the worker starts and loads middleware on its
first job.

```python
@app.task(retry=EMAIL_RETRY)
async def send_email_task(to_email: str, subject: str, body: str, is_html: bool = True) -> bool:
    ...
```

---

```mermaid
%%{init: {"themeVariables": {"lineColor": "#334155"}} }%%
flowchart TD
    Req["Request handler<br/>signup / password-reset"] -- "send_email_task.defer_async(...)" --> Jobs[("procrastinate_jobs<br/>(Postgres)")]
    Jobs --> Worker["procrastinate_worker"]
    Worker -->|SMTP| Gmail[("Gmail SMTP")]
    Worker -.->|"raises on failure,<br/>writes retry_at back onto the same row"| Jobs
    Worker -- "internal PeriodicDeferrer,<br/>same process" --> Jobs
    linkStyle default stroke:#334155,stroke-width:2px
```
---

There is a single container role: `procrastinate_worker` runs `procrastinate --app=mystic_auth.procrastinate_tasks.procrastinate_app.app worker`, which both executes jobs *and* runs the periodic-task deferrer (`@app.periodic`-registered tasks) as an internal asyncio task of the same worker process. No separate scheduler container exists or is needed, so there is no second process whose failure could stop retries.

---

## Downstream task and worker extensions

Downstream projects must keep their task modules under `backend/app/` and
register them through the app-owned env file. Do not edit
`mystic_auth/procrastinate_tasks/procrastinate_app.py` or add an app import to
the template's fixed task list.

Set this in each app-owned environment file used by that deployment:

```dotenv
PROCRASTINATE_TASK_IMPORT_PATHS=app.background_tasks
```

The module is imported by both the API process and the worker. It can define
tasks against the public app SDK:

```python
from app.sdk import procrastinate_app


@procrastinate_app.task(name="app.background_tasks.reconcile_records")
async def reconcile_records() -> None:
    ...
```

The same module can register safe lifecycle observers for metrics, delivery
records, or alerts. Events are emitted once per execution attempt and contain
only job metadata, never task arguments:

```python
from app.sdk import TaskLifecycleEvent, register_task_lifecycle_listener


async def record_worker_event(event: TaskLifecycleEvent) -> None:
    # Persist or export event.task_name, event.outcome, and duration here.
    ...


register_task_lifecycle_listener(record_worker_event)
```

An email task's `defer_async(...)` call returns its integer job ID. Store that
ID with the downstream delivery record, then query its status through
`await get_procrastinate_job_status(job_id)` from `app.sdk`. The lifecycle
observer reports each retry attempt; the status query reports the durable final
state (`todo`, `doing`, `succeeded`, `failed`, or another Procrastinate status).
Listeners are best-effort and cannot change whether the task succeeds. They
must be idempotent, avoid task arguments, and handle their own persistence or
telemetry failures.

Account state transitions have a separate queued lifecycle contract. Register
`register_account_lifecycle_listener` from `app.sdk` to receive
`soft_deleted`, `reactivated`, and `purged` events. Manual and scheduled purge
use the same event shape; `source` distinguishes `management` from
`scheduled_grace_period_purge`. Delivery runs in Procrastinate with five
attempts of exponential backoff and re-raises listener errors so a transient
downstream outage is retried. Listeners must be idempotent and should record
the event's identifiers and timestamp as their deduplication key.

The account mutation and its outbox row commit together. If queue insertion
fails, the row remains unqueued and the five-minute periodic reconciler
submits it again. Delivery is at-least-once: downstream listeners must be
idempotent, because a worker crash after delivery but before the outbox update
can cause a duplicate attempt. After all listeners succeed, the worker marks
the outbox row delivered and redacts its account ID, email, and actor fields;
the transition type, source, and timestamp remain for operational history.
These outbox records are separate from the append-only account audit logs.
Operators can monitor
`account_lifecycle_outbox.queued_at` and `delivered_at` for backlog and
completion.

For worker-wide Procrastinate middleware, set
`PROCRASTINATE_WORKER_MIDDLEWARE_PATHS` to comma-separated callable paths.
Middleware runs around every job and must be async, preserve exceptions, and
never log `context.job.task_kwargs` because those arguments may contain
credentials or one-time tokens.

---

## Tasks

| Task | Enqueued from | Purpose |
|---|---|---|
| `send_email_task(to_email, subject, body, is_html=True)` | `auth/verify_account/account_verification_service.py`, `auth/password_logic/password_reset_service.py`, `user_lifecycle/account_deletion_service.py`, `auth/passkeys/passkey_notification_service.py` | Sends email from the Procrastinate worker via the configured SMTP sender (`aiosmtplib`) |
| `log_authorization_decision_task(entry)` | `authorization/services/authorization_audit_logger.py` | Writes one authorization audit row off the request path, up to 3 attempts |
| `deliver_security_alert_task(event_type, payload)` | `error_monitoring/sentry_service.py` | Posts one metadata-only security alert to the webhook, up to 5 attempts |
| `purge_expired_soft_deleted_accounts(timestamp)` | `@app.periodic(cron="0 3 * * *")`, deferred automatically by the worker's internal `PeriodicDeferrer` | Daily hard-purge of accounts past their soft-delete grace period; see [Account Deletion](../authentication/account-deletion/README.md) |
| `purge_expired_sessions(timestamp)` | `@app.periodic(cron="30 3 * * *")` | Removes session-mirror rows that expired without an explicit revoke |
| `purge_consumed_refresh_tokens(timestamp)` | `@app.periodic(cron="35 3 * * *")` | Removes expired durable refresh-token replay claims in bounded batches |
| `purge_old_finished_jobs(timestamp)` | `@app.periodic(cron="40 3 * * *")` | Deletes failed, aborted and cancelled jobs older than `FAILED_JOB_RETENTION_DAYS` (30), and any succeeded rows left from before the worker started deleting them. See [Job retention](#job-retention). |
| `recover_stalled_jobs(timestamp)` | `@app.periodic(cron="*/2 * * * *")` | Re-queues jobs left in `doing` by a worker that died, up to `STALLED_JOB_MAX_ATTEMPTS` (3) runs, then marks them failed. See [Stalled jobs](#stalled-jobs). |
| `purge_expired_passkey_challenges(timestamp)` | `@app.periodic(cron="40 * * * *")` (hourly) | Removes expired one-time WebAuthn registration and sign-in challenges |
| `deliver_account_lifecycle_event_task(event, outbox_id)` | Account soft-delete, reactivation, purge, or the outbox reconciler | Delivers generic downstream lifecycle notifications with retry and marks the durable outbox row delivered |
| `dispatch_pending_account_lifecycle_events(timestamp)` | `@app.periodic(cron="*/5 * * * *")` | Re-enqueues lifecycle outbox rows that have not reached the worker queue |

`send_email_task` itself doesn't talk to SMTP directly: it delegates to `emails/email_sender.py::email_sender` (an `EmailSender` protocol with one concrete `SMTPEmailSender` implementation). This is not a plugin system: swapping providers (e.g. SES, SendGrid, Postmark) means writing one new class and pointing `email_sender` at it, without touching the Procrastinate task or its callers.

The email call sites build the HTML body via `emails/email_template_service.py::render_transactional_email` (a shared template with the app name/support address baked in from settings), then enqueue with `send_email_task.defer_async(...)`:

```python
await send_email_task.defer_async(
    to_email=user.email,
    subject="Verify your account",
    body=render_transactional_email(...),
)
```

`.defer_async()` returns as soon as the job row is inserted, so the signup or password-reset request handler does not wait for SMTP delivery.

`send_email_task` logs `Sending email to {to_email}` right before handing off to `email_sender.send`, then `Email sent successfully to {to_email}` once it succeeds, both at INFO level, before returning `True`. It uses `logging_config.py::get_worker_logger()` rather than the usual `get_logger()`, so both lines are terminal-visible (`docker compose logs procrastinate_worker`) instead of file-only. Background tasks have no HTTP access-log line marking when they start or finish, so these lifecycle logs make live sends visible while still writing to `logs/access.log`.

Procrastinate's own job-lifecycle logging (distinct from the app's `send_email_task` lines above) would otherwise log each job's full call arguments at INFO - `Starting job ...(body='<the rendered email HTML>', ...)` - and `send_email_task`'s `body` argument is exactly where a raw verification/password-reset/account-deletion token lives, since it's already embedded in the rendered HTML before the job is enqueued. `procrastinate_tasks/procrastinate_app.py` raises the `procrastinate` logger to `WARNING` at import time specifically to stop that, so a token never lands in plaintext in `docker compose logs`. Failure visibility isn't lost: Procrastinate still logs a failed job at `ERROR` (above `WARNING`), and `send_email_task`'s own `except` block separately logs the traceback either way. This doesn't touch the `procrastinate_jobs` table itself - a job's args are still written there in plaintext for the row's lifetime, same as any Postgres-backed job queue; that's accepted as inherent to the architecture (DB access is already a full compromise) rather than something to route around.

`purge_expired_soft_deleted_accounts` is registered via `@app.periodic(cron="0 3 * * *")` stacked over `@app.task`; Procrastinate's periodic-task API requires the decorated function to accept the scheduled cron tick (epoch seconds) as its first positional argument (`timestamp: int`), unused here since the actual cutoff is computed from the current time, not the tick time.

---

## Configuration

| Setting | Purpose |
|---|---|
| `APP_DATABASE_URL`, else `DATABASE_URL` | Same Postgres database as everything else; `settings.procrastinate_worker_database_url` derives the bare `postgresql://` DSN Procrastinate needs from it |
| `FROM_EMAIL` | SMTP "From" address, also the account authenticating to the SMTP server |
| `GMAIL_APP_PASSWORD` | App password for the `FROM_EMAIL` account (Gmail requires a per-app password for SMTP with 2FA enabled) |
| `SUPPORT_EMAIL` | Used as the email's `Reply-To` and footer contact. The variable must exist, but an empty value falls back to `FROM_EMAIL` |
| `SMTP_HOST` / `SMTP_PORT` | Required, no code default. The example env files set `smtp.gmail.com`/`587`; change them to point `SMTPEmailSender` at a different SMTP provider |
| `EMAIL_ENABLED` | Defaults to `true`. `false` sends every email through `NullEmailSender`, which logs it and opens no SMTP connection |
| `APP_NAME` | Required; product name used in the email template's branding |

---

## Email providers

Only SMTP is supported. `emails/email_sender.py` isolates the transport behind an `EmailSender` protocol with one implementation, `SMTPEmailSender`. Supporting SES, SendGrid or Postmark means writing one new class, not changing the framework, and I left that for whoever needs a specific provider.

---

## Failure handling, retries, and the dead-letter queue

`send_email_task` is configured with `EMAIL_RETRY`, a `procrastinate_tasks/procrastinate_app.py::ExponentialBackoffWithJitter` (`BaseRetryStrategy` subclass): up to 3 attempts total, waiting `min(5 * 2**attempts, 60)` seconds plus a random `[0, 3)` second jitter offset between each. On failure, `send_email_task` logs the full traceback and **raises** (rather than swallowing the exception): this is what lets Procrastinate's retry machinery see the failure and schedule a retry with backoff, up to 3 attempts total. A transient SMTP failure (a momentary Gmail outage, a network blip) now gets retried automatically, with backoff, instead of hammering an already-struggling SMTP server or silently dropping the email. The jitter keeps many simultaneously-failing emails (e.g. a full SMTP outage) from all retrying on the exact same tick.

A permanent failure (e.g. bad SMTP credentials) exhausts all 3 attempts. The failed job's row in `procrastinate_jobs` is then updated to `status='failed'` and stays there for `FAILED_JOB_RETENTION_DAYS` (30 days, then the daily sweep removes it), so it is directly queryable via SQL:

```sql
SELECT id, task_name, args, attempts, scheduled_at
FROM procrastinate_jobs
WHERE status = 'failed';
```

Downstream code should use the public `get_procrastinate_job_status(job_id)`
helper instead of querying Procrastinate tables directly. SQL remains useful
for operator investigations and bulk reporting, but keeping application code
behind the SDK avoids coupling it to queue-table details.

That's the dead-letter queue this template has: no separate infrastructure or UI, just a queryable table. An operator (or a monitoring query against this same Postgres instance) can watch it directly; nothing pages anyone automatically today, which is left as a deployment-specific follow-up, same as before.

**Why no separate scheduler process is needed**: a retry's `scheduled_at` is written directly onto the same `procrastinate_jobs` row, and the worker's own job-fetch query (`WHERE status = 'todo' AND scheduled_at <= now()`) picks it up the moment it is due, in the same process that runs everything else. There is nothing to poll and nothing separate to be down.

---

## Testing

`tests/backend/mystic_auth/unit/procrastinate_tasks/test_email_tasks_unit.py` exercises `send_email_task` directly (the success path, the failure-raises-for-retry path) and `EMAIL_RETRY` directly (the exponential-backoff-plus-jitter formula, the 3-attempt cap). `tests/backend/mystic_auth/unit/procrastinate_tasks/test_account_purge_tasks_unit.py` covers the periodic task's cron registration and its CRUD/service wiring with mocked collaborators; `tests/backend/mystic_auth/unit/procrastinate_tasks/test_procrastinate_app_unit.py` covers worker lifecycle observers and safe failure handling; `tests/backend/mystic_auth/unit/user_lifecycle/test_account_lifecycle_events_unit.py` covers event payloads and listener retry behavior; `tests/backend/mystic_auth/integration/user/test_account_purge_task_integration.py` covers the same job end-to-end against real Postgres. The call sites (`account_verification_service.py`, `password_reset_service.py`, `account_deletion_service.py`, `passkey_notification_service.py`) are separately tested with `send_email_task.defer_async` mocked/patched. See [Testing Overview](../testing/overview.md).

`tests/backend/mystic_auth/unit/procrastinate_tasks/test_procrastinate_schema_migrations_unit.py` guards the process described in [Upgrading Procrastinate](#upgrading-procrastinate), `tests/backend/mystic_auth/integration/core/test_job_queue_upgrade_integration.py` upgrades a 3.11 database and compares it with a new one, and the migration round-trip integration test checks that a downgrade leaves no Procrastinate object behind.

`tests/backend/conftest.py`'s `_procrastinate_app_lifecycle` fixture opens and closes `procrastinate_app`'s connector fresh around every test, the same per-event-loop reasoning as the Postgres/Valkey pool fixtures beside it: pytest-asyncio hands each test its own event loop, and a psycopg connection pool opened in one test's loop isn't safe to reuse from another's. That same file also points tests at a dedicated `mystic_auth_test` database rather than the real one a running dev stack's own `procrastinate_worker` container reads from - see [Testing Overview: Dedicated test database](../testing/overview.md#dedicated-test-database) for why.

---

## Upgrading Procrastinate

Procrastinate keeps its own schema (`procrastinate_jobs` and its functions and types). The [baseline migration](../database/migration-baseline.md) applies the installed package's full schema once, so an existing database keeps its schema when the package version moves. Each release that changes the schema ships SQL migration scripts for exactly that case, and a new revision under `backend/alembic/versions/` has to apply them.

```mermaid
flowchart TD
    Bump["Bump procrastinate in requirements.in"] --> Test["Unit test compares the newest packaged<br/>migration with the newest Alembic revision"]
    Test -->|"package has a newer migration"| Fail["Test fails"]
    Fail --> Revision["Add a guarded revision that applies the<br/>scripts and set PROCRASTINATE_SCHEMA_VERSION"]
    Revision --> Check["Add an integration test that upgrades a database<br/>on the previous schema and compares it with a fresh one"]
    Test -->|"nothing newer"| Done["Nothing to add"]
    Check --> Done
```

When you bump `procrastinate`:

1. Run the unit test `test_procrastinate_schema_migrations_unit.py`. It fails when the installed package ships a migration that no revision handles.
2. Add a revision that applies that release's scripts to existing databases. Start from the example below, or from [`c3d12f7a9b40`](../../../backend/alembic/versions/c3d12f7a9b40_upgrade_procrastinate_schema_to_3_12.py), which did this for 3.12. Set `down_revision` to the current head.
3. Add an integration test that builds a database on the previous schema from the packaged scripts, inserts a queued job, upgrades to head and compares the result with a fresh database.

A fresh database already gets the new schema from the baseline, so the revision must skip itself there. Check for an object that only the new release has:

```python
from importlib import resources

import sqlalchemy as sa
from sqlalchemy.util import await_only

from alembic import op

PROCRASTINATE_SCHEMA_VERSION = "NN.NN.NN"  # the release whose scripts this applies


def upgrade() -> None:
    # Replace the name with a type or function that is new in this release.
    if op.get_bind().execute(sa.text("SELECT to_regtype('procrastinate_new_type')")).scalar() is not None:
        return  # fresh database: the baseline already applied this schema
    migrations = resources.files("procrastinate").joinpath("sql/migrations")
    # "pre" scripts are numbered below "post" ones, so name order is apply order.
    scripts = sorted(
        (f for f in migrations.iterdir() if f.name.startswith(f"{PROCRASTINATE_SCHEMA_VERSION}_")),
        key=lambda f: f.name,
    )
    if not scripts:
        raise RuntimeError(f"No {PROCRASTINATE_SCHEMA_VERSION} scripts in the installed procrastinate package.")
    for script in scripts:
        sql = script.read_text()
        if "CONCURRENTLY" in sql.upper():
            # Must run as a single statement outside a transaction.
            with op.get_context().autocommit_block():
                _execute(sql)
        else:
            _execute(sql)


def _execute(sql: str) -> None:
    # Alembic's own connection (a second one would wait on its locks). The asyncpg
    # connection accepts scripts with several statements.
    connection = op.get_bind().connection.driver_connection
    assert connection is not None
    await_only(connection.execute(sql, timeout=300))
```

Applying both the "pre" and "post" scripts in one revision is safe here because Alembic finishes before the backend and worker start.

A script that runs outside a transaction commits everything before it. If a later step fails, the next run must not skip the rest just because the first object exists, so check each step separately, as `c3d12f7a9b40` does.

---

## Troubleshooting

- **Worker not picking up tasks**: confirm `procrastinate_worker` can reach the same Postgres instance the `backend` container uses (`docker compose logs procrastinate_worker`). `./scripts/mystic_auth/docker/dev/dev-up.sh`, `.\scripts\mystic_auth\docker\dev\dev-up.ps1`, and `scripts\mystic_auth\docker\dev\dev-up.cmd` include `procrastinate_worker` in their live log tail.
- **Queuing a job fails with a missing `procrastinate_...` type, function or column**: the database has an older queue schema than the installed package. Run `alembic upgrade head` (the `alembic` Compose service). Rebuild its image first if you have just updated the code.
- **A job never retries / seems stuck**: query `procrastinate_jobs` directly for its `status` and `scheduled_at`; there is no separate scheduler process to check.
- **A permanently-failed email**: query `procrastinate_jobs WHERE status = 'failed'` (see above) rather than searching logs for it.
- **Emails not arriving**: check `GMAIL_APP_PASSWORD` is a valid App Password (not the account password) and that "Less secure app access" / App Passwords are enabled on the sending Google account; check the dev-up log tail or `docker compose logs procrastinate_worker` for the logged traceback (`send_email_task` logs every failure with `logger.error`).
- **`procrastinate_worker` unhealthy**: its healthcheck runs `procrastinate --app=mystic_auth.procrastinate_tasks.procrastinate_app.app healthchecks`, which confirms the DB connection works and the `procrastinate_jobs` table exists (i.e. the schema migration has been applied); a failure there usually means the `alembic` migration hasn't run yet or `DATABASE_URL` is misconfigured.

---

## Job retention

A job's arguments hold personal data (an authorization decision carries the email, IP and context; an email job carries the message). So the worker runs with `delete_jobs="successful"` (`procrastinate_app.py`): a job row is deleted the moment it succeeds. Nothing is lost by that, because the real result already lives in its own table, for example `authorization_audit_log`.

Failed, aborted and cancelled jobs are kept, because a failed job can be the only record of work that never completed (an audit row that could not be written). They stay for `FAILED_JOB_RETENTION_DAYS` (default 30) so they can be inspected and re-run, then `purge_old_finished_jobs` deletes them. Every failed attempt also raises a metadata-only `background_job_failed` alert (task name, job id, attempts, error type, never the arguments), so a lost job is noticed within minutes.

---

## Stalled jobs

If a worker is killed mid-job (a crash, an out-of-memory kill, a host restart), its job would stay in `doing` forever. The worker writes a heartbeat every 10 seconds and other workers prune any worker silent for 30 seconds. `recover_stalled_jobs` runs every two minutes, finds the jobs of such workers (silent for more than 90 seconds) and puts each back in the queue. After `STALLED_JOB_MAX_ATTEMPTS` (3) runs the job is marked failed instead, and the failed-job retention and alert rules above apply. Every recovery raises a metadata-only `background_job_stalled` alert.

Delivery is therefore at least once. If a worker dies after sending an email but before recording it, the retry sends it again, a rare duplicate that is better than a lost message. The authorization-audit task is a plain insert of one decision.
