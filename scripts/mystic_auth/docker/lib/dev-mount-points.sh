#!/usr/bin/env bash
# Dev Compose mounts volumes inside the frontend/ and backend/ bind mounts.
# Docker creates a missing mount point on the host as root, which breaks a
# later host-side npm install or backend run, so create them first.
# Run from the repository root.
create_dev_mount_points() {
  mkdir -p frontend/node_modules backend/logs
}
