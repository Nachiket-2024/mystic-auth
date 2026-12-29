# CI Local Validation

---

*Part of the [CI/CD Overview](overview.md). These commands mirror the local
checks in `.github/workflows/ci.yml`; they do not reproduce GitHub-hosted
runner behavior or artifact upload.*

Run commands from the repository root. Backend suites need the configured
Postgres and Valkey services. Compose commands always use both ownership
overrides and both env files, with MysticAuth first. Never overwrite an
existing runtime env file to make a check run.

---

## Host tools

Besides the language toolchains, a few checks shell out to host programs:

- **Docker with the Compose plugin** (`docker compose`, not the old `docker-compose`): the Docker image builds and the browser E2E runner (`ci/mystic_auth/frontend-e2e-stack.sh`) start a disposable Compose stack.
- **`jq`**: the image SBOM validation step in `.github/workflows/ci.yml` uses it to check and summarize each SBOM. GitHub-hosted runners ship with it; on a local machine or a self-hosted runner, install it (for example `sudo apt-get install jq`).

---

```mermaid
%%{init: {"themeVariables": {"lineColor": "#334155"}} }%%
flowchart TD
    A["Backend: audit, lint, typecheck, security"]
    B["Start Postgres + Valkey,<br/>alembic upgrade head + check"]
    C["Backend tests in CI order:<br/>unit, integration, security (90% gate), performance"]
    D["Frontend: audit, typecheck, lint,<br/>test-coverage, build"]
    E["Tooling guards, Docker builds,<br/>browser E2E"]
    A --> B --> C --> D --> E
    class E terminal
    classDef terminal fill:#dcfce7,stroke:#16a34a,color:#14532d
    linkStyle default stroke:#334155,stroke-width:2px
```

---

## Backend and frontend

Install dependencies as in CI, then run the same wrappers:

```bash
# Backend dependency audit, lint, types, and security
ci/mystic_auth/backend.sh audit-dependencies
ci/mystic_auth/backend.sh lint
ci/app/backend.sh lint
ci/mystic_auth/backend.sh typecheck
ci/app/backend.sh typecheck
ci/mystic_auth/backend.sh security
ci/app/backend.sh security

# With Postgres and Valkey available, run migrations and tests in CI order
(cd backend && alembic upgrade head && alembic check)
ci/app/backend.sh unit
ci/mystic_auth/backend.sh unit
ci/mystic_auth/backend.sh integration
ci/mystic_auth/backend.sh security-tests
ci/mystic_auth/backend.sh performance

# Frontend
ci/app/frontend.sh audit
ci/app/frontend.sh typecheck
ci/app/frontend.sh lint
ci/app/frontend.sh test-coverage
ci/app/frontend.sh build
```

CI copies `frontend/.env.example` to the ignored runtime file `frontend/.env`
before frontend checks. Locally, make that copy only when the file is absent;
remove it after validation only if this run created it. Never overwrite an
existing `frontend/.env`.

The app and MysticAuth unit suites append to the same coverage data. Run the
integration and security suites in order so the final 90% gate sees cumulative
coverage, as it does in CI. The performance suite is non-blocking in GitHub
Actions because timing varies between shared runners. Do not run it while images
are building; CPU contention alone can exceed its time limits.

If you run a frontend check inside a `node` container instead of on the host,
add `--user "$(id -u):$(id -g)" -e HOME=/tmp` to `docker run`, or it leaves
`root`-owned files in `frontend/node_modules`.

---

## Tooling and Windows PowerShell

Run the `tooling-tests` checks through the repository entry point:

```bash
for check in script-paths split-paths platform-wrappers image-digests \
  log-rotation third-party-notices action-pinning readonly-rootfs env-tools upstream-sync \
  backup-freshness backup-encryption backup-network backup-cleanup postgres-healthcheck host-backend frontend-csp geoip-profile e2e-stack image-scan; do
  ci/mystic_auth/tooling.sh "$check"
done
```

On a Windows laptop with this checkout in WSL2, invoke the Windows regression
through `powershell.exe`; `pwsh` inside WSL2 is not required:

```bash
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "$(wslpath -w "$PWD/ci/mystic_auth/tooling.ps1")"
```

The GitHub Actions Windows runner is still the authoritative hosted result.

---

## Secrets scan

Gitleaks needs the full Git history to match CI:

```bash
gitleaks detect --source . --redact
```

The workflow also runs the pinned Trivy image with the JWT-aware secret
scanner. Run the same image and flags locally, keeping any scan output out of
the terminal if it could contain a detected value:

```bash
docker run --rm -v "$PWD:/repo:ro" \
  aquasec/trivy:0.77.0@sha256:6c905f47039ccead7e05e9c452b9a880e02d5a410d7eb6b70fa71fd9f7f54a36 \
  fs --scanners secret --exit-code 1 --no-progress /repo
```

CI only sees tracked files, but `$PWD` also includes ignored local folders such
as saved test traces, which can contain session cookies and fail the scan. To
match CI, copy `git ls-files -co --exclude-standard` into a scratch directory
and mount that instead.

---

## CodeQL

`.github/workflows/codeql.yml` runs only on GitHub Actions. Locally, check that
its action references are SHA-pinned with `ci/mystic_auth/tooling.sh action-pinning`
and that the YAML parses. Do not call the scan passed until the hosted run
finishes and its results appear in the repository's Security tab.

---

## Docker images and Compose

The image job builds and scans these exact targets:

```bash
docker build --target runtime -f docker/mystic_auth/dockerfiles/backend.Dockerfile -t backend:ci .
docker build --target production -f docker/mystic_auth/dockerfiles/frontend.Dockerfile -t frontend:ci .
docker build -f docker/mystic_auth/dockerfiles/db-backup.Dockerfile -t db-backup:ci .
docker build -f docker/mystic_auth/dockerfiles/ngrok.Dockerfile -t ngrok:ci .
docker build -f docker/mystic_auth/dockerfiles/cloudflared.Dockerfile -t cloudflared:ci .
docker build -f docker/mystic_auth/dockerfiles/geoipupdate.Dockerfile -t geoipupdate:ci .
docker build -f docker/mystic_auth/dockerfiles/bugsink.Dockerfile -t bugsink:ci .
```

Then scan them with the script CI runs:

```bash
ci/mystic_auth/image-scan.sh               # all seven
ci/mystic_auth/image-scan.sh frontend:ci   # only the ones named
```

It applies `ci/mystic_auth/trivy-ngrok.ignore.yaml` to `ngrok:ci` only (dated
exceptions for vendor-built Go findings; an expired entry makes the scan fail
again). CI verifies dependency notices, frontend nginx behavior,
the ngrok binary, and generates SPDX JSON SBOMs from the exact image IDs.
GitHub artifact upload and hosted runner metadata cannot be reproduced locally.
The SBOM validation and manifest steps use `jq`, which a bare Linux or WSL host
may not have. Install it (`apt install jq`) or run it from a container, for
example `docker run --rm -i -v "$PWD:/w" -w /w ghcr.io/jqlang/jq ...`.

To generate the same SBOMs locally, install `syft` at the version CI pins
(`syft-version` in `.github/workflows/ci.yml`, currently v1.58.0) and run it on
each built image, for example `syft backend:ci -o spdx-json=sbom/backend-runtime.spdx.json`.
Then run the `jq` checks from the "Validate and package image SBOMs" step.

To validate all Compose files, CI copies each `.example` file to its runtime
name only after checking none of those paths already exists, then removes only
the files it created. Use the same safeguard for a local run. Production
Compose boot still requires valid deployment credentials; render production
configuration with examples where supported, but record credential-dependent
boot and public host checks separately.

---

## Browser E2E and disposable stack

CI runs `chromium-desktop`, `chromium-mobile`, `firefox-desktop`, and
`webkit-desktop` as separate jobs, each with its own Compose project. To run
one project locally, install the matching Playwright browser in `frontend/`,
then use the stack helper from the repository root:

```bash
ci/mystic_auth/frontend-e2e-stack.sh prepare
ci/mystic_auth/frontend-e2e-stack.sh up
ci/mystic_auth/frontend-e2e-stack.sh wait-backend
ci/mystic_auth/frontend-e2e-stack.sh seed-matrix
ci/mystic_auth/frontend-e2e-stack.sh wait-frontend
ci/mystic_auth/frontend-e2e-stack.sh smoke
ci/mystic_auth/frontend-e2e-stack.sh stop-frontend
```

Run MysticAuth with the project name and worker count from the workflow matrix.
`run` points Playwright at the stack's ports:

```bash
EMAIL_ENABLED=false PLAYWRIGHT_USE_PREVIEW=1 PLAYWRIGHT_WORKERS=2 \
ci/mystic_auth/frontend-e2e-stack.sh run \
  ci/mystic_auth/frontend-e2e.sh --project=chromium-desktop
```

Use `PLAYWRIGHT_WORKERS=1` for WebKit. Run `ci/app/frontend-e2e.sh` once from
the Chromium desktop run, also through `frontend-e2e-stack.sh run`. That job
also runs:

```bash
ci/mystic_auth/tooling.sh backup-roundtrip
ci/mystic_auth/tooling.sh restore-drill
```

Always tear down the disposable stack after the run, including after a failure:

```bash
ci/mystic_auth/frontend-e2e-stack.sh down
```

The helper refuses to overwrite existing `env/mystic_auth/.env.dev` or
`env/app/.env.dev` files and removes only files it created. The example values
use the same Compose project name, subnet and host ports as a normal dev stack.
On a machine with a real dev stack, run the helper from a throwaway copy of the
tree and give `prepare` unused values, which it applies after it copies the
examples (editing the env file before `prepare` does not work, because
`prepare` rewrites it):

```bash
E2E_COMPOSE_PROJECT_NAME=mystic-auth-e2e E2E_DOCKER_SUBNET=172.31.9.0/24 \
E2E_POSTGRES_HOST_PORT=15433 E2E_VALKEY_HOST_PORT=16380 \
E2E_BACKEND_HOST_PORT=18000 E2E_FRONTEND_HOST_PORT=15173 \
E2E_BUGSINK_HOST_PORT=18010 \
  ci/mystic_auth/frontend-e2e-stack.sh prepare
```

`prepare` also updates the matching `localhost` URLs. If `env/app/.env.dev`
sets one of these keys, or one that `prepare` forces (`EMAIL_ENABLED`,
`BUGSINK_SUPERUSER_EMAIL`, `MAX_REQUESTS_PER_WINDOW`), `prepare` changes it
there too, because Compose gives that file priority. Without an `E2E_*`
override, the app file's value is the one used and checked.

A shell variable wins over both files, so the helper refuses to run when the
shell's value differs from theirs for the project name, subnet, a host port,
`EMAIL_ENABLED` or `BUGSINK_SUPERUSER_EMAIL`. Unset it, then run again. `up`
refuses to start when the project already has containers, or when the subnet or
a port is in use. The commands that use the stack, including the volume removal
in `down`, act only after this run's `up` passed those checks.

---

## Main-only Docker full suite

The `docker-full-suite` job runs only on pushes to `main`. It builds the backend
test target and frontend container, then reruns the complete backend and
frontend suites through the running Compose services. It uses the same stack
helper (`prepare backend-suite`, `up-backend`, `wait-backend`, `wait-worker`,
`up-frontend`, `compose exec`, `down`), so the isolation variables above work
here too. Set `BACKEND_BUILD_TARGET=test` for `up-backend`, and take the test
commands from `.github/workflows/ci.yml`.

GitHub Actions artifact uploads, hosted-runner behavior, and live deployment
checks remain GitHub- or deployment-specific. Report each one as not run when
it cannot be reproduced locally.

---
