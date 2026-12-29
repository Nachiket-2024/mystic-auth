#!/usr/bin/env bash
# Regression test for ci/mystic_auth/frontend-e2e-stack.sh isolation: prepare
# must apply the E2E_* overrides after copying the examples, up must refuse
# when the project, subnet or a port is already in use, and a run that never
# started a stack must not query or delete one.
# Runs in a temporary copy with a fake docker, so it never starts anything.
set -euo pipefail

BASE="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../../.." && pwd)"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

mkdir -p "$TMP/bin" "$TMP/ci/mystic_auth" "$TMP/scripts/mystic_auth/docker/lib" "$TMP/env/mystic_auth" "$TMP/env/app"
cp "$BASE/ci/mystic_auth/frontend-e2e-stack.sh" "$TMP/ci/mystic_auth/"
cp "$BASE/scripts/mystic_auth/docker/lib/dev-mount-points.sh" "$TMP/scripts/mystic_auth/docker/lib/"
cp "$BASE/env/mystic_auth/.env.dev.example" "$TMP/env/mystic_auth/"
# The app's example belongs to downstream projects, so its contents must not
# change this test. Cases that need app settings write them below.
: > "$TMP/env/app/.env.dev.example"

# Fake docker: FAKE_CONTAINERS / FAKE_SUBNETS control what "exists".
cat > "$TMP/bin/docker" <<'DOCKER'
#!/usr/bin/env bash
case "$1" in
  ps) printf '%s' "${FAKE_CONTAINERS:-}" ;;
  network)
    case "$2" in
      ls) [ -n "${FAKE_SUBNETS:-}" ] && echo net1 ;;
      inspect) shift 2; printf '%s \n' "${FAKE_SUBNETS:-}" ;;
    esac ;;
  compose)
    echo "compose $*" >> "$FAKE_LOG"
    case " $* " in *" port "*) echo "${FAKE_PUBLISHED:-}" ;; esac ;;
esac
DOCKER
chmod +x "$TMP/bin/docker"
export PATH="$TMP/bin:$PATH" FAKE_LOG="$TMP/log"
cd "$TMP"
script=ci/mystic_auth/frontend-e2e-stack.sh
fail() { echo "FAIL: $*" >&2; exit 1; }
env_file=env/mystic_auth/.env.dev

# The script's refusals start with ::error::, which GitHub Actions turns into
# an annotation. Capture them here so a passing run shows none.
expect_refusal() { # <VAR=value> <expected message>
  local output
  if output="$(env "$1" "$script" up 2>&1)"; then fail "up must refuse: $2"; fi
  # On a mismatch, show the output with "::" broken so it stays plain text.
  grep -qF "$2" <<<"$output" || fail "expected '$2', got: ${output//::/: :}"
}

reset_run() {
  rm -f "$env_file" env/app/.env.dev env/mystic_auth/.env.dev.ci-created env/mystic_auth/.env.dev.ci-up
  : > "$FAKE_LOG"
}

# High ports, so a dev stack running on this machine cannot affect the test.
export E2E_POSTGRES_HOST_PORT=45433 E2E_VALKEY_HOST_PORT=46380
export E2E_BACKEND_HOST_PORT=48000 E2E_FRONTEND_HOST_PORT=45173 E2E_BUGSINK_HOST_PORT=48010
E2E_COMPOSE_PROJECT_NAME=iso-e2e E2E_DOCKER_SUBNET=172.31.9.0/24 "$script" prepare
for line in COMPOSE_PROJECT_NAME=iso-e2e DOCKER_SUBNET=172.31.9.0/24 \
  POSTGRES_HOST_PORT=45433 VALKEY_HOST_PORT=46380 BACKEND_HOST_PORT=48000 \
  FRONTEND_HOST_PORT=45173 BUGSINK_HOST_PORT=48010 \
  BACKEND_BASE_URL=http://localhost:48000 FRONTEND_BASE_URL=http://localhost:45173 \
  VITE_API_BASE_URL=http://localhost:48000 BUGSINK_BASE_URL=http://localhost:48010 \
  JWT_ISSUER=http://localhost:48000 MAX_REQUESTS_PER_WINDOW=1000 \
  GOOGLE_REDIRECT_URI=http://localhost:48000/auth/oauth2/callback/google; do
  grep -qx "$line" "$env_file" || fail "override not applied: $line"
done

# A refused "up" must leave the other stack alone, including on teardown.
expect_refusal FAKE_CONTAINERS=abc123 "Compose project 'iso-e2e' already has containers"
expect_refusal FAKE_SUBNETS=172.31.9.0/24 "Docker subnet 172.31.9.0/24 is already used by another network"
python3 -c 'import socket,time; s=socket.socket(); s.bind(("127.0.0.1",48000)); s.listen(8); print(flush=True); time.sleep(60)' > "$TMP/listening" &
listener=$!
until [ -s "$TMP/listening" ]; do
  kill -0 "$listener" 2>/dev/null || fail "could not listen on port 48000; is something else using it?"
  sleep 0.1
done
expect_refusal FAKE_CONTAINERS= "Host port 48000 is already in use"
kill "$listener"
wait "$listener" 2>/dev/null || true
for command in wait-backend wait-frontend smoke seed-matrix stop-frontend logs; do
  if "$script" "$command" >/dev/null; then fail "$command ran without a started stack"; fi
done
"$script" down
[ ! -s "$FAKE_LOG" ] || fail "compose ran for a stack this run never started"
[ ! -e "$env_file" ] || fail "down did not remove the env files it created"

reset_run
"$script" prepare
"$script" up || fail "up should pass for a free project, subnet and ports"
grep -q 'compose.*up -d' "$FAKE_LOG" || fail "up did not reach compose"
# Otherwise Docker creates these as root.
[ -d frontend/node_modules ] && [ -d backend/logs ] || fail "up did not create the mount points"
for command in wait-backend wait-frontend smoke; do
  if FAKE_PUBLISHED='' "$script" "$command" >/dev/null; then
    fail "$command passed although this stack publishes no port"
  fi
done
# shellcheck disable=SC2016
urls="$("$script" run sh -c 'echo "$PLAYWRIGHT_BASE_URL $E2E_API_BASE_URL $VITE_API_BASE_URL $PLAYWRIGHT_PORT"')"
[ "$urls" = "http://localhost:45173 http://localhost:48000 http://localhost:48000 45173" ] \
  || fail "run exported the wrong URLs: $urls"
"$script" down
grep -q 'compose.*down -v' "$FAKE_LOG" || fail "down did not remove the stack it started"

reset_run
unset E2E_POSTGRES_HOST_PORT E2E_VALKEY_HOST_PORT E2E_BACKEND_HOST_PORT E2E_FRONTEND_HOST_PORT E2E_BUGSINK_HOST_PORT
"$script" prepare backend-suite
grep -qx 'COMPOSE_PROJECT_NAME=mystic-auth-dev' "$env_file" || fail "defaults changed without overrides"
grep -qx 'BACKEND_BASE_URL=http://localhost:8000' "$env_file" || fail "default URL changed without overrides"
if grep -qx 'MAX_REQUESTS_PER_WINDOW=1000' "$env_file"; then fail "backend-suite raised the request limit"; fi

# A downstream app may set any of these in its own env file, which Compose
# reads second. prepare and the guards must still win over it.
reset_run
cat >> env/app/.env.dev.example <<'APP'
COMPOSE_PROJECT_NAME=app-project
DOCKER_SUBNET=172.31.8.0/24
POSTGRES_HOST_PORT=45001
VALKEY_HOST_PORT=45002
export BACKEND_HOST_PORT="45003" # app port
FRONTEND_HOST_PORT = 45004
BUGSINK_HOST_PORT=45005
FRONTEND_BASE_URL=http://localhost:45004
BACKEND_BASE_URL=http://localhost:45003
FRONTEND_BASE_URL=http://127.0.0.1:45004
EMAIL_ENABLED=true
BUGSINK_SUPERUSER_EMAIL=app@example.com
MAX_REQUESTS_PER_WINDOW=7
MAX_REQUESTS_PER_WINDOW=8
APP
app_file=env/app/.env.dev

# Without overrides, the app's values are the ones in effect and get checked.
"$script" prepare backend-suite
expect_refusal FAKE_CONTAINERS=abc123 "Compose project 'app-project' already has containers"
expect_refusal FAKE_SUBNETS=172.31.8.0/24 "Docker subnet 172.31.8.0/24 is already used by another network"
"$script" up
# shellcheck disable=SC2016
urls="$("$script" run sh -c 'echo "$PLAYWRIGHT_BASE_URL $E2E_API_BASE_URL"')"
[ "$urls" = "http://localhost:45004 http://localhost:45003" ] || fail "run ignored the app's ports: $urls"
"$script" down

reset_run
E2E_COMPOSE_PROJECT_NAME=iso-e2e E2E_DOCKER_SUBNET=172.31.9.0/24 \
  E2E_POSTGRES_HOST_PORT=46001 E2E_VALKEY_HOST_PORT=46002 E2E_BACKEND_HOST_PORT=46003 \
  E2E_FRONTEND_HOST_PORT=46004 E2E_BUGSINK_HOST_PORT=46005 "$script" prepare
for line in COMPOSE_PROJECT_NAME=iso-e2e DOCKER_SUBNET=172.31.9.0/24 \
  POSTGRES_HOST_PORT=46001 VALKEY_HOST_PORT=46002 BACKEND_HOST_PORT=46003 \
  FRONTEND_HOST_PORT=46004 BUGSINK_HOST_PORT=46005 EMAIL_ENABLED=false \
  BUGSINK_SUPERUSER_EMAIL= MAX_REQUESTS_PER_WINDOW=1000 \
  BACKEND_BASE_URL=http://localhost:46003 FRONTEND_BASE_URL=http://127.0.0.1:46004; do
  key="${line%%=*}"
  # The last assignment is the one Compose uses.
  [ "$(grep -E "^(export )?${key} ?=" "$app_file" | tail -n1)" = "$line" ] \
    || fail "app env file still overrides: $line"
done
# A repeated URL keeps its own host, and every copy gets the new port.
grep -qx 'FRONTEND_BASE_URL=http://localhost:46004' "$app_file" \
  || fail "earlier copy of a repeated URL was not rewritten"
if grep -qE '4500[1-5]' "$app_file"; then fail "an old port remains in the app env file"; fi
grep -qx 'VITE_API_BASE_URL=http://localhost:46003' "$env_file" \
  || fail "URL for the app's old port was not rewritten"

# A shell variable would beat both files, so a different value is refused.
for conflict in COMPOSE_PROJECT_NAME=other BACKEND_HOST_PORT=45003 EMAIL_ENABLED=true; do
  expect_refusal "$conflict" "Shell variable ${conflict%%=*}="
done
[ ! -s "$FAKE_LOG" ] || fail "compose ran despite a conflicting shell variable"
EMAIL_ENABLED=false BACKEND_HOST_PORT=46003 "$script" up || fail "matching shell values must pass"
: > "$FAKE_LOG"
if COMPOSE_PROJECT_NAME=other "$script" down >/dev/null; then fail "down ran with a conflicting project name"; fi
[ ! -s "$FAKE_LOG" ] || fail "compose ran down for another project"
"$script" down

echo "frontend-e2e-stack tests passed"
