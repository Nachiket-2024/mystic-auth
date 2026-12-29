#!/usr/bin/env bash
# Scans built images for fixable High and Critical vulnerabilities (Trivy).
# Scans every image the CI build step tags, or only the names passed in.
#
# Usage: ci/mystic_auth/image-scan.sh [image...]
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$ROOT_DIR"

TRIVY_IMAGE="aquasec/trivy:0.77.0@sha256:6c905f47039ccead7e05e9c452b9a880e02d5a410d7eb6b70fa71fd9f7f54a36"

images=("$@")
if [ "${#images[@]}" -eq 0 ]; then
  images=(backend:ci frontend:ci db-backup:ci ngrok:ci cloudflared:ci geoipupdate:ci bugsink:ci)
fi

# The cache volume makes the vulnerability database download once, not per image.
# Scan every image before failing, so one run lists all findings.
failed=()
for image in "${images[@]}"; do
  echo "::group::Trivy - $image"
  ignore_args=()
  if [ "$image" = ngrok:ci ]; then
    # The closed-source vendor binary embeds Go stdlib CVEs that only an ngrok
    # rebuild can fix. Every other image keeps the full High/Critical gate.
    ignore_args=(--ignorefile ci/mystic_auth/trivy-ngrok.ignore.yaml)
  fi
  docker run --rm -v /var/run/docker.sock:/var/run/docker.sock \
    -v mystic-auth-trivy-cache:/root/.cache/trivy \
    -v "$PWD:/workspace" -w /workspace "$TRIVY_IMAGE" \
    image --no-progress --severity CRITICAL,HIGH --exit-code 1 --ignore-unfixed "${ignore_args[@]}" "$image" ||
    failed+=("$image")
  echo "::endgroup::"
done

if [ "${#failed[@]}" -ne 0 ]; then
  echo "::error::Trivy failed for: ${failed[*]}"
  exit 1
fi
