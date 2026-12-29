#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$ROOT_DIR"

usage() {
  echo "Usage: $0 {script-paths|split-paths|platform-wrappers|image-digests|log-rotation|third-party-notices|action-pinning|readonly-rootfs|env-tools|upstream-sync|backup-freshness|backup-encryption|backup-network|backup-cleanup|postgres-healthcheck|host-backend|frontend-csp|geoip-profile|e2e-stack|image-scan|backup-roundtrip|restore-drill}" >&2
  exit 2
}

case "${1:-}" in
  script-paths)
    tests/scripts/mystic_auth/lint/check-script-paths.sh
    ;;
  split-paths)
    tests/scripts/mystic_auth/lint/check-split-paths.sh
    ;;
  platform-wrappers)
    tests/scripts/mystic_auth/lint/check-platform-wrappers.sh
    ;;
  image-digests)
    tests/scripts/mystic_auth/lint/check-image-digests.sh
    ;;
  log-rotation)
    tests/scripts/mystic_auth/lint/check-log-rotation.sh
    ;;
  third-party-notices)
    tests/scripts/mystic_auth/lint/check-third-party-notices.sh
    ;;
  action-pinning)
    tests/scripts/mystic_auth/lint/check-ci-action-pinning.sh
    ;;
  readonly-rootfs)
    tests/scripts/mystic_auth/lint/check-readonly-rootfs.sh
    ;;
  env-tools)
    tests/scripts/mystic_auth/env-tools/test-env-tooling.sh
    ;;
  upstream-sync)
    tests/scripts/mystic_auth/upstream-sync/test-sync-upstream.sh
    ;;
  backup-freshness)
    tests/scripts/mystic_auth/db/test-backup-freshness.sh
    ;;
  backup-encryption)
    tests/scripts/mystic_auth/db/test-backup-encryption-check.sh
    ;;
  backup-network)
    tests/scripts/mystic_auth/db/test-backup-compose-network.sh
    ;;
  postgres-healthcheck)
    tests/scripts/mystic_auth/docker/test-postgres-healthcheck.sh
    ;;
  backup-cleanup)
    tests/scripts/mystic_auth/db/test-backup-compose-cleanup.sh
    ;;
  host-backend)
    tests/scripts/mystic_auth/docker/test-backend-host-run.sh
    ;;
  frontend-csp)
    tests/scripts/mystic_auth/docker/test-frontend-csp.sh
    ;;
  geoip-profile)
    tests/scripts/mystic_auth/docker/test-geoip-profile.sh
    ;;
  e2e-stack)
    tests/scripts/mystic_auth/docker/test-frontend-e2e-stack.sh
    ;;
  image-scan)
    tests/scripts/mystic_auth/docker/test-image-scan.sh
    ;;
  backup-roundtrip)
    tests/scripts/mystic_auth/db/test-backup-roundtrip.sh
    ;;
  restore-drill)
    tests/scripts/mystic_auth/db/test-restore-drill.sh
    ;;
  *)
    usage
    ;;
esac
