# Docker: Dockerfiles

---

*New to a term here? See the [Infrastructure Glossary](../glossary/infrastructure.md).*

---

## Backend and frontend images

- **`docker/mystic_auth/dockerfiles/backend.Dockerfile`**: four named stages (`builder`, `test-deps`, `runtime`, `test`), with `builder` and `runtime` on `python:3.15-alpine` (Alpine, not Debian: when I compared them with Trivy, the Debian slim image had 50+ High/Critical findings in unpatched OS packages and the Alpine one had none).
  - `builder` compiles native extensions (`gcc`, `musl-dev`, `postgresql-dev`, `libffi-dev`, since Alpine has no prebuilt manylinux wheels for these against musl libc the way Debian does) into an isolated venv.
  - `runtime` (`apk upgrade`d to pull in any Alpine security patches released since the base image tag was built, running as a non-root `app` user) copies that venv plus the app source; no system `libpq` package is needed, since `psycopg[binary]` bundles its own and `asyncpg` speaks the wire protocol itself. `pip` (and any bundled `setuptools`) is then stripped from both the venv and the base image's system site-packages, since the running app never imports or invokes them and their vendored bundled dependencies are pure CVE/attack-surface liability with no runtime upside. This is the image `backend`, `procrastinate_worker`, and `alembic` all deploy from, and the default target when none is passed.
  - Copies `THIRD_PARTY_NOTICES/backend/` into `/usr/share/licenses/mystic-auth/backend/`, so the runtime image carries the backend dependency notices with the software it distributes.
  - `test` builds on top of `runtime` and replaces its venv with the `test-deps` venv, which already contains `backend/requirements-dev.txt` and pip. This lets `docker-full-suite` (CI) run the full backend suite against the actual pinned dependency set inside the real image, without test tools shipping in the `runtime` image everyone else deploys.
  - Selected via the `backend` service's `target: ${BACKEND_BUILD_TARGET:-runtime}` in `docker/mystic_auth/compose/docker-compose.dev.yml`; CI builds `--target runtime` for the real image and sets `BACKEND_BUILD_TARGET=test` only for the `docker-full-suite` job.
  - Ships a `HEALTHCHECK` against `/health/ready` as a fallback for when the image runs outside Compose (Compose's own healthcheck, defined per-service, is what actually gates dependent-service startup).
  - Alpine's `adduser -S` assigns a different UID than the old Debian image did, so an existing `backend_logs` volume from before this migration needs `docker volume rm backend_logs` (or a chown) once; a fresh volume just inherits the right owner.
- **`docker/mystic_auth/dockerfiles/frontend.Dockerfile`**: three stages:
  - `dev` (default target: `node:22.24.0-bookworm`, Vite dev server with HMR, port 5173, runs as root since the container needs to `npm install` against the bind-mounted `frontend/` and root avoids host/container UID mismatches on the bind mount: the `production` stage below is the one that runs as a non-root user).
  - `builder` (compiles the production bundle; takes `VITE_API_BASE_URL`/`VITE_APP_NAME`/`VITE_SENTRY_DSN`/`VITE_SENTRY_ENVIRONMENT` as build args, since this stage has no bind-mounted `frontend/.env` to read them from the way `dev` does: wired from that mode's `env/` file via each production-style Compose file's `build.args`, see [Environment and Runtime Configuration](../deployment/environment.md#5-required-production-review)).
  - `production` (`nginx:stable-alpine`, `apk upgrade`d for the same reason as the backend's above, serving the static build as a non-root `nginx` user, port 80, `HEALTHCHECK` via `wget`).
  - Copies `THIRD_PARTY_NOTICES/frontend/` into the static root. The production image serves the notices and a directory listing at `/third-party-notices/`.

- **`docker/mystic_auth/dockerfiles/db-backup.Dockerfile`**: a separate
  production-only image based on a digest-pinned Wolfi base. It installs the
  exact PostgreSQL 19.0 client package used by the pinned `postgres` service,
  so `pg_dump`/`pg_restore` match the server version. Installed OS packages
  are upgraded during each build. It compiles a checksum-pinned rclone
  release with a current Go toolchain, then adds only the PostgreSQL client,
  Bash (used by the backup scripts), CA certificates, `curl`, OpenSSL, `shadow` (for the service account),
  `util-linux` (for `setpriv`), and the backup helper scripts. The backup
  loop runs as UID/GID 10001. Package names, exact versions, and SPDX license
  identifiers, plus rclone's full notices, are retained under
  `/usr/share/licenses/mystic-auth/db-backup/`. The Compose entrypoint
  briefly starts as root only when it needs to normalize a bind-mounted
  backup directory, then drops privileges. CI builds, scans, and generates
  an SBOM for this image separately because its dependency surface is
  independent of the backend and frontend images.
- **`docker/mystic_auth/dockerfiles/ngrok.Dockerfile`** (`local-prod-ngrok`
  only): copies the statically-linked `ngrok` binary and a CA bundle out of
  the official `ngrok/ngrok` image onto bare `scratch` (no OS, no shell),
  plus two small Go binaries built and tested here: a healthcheck and the
  supervisor that runs the agent. Confirmed via `trivy image`: the vendor's own debian-based
  image carried 340 vulnerabilities (228 with no fix published by Debian at
  all), this cuts that to the vulnerabilities in ngrok's compiled Go
  dependencies, with no unrelated OS-package findings, at roughly a tenth
  the image size (~44MB vs 418MB). The pinned upstream binary (ngrok
  3.39.17) is still built with Go 1.27.3 and reports five High standard-library
  findings fixed in Go 1.27.5; CI tracks those in the image-scoped exception
  file `ci/mystic_auth/trivy-ngrok.ignore.yaml`, expiring 2027-01-12, while
  waiting for a rebuilt vendor release. Every other image keeps the full gate.
  `--authtoken` is passed as a CLI flag on the
  compose service's `command:` instead of the vendor image's env-var-to-
  config-file entrypoint rewrite, since there's no entrypoint script here to
  do that rewrite; this also means the service can run `read_only: true`,
  which the vendor image could not (its entrypoint needs to write a config
  file at startup).
- **`docker/mystic_auth/dockerfiles/cloudflared.Dockerfile`** (`local-prod-cloudflare`): builds a digest-verified Cloudflare Tunnel source release on a pinned Go toolchain, upgrades the vulnerable `klauspost/compress` dependency to a fixed release, runs the tunnel and credential-launcher tests during the build, and copies only the static binaries, CA bundle, and dependency notices into `scratch`. A PID 1 launcher reads the Compose secret, copies it into a private tmpfs file, then drops supplementary groups, GID, and UID before starting `cloudflared`. Only the launcher has `DAC_OVERRIDE`, which lets it read the host-owned 0600 secret mount; the capability is discarded on the UID transition. The account token stays out of argv and environment while the tunnel runs as UID/GID 65532.
- **`docker/mystic_auth/dockerfiles/geoipupdate.Dockerfile`** (`geoip` profile): builds a digest-verified MaxMind `geoipupdate` source release on the pinned Go toolchain, runs its tests, and ships it on a patched Alpine base with upstream's own `entry.sh` update loop and the dependency notices. `geoipupdate-entrypoint.sh` reruns that loop after a failure, because `backend` waits for this service and Compose stops waiting when a container exits. Replaces the vendor image, which lagged behind Go and Alpine security fixes. Runs as a fixed non-root user and group (100:101); the `geoipupdate-init` Compose service gives them the data volume first.
- **`docker/mystic_auth/dockerfiles/bugsink.Dockerfile`**: the digest-pinned `bugsink/bugsink:2` image with only the Debian packages that have a security fix the newest Bugsink release does not include yet (listed in the Dockerfile, with their CVEs). It keeps the vendor's `bugsink` user and entry command. CI builds it, scans it and generates its SBOM, so a new fixable High or Critical finding fails the job. Remove a package from it once the pinned image ships the fix.

CI builds and scans the Cloudflare Tunnel image alongside the other runtime
images, verifies its shipped notices, and generates a validated SPDX JSON
SBOM tied to the built image ID.

Both `runtime` and `production` re-run their package-manager upgrade on every build rather than pinning to a snapshot, so a rebuild always picks up whatever Alpine security patches have been published since the base image tag was last republished, rather than waiting on the next `python`/`nginx` tag release.
- **`docker/mystic_auth/nginx/nginx.frontend.conf`**: SPA fallback to `index.html`, gzip, security headers (`X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`, CSP, and `Strict-Transport-Security`). Sends HSTS itself, unlike the backend's own copy of this header set which gates it on `ENVIRONMENT == "production"`: this stage only ever ships in a production-shaped deployment, so it can send it unconditionally, and needs to since the local-prod-ngrok/cloudflare/tailscale tunnel modes have no other layer in front of it that would (see [Security Hardening: HTTP Layer](../security/hardening-http.md#security-response-headers)).
- **`docker/mystic_auth/nginx/csp-allow-sentry.sh`**: runs while the frontend `production` stage builds and adds the `VITE_SENTRY_DSN` origin to `connect-src`. Without a DSN the policy is unchanged.
- **One logo file:** `frontend/public/logo.png`, if present, ships in the frontend bundle and is copied into the backend image for emails. Dev Compose mounts `frontend/public/` read-only into `backend` and `procrastinate_worker` ([Where the brand shows up](../appearance/overview.md#where-the-brand-shows-up)).
- The production frontend exposes its dependency notices under `/third-party-notices/`; the backend image keeps its notices under `/usr/share/licenses/mystic-auth/backend/`. See [Third-party notices](../../../THIRD_PARTY_NOTICES/README.md) for the package inventory and regeneration notes.
- **`.dockerignore`** (repo root: the build context for both Dockerfiles above is `.`, not `backend/`/`frontend/` individually, so its patterns are written relative to the repo root): excludes `backend/logs/` (real local request logs, previously leaking into the backend image: a real bug, not a hypothetical one, see [Security Decisions](../security/decisions-infra.md#dockerignore-previously-let-local-files-leak-into-built-images)) and `**/`-recursive patterns for `__pycache__/`/`*.pyc`/`.pytest_cache/` (bare patterns without the `**/` prefix looked like they should already match at any depth but empirically didn't).

---

## Why `frontend` sets `pull_policy: build`

- `frontend`, `geoipupdate` and (in `local-prod-cloudflare`) `cloudflared` are the only services in the compose files with both `image:` (for example `${COMPOSE_PROJECT_NAME}-frontend`, one per Compose project so building one never overwrites another's image) and `build:` set. The shipped env examples provide the mode specific default project names.
- Every other service either only has `build:` (nothing to pull) or only has `image:` (postgres, valkey, bugsink, ntfy, caddy, genuinely pulled from a registry).
- Without `pull_policy: build`, Compose attempts a pull of `image:` first on every run. That pull fails because these local tags are not published, before Compose falls back to building. This is harmless but noisy on every startup.
- `pull_policy: build` skips straight to building.

---

See [Docker Overview](overview.md) for the full service list, or
[Compose Modes](compose-modes.md) for dev vs. production differences.

---
