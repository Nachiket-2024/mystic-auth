# Docker Overview

---

*New to a term here? See the [Infrastructure Glossary](../glossary/infrastructure.md).*

This stack runs as several Docker Compose services. This page lists them
and links to the detail pages for images, compose modes, healthchecks, and
day-to-day workflow.

---

## Services

| Service | Image / build | Purpose |
|---|---|---|
| `postgres` | `chainguard/postgres` (PostgreSQL 19) | Primary database, plus the Procrastinate job queue (`procrastinate_jobs`). Chainguard ships only a floating `latest` tag, so run `postgres --version` in a new digest before pinning it: a new major cannot open an existing volume from an older one |
| `valkey` | `valkey/valkey:9.2.1-alpine` | Cache, rate limits, lockout counters, cached account/chain version counters |
| `backend` | `docker/mystic_auth/dockerfiles/backend.Dockerfile` | FastAPI app (uvicorn) |
| `frontend` | `docker/mystic_auth/dockerfiles/frontend.Dockerfile` (`dev` target locally, `production` target in prod) | React SPA: Vite dev server locally, nginx-served static build in prod |
| `procrastinate_worker` | `docker/mystic_auth/dockerfiles/backend.Dockerfile` (same image as `backend`, different `command:`) | Consumes email and audit-log jobs and runs the scheduled account-purge, session-cleanup, refresh-claim-cleanup, passkey-challenge-cleanup, and lifecycle-reconciliation jobs (its own internal periodic-task deferrer, no separate scheduler process): see [Background Workers](../background-workers/procrastinate.md) |
| `alembic` | `docker/mystic_auth/dockerfiles/backend.Dockerfile` (same image, one-shot) | Runs `alembic upgrade head` then exits. In prod, `backend` and `procrastinate_worker` wait on its success |
| `bugsink` | `docker/mystic_auth/dockerfiles/bugsink.Dockerfile` | Self-hosted error monitoring that starts by default with the stack. See [Error Monitoring](../error-monitoring/overview.md) |
| `bugsink-seed` | `bugsink.Dockerfile` (same build, one-shot) | Runs once `bugsink` is healthy. It creates a team and project named after `APP_NAME` idempotently and writes seeded DSNs into the `bugsink_dsn` volume. Locally, both backend and frontend DSN forms are written and read at startup. In prod, only the backend form is written because `frontend`'s `VITE_SENTRY_DSN` is baked in at image build time |
| `ntfy` | `binwiederhier/ntfy` (pinned by digest, pulled) | Self-hosted push server for private security alerts, in every production-shaped mode. Its public address is `NTFY_BASE_URL`. See [Private security alerts with ntfy](../error-monitoring/ntfy-alerts.md) |
| `caddy` | `caddy:2-alpine` (pinned by digest, pulled) | `prod` only: the public entrypoint on ports 80/443, with automatic Let's Encrypt certificates |
| `cloudflared` | `docker/mystic_auth/dockerfiles/cloudflared.Dockerfile` | Optional local-prod ingress: a patched Cloudflare Named Tunnel build with a file-backed token secret and a runtime launcher that drops to UID/GID 65532. See [Cloudflare Named Tunnel](../deployment/local-prod/cloudflare-named-tunnel.md) |
| `tailscale` | Pulled, not built | Optional provider-specific local-prod tunnel. See [Local-Prod Deployment](../deployment/local-prod/README.md#which-tunnel-do-i-want) for its limits. |
| `ngrok` | `docker/mystic_auth/dockerfiles/ngrok.Dockerfile` (the official `ngrok/ngrok` image's statically-linked binary, copied onto bare `scratch` - no OS, no shell) | The `local-prod-ngrok` tunnel. Same proxy role as `cloudflared`/`tailscale` above, built instead of pulled directly because the vendor's own debian/alpine images carry a large, mostly-unused OS package set the agent binary never touches |
| `geoipupdate` | `docker/mystic_auth/dockerfiles/geoipupdate.Dockerfile` | Optional, off by default (`geoip` Compose profile): MaxMind's updater built from its digest-verified source release on the pinned Go toolchain, keeping `backend`'s GeoLite2-City `.mmdb` current when valid credentials are configured. See [Session Geolocation](../geolocation/overview.md) |
| `db_backup` | `docker/mystic_auth/dockerfiles/db-backup.Dockerfile` | On by default in every production-style Compose file: dumps both databases to `./backups` on a loop. Its dump/upload loop runs as UID/GID 10001 after a short root-owned bind-mount normalization step. See [Database Backups](../deployment/database-backups.md) |

---

## Windows PowerShell scripts

Every shell script under `scripts/mystic_auth/` and `local-scripts/mystic_auth/` has a `.ps1`
twin beside it with the same name and behavior, so the stack can be started and maintained from
native Windows PowerShell. The exception is `scripts/mystic_auth/upstream-sync/`, whose
`sync-upstream-*.sh` parts are loaded by the Bash entry point and so
are run through the Bash entry point and its Windows wrapper. `ci/mystic_auth/tooling.ps1` checks
the PowerShell side; see [Local Validation](../cicd/local-validation.md#tooling-and-windows-powershell).

---

`backend`, `procrastinate_worker`, and `alembic` all build from
the same `docker/mystic_auth/dockerfiles/backend.Dockerfile` image with different `command:`
overrides. This keeps dependency versions and application code identical
across all three roles.

The `postgres` service mounts `docker/mystic_auth/postgres-init/` to
`/var/lib/postgres/initdb/` - Chainguard's postgres image uses this path
for first-boot init scripts, not the official image's
`/docker-entrypoint-initdb.d/` (per its own
`/usr/bin/docker-entrypoint.sh`; mounting at the official path silently
runs nothing, and Bugsink then fails to find its database on first boot). On a fresh volume, the script creates the separate `bugsink`
database, so Bugsink does not need a second Postgres container.

Production-style Compose modes isolate Postgres and Valkey on separate
internal networks. `backend` and `procrastinate_worker` join both data
networks; `alembic`, Bugsink, and its seed service join only `postgres_net`.
The backup sidecar joins `postgres_net` and its dedicated upload egress
network, but never joins Valkey's network. `geoipupdate` uses only its egress
network and the shared GeoIP volume. The public frontend and tunnel stay on
`frontend_proxy`; only `backend` joins that network, so the frontend cannot
reach either data service directly. Backend outbound OAuth and SMTP traffic
uses a separate egress network.

---

## Startup order

```mermaid
%%{init: {"themeVariables": {"lineColor": "#334155"}} }%%
flowchart TD
    subgraph Data["Data layer"]
        postgres(("postgres"))
        valkey(("valkey"))
    end
    subgraph App["Application<br/>services"]
        alembic["alembic<br/>runs once,<br/>exits"]
        backend["backend"]
        worker["procrastinate<br/>_worker"]
        frontend["frontend"]
    end
    subgraph Monitoring["Error monitoring"]
        bugsink["bugsink"]
        bugsinkseed["bugsink-seed<br/>runs once,<br/>exits"]
    end
    postgres --> alembic
    alembic -->|"prod: waits for<br/>success,<br/>dev: no gate"| backend
    alembic --> worker
    postgres --> backend
    valkey --> backend
    postgres --> worker
    backend -->|healthy| frontend
    postgres --> bugsink
    bugsink -->|healthy| bugsinkseed
    linkStyle default stroke:#334155,stroke-width:2px
```

---

## More on this topic

- [Dockerfiles](dockerfiles.md): the backend and frontend image build stages, `nginx.frontend.conf`, `.dockerignore`, and why `frontend` sets `pull_policy: build`.
- [Compose Modes](compose-modes.md): dev vs. production compose differences, and why each compose file declares its own Compose project name.
- [Healthchecks](healthchecks.md): the per-service healthcheck table.
- [Dev Workflow](dev-workflow.md): the dev-up helper scripts, running one-off commands inside a container, and why `/app/logs` is a named volume.
- [Docker Validation History](validation-history.md): live verification notes.

---
