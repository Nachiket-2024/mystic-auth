#!/usr/bin/env bash
# Runs a disposable dev stack for browser E2E and the Docker full suite.
# To run it beside a real dev stack, set these before "prepare":
#   E2E_COMPOSE_PROJECT_NAME, E2E_DOCKER_SUBNET, E2E_POSTGRES_HOST_PORT,
#   E2E_VALKEY_HOST_PORT, E2E_BACKEND_HOST_PORT, E2E_FRONTEND_HOST_PORT,
#   E2E_BUGSINK_HOST_PORT
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$ROOT_DIR"
source scripts/mystic_auth/docker/lib/dev-mount-points.sh

MYSTIC_AUTH_ENV="env/mystic_auth/.env.dev"
APP_ENV="env/app/.env.dev"
CREATED_MARKER="env/mystic_auth/.env.dev.ci-created"
# Written once "up" has passed its checks. Without it this run owns no
# containers, so nothing may query, seed, stop or delete the Compose project.
UP_MARKER="env/mystic_auth/.env.dev.ci-up"
COMPOSE_FILES=(
  -f docker/mystic_auth/compose/docker-compose.dev.yml
  -f docker/app/compose/docker-compose.dev.yml
)

# Compose reads MYSTIC_AUTH_ENV and then APP_ENV, so a key in APP_ENV wins.
# Every read and override below follows that order.

# Matches the start of a line that assigns key $1, in the forms Compose accepts.
key_pattern() {
  printf '^[[:space:]]*(export[[:space:]]+)?%s[[:space:]]*[=:]' "$1"
}

file_defines() {
  grep -qE "$(key_pattern "$2")" "$1"
}

# The value one file gives a key: the last assignment, without quotes or an
# inline comment. Prints nothing if the file does not set it.
file_value() {
  sed -nE "s/$(key_pattern "$2")//p" "$1" | tail -n1 | tr -d '\r' |
    sed -E "s/^[[:space:]]+//; /^[\"']/! s/(^|[[:space:]]+)#.*//; s/^\"([^\"]*)\".*/\1/; s/^'([^']*)'.*/\1/; s/[[:space:]]+$//"
}

# The value Compose will use.
env_value() {
  if file_defines "$APP_ENV" "$1"; then
    file_value "$APP_ENV" "$1"
  else
    file_value "$MYSTIC_AUTH_ENV" "$1"
  fi
}

# Replaces every assignment of a key in one file, appending it if missing.
set_env_value() {
  local file="$1" key="$2" value="$3"
  if file_defines "$file" "$key"; then
    sed -i -E "s|$(key_pattern "$key").*|${key}=${value}|" "$file"
  else
    printf '\n%s=%s\n' "$key" "$value" >> "$file"
  fi
}

# Sets a value this run depends on. APP_ENV is changed too when it has the key,
# because its value would otherwise win.
override_env_value() {
  set_env_value "$MYSTIC_AUTH_ENV" "$1" "$2"
  if file_defines "$APP_ENV" "$1"; then
    set_env_value "$APP_ENV" "$1" "$2"
  fi
}

PORT_NAMES=(POSTGRES VALKEY BACKEND FRONTEND BUGSINK)

# Applies each E2E_<name>_HOST_PORT and rewrites the localhost URLs in both env
# files that pointed at an old port. Placeholders stop a later override from
# rewriting a URL that an earlier one just changed.
apply_port_overrides() {
  local name override new old file
  for name in "${PORT_NAMES[@]}"; do
    override="E2E_${name}_HOST_PORT"
    new="${!override:-}"
    [ -n "$new" ] || continue
    # The two files may name different old ports, so rewrite both.
    for old in $(for file in "$APP_ENV" "$MYSTIC_AUTH_ENV"; do
      file_value "$file" "${name}_HOST_PORT"
    done | sort -u); do
      sed -i -E "s#(localhost|127\.0\.0\.1):${old}([^0-9]|$)#\1:__${name}__\2#g" "$MYSTIC_AUTH_ENV" "$APP_ENV"
    done
    override_env_value "${name}_HOST_PORT" "$new"
  done
  for name in "${PORT_NAMES[@]}"; do
    sed -i "s|__${name}__|$(env_value "${name}_HOST_PORT")|g" "$MYSTIC_AUTH_ENV" "$APP_ENV"
  done
}

# A shell variable beats both env files when Compose fills in the Compose files,
# so one that disagrees would make Compose use a value the guards never checked.
refuse_shell_conflicts() {
  local key expected
  for key in COMPOSE_PROJECT_NAME DOCKER_SUBNET "${PORT_NAMES[@]/%/_HOST_PORT}" \
    EMAIL_ENABLED BUGSINK_SUPERUSER_EMAIL; do
    [ -n "${!key+set}" ] || continue
    expected="$(env_value "$key")"
    if [ "${!key}" != "$expected" ]; then
      echo "::error::Shell variable ${key}='${!key}' overrides the E2E env files ('${expected}'). Unset it before running this script."
      exit 1
    fi
  done
}

port_in_use() {
  (exec 3<>"/dev/tcp/127.0.0.1/$1") 2>/dev/null
}

# Stops before "up" would attach to another stack's containers or collide with
# its network or ports: the example defaults match a normal dev stack.
refuse_if_stack_in_use() {
  local project subnet name port
  refuse_shell_conflicts
  project="$(env_value COMPOSE_PROJECT_NAME)"
  subnet="$(env_value DOCKER_SUBNET)"
  if [ -n "$(docker ps -aq --filter "label=com.docker.compose.project=${project}")" ]; then
    echo "::error::Compose project '${project}' already has containers. Set E2E_COMPOSE_PROJECT_NAME (and E2E_DOCKER_SUBNET) before 'prepare' to isolate this run."
    exit 1
  fi
  if docker network ls -q | xargs -r docker network inspect --format '{{range .IPAM.Config}}{{.Subnet}} {{end}}' | tr ' ' '\n' | grep -qx "$subnet"; then
    echo "::error::Docker subnet ${subnet} is already used by another network. Set E2E_DOCKER_SUBNET before 'prepare'."
    exit 1
  fi
  # Only the services "up" starts; Bugsink is not one of them.
  for name in POSTGRES VALKEY BACKEND FRONTEND; do
    port="$(env_value "${name}_HOST_PORT")"
    if port_in_use "$port"; then
      echo "::error::Host port ${port} is already in use. Set E2E_${name}_HOST_PORT before 'prepare'."
      exit 1
    fi
  done
}

require_own_stack() {
  if [ ! -f "$UP_MARKER" ]; then
    echo "::error::This run has not started a stack. Run 'up' successfully first."
    exit 1
  fi
  refuse_shell_conflicts
}

# Fails unless this stack's container publishes the port, so a health check
# cannot pass against another stack listening there.
require_published() {
  local service="$1" container_port="$2" host_port="$3" published
  published="$(compose port "$service" "$container_port" 2>/dev/null || true)"
  if [ "${published##*:}" != "$host_port" ]; then
    echo "::error::This stack's '${service}' service is not publishing host port ${host_port}."
    exit 1
  fi
}

# $1 is the timeout in seconds, $2 the URL.
wait_for_url() {
  # shellcheck disable=SC2016
  timeout "$1" sh -c 'until curl -sf "$1" >/dev/null 2>&1; do sleep 3; done' sh "$2"
}

compose() {
  docker compose "${COMPOSE_FILES[@]}" --env-file "$MYSTIC_AUTH_ENV" --env-file "$APP_ENV" "$@"
}

case "${1:-}" in
  prepare)
    if [ -e "$MYSTIC_AUTH_ENV" ] || [ -e "$APP_ENV" ] || [ -e "$CREATED_MARKER" ] || [ -e "$UP_MARKER" ]; then
      echo "::error::Refusing to reuse existing E2E env files or ownership marker"
      exit 1
    fi
    # Record ownership first, so a partial copy or edit can still be cleaned
    # up by the always-run teardown step.
    touch "$CREATED_MARKER"
    cp env/mystic_auth/.env.dev.example "$MYSTIC_AUTH_ENV"
    cp env/app/.env.dev.example "$APP_ENV"
    override_env_value BUGSINK_SUPERUSER_EMAIL ""
    override_env_value EMAIL_ENABLED false
    set_env_value "$APP_ENV" DEFAULT_APP_POLICIES ""
    # The permission matrix exceeds the normal per-IP request budget. The
    # backend suite ("prepare backend-suite") keeps the example's value.
    if [ "${2:-}" != "backend-suite" ]; then
      override_env_value MAX_REQUESTS_PER_WINDOW 1000
    fi
    # Optional isolation, applied here because prepare rewrites the env file
    # from the example (a value edited earlier would be lost).
    if [ -n "${E2E_COMPOSE_PROJECT_NAME:-}" ]; then
      override_env_value COMPOSE_PROJECT_NAME "$E2E_COMPOSE_PROJECT_NAME"
    fi
    if [ -n "${E2E_DOCKER_SUBNET:-}" ]; then
      override_env_value DOCKER_SUBNET "$E2E_DOCKER_SUBNET"
    fi
    apply_port_overrides
    ;;
  up)
    refuse_if_stack_in_use
    touch "$UP_MARKER"
    create_dev_mount_points
    compose up -d --build postgres valkey alembic backend frontend procrastinate_worker
    ;;
  up-backend)
    refuse_if_stack_in_use
    touch "$UP_MARKER"
    create_dev_mount_points
    compose up -d --build postgres valkey alembic backend procrastinate_worker
    ;;
  up-frontend)
    require_own_stack
    create_dev_mount_points
    compose up -d --build frontend
    ;;
  wait-backend)
    require_own_stack
    port="$(env_value BACKEND_HOST_PORT)"
    require_published backend 8000 "$port"
    wait_for_url 180 "http://localhost:${port}/health/ready"
    ;;
  wait-worker)
    require_own_stack
    # shellcheck disable=SC2016
    timeout 60 sh -c 'until [ "$(docker inspect -f "{{.State.Health.Status}}" "$1")" = "healthy" ]; do sleep 3; done' \
      sh "$(compose ps -q procrastinate_worker)"
    ;;
  seed-matrix)
    require_own_stack
    compose exec -T -w /repo backend python local-scripts/mystic_auth/seed-user-permission-matrix.py
    ;;
  wait-frontend)
    require_own_stack
    port="$(env_value FRONTEND_HOST_PORT)"
    require_published frontend 5173 "$port"
    wait_for_url 60 "http://localhost:${port}"
    ;;
  smoke)
    require_own_stack
    backend_port="$(env_value BACKEND_HOST_PORT)"
    frontend_port="$(env_value FRONTEND_HOST_PORT)"
    require_published backend 8000 "$backend_port"
    require_published frontend 5173 "$frontend_port"
    curl -sf "http://localhost:${backend_port}/health/ready" | grep -q '"status":"ok"'
    echo "OK: backend /health/ready reports ok through the actual image"
    curl -sf "http://localhost:${frontend_port}" | grep -qi '<div id="root">'
    echo "OK: frontend dev server serves the app shell through the actual image"
    ;;
  run)
    # Runs a command (the Playwright wrappers) against this stack's ports.
    require_own_stack
    shift
    backend_url="http://localhost:$(env_value BACKEND_HOST_PORT)"
    frontend_port="$(env_value FRONTEND_HOST_PORT)"
    export PLAYWRIGHT_PORT="$frontend_port"
    export PLAYWRIGHT_BASE_URL="http://localhost:${frontend_port}"
    export E2E_API_BASE_URL="$backend_url"
    export VITE_API_BASE_URL="$backend_url"
    exec "$@"
    ;;
  stop-frontend)
    require_own_stack
    compose stop frontend
    ;;
  compose)
    require_own_stack
    shift
    compose "$@"
    ;;
  logs)
    require_own_stack
    compose logs --no-color
    ;;
  down)
    if [ -f "$CREATED_MARKER" ]; then
      # "down -v" deletes volumes, so it runs only for a project this run
      # started. After a refused "up" the project belongs to someone else.
      if [ -f "$UP_MARKER" ]; then
        refuse_shell_conflicts
        compose down -v
      fi
      rm -f "$MYSTIC_AUTH_ENV" "$APP_ENV" "$CREATED_MARKER" "$UP_MARKER"
    fi
    ;;
  *)
    echo "Usage: $0 {prepare|up|up-backend|up-frontend|wait-backend|wait-worker|seed-matrix|wait-frontend|smoke|run|stop-frontend|compose|logs|down}" >&2
    exit 2
    ;;
esac
