#!/bin/sh
# Runs upstream's entry.sh again when it fails, without exiting the container.
# backend waits for this service to be healthy, and Compose stops waiting as
# soon as the container exits, even if Docker would restart it. The delay
# doubles up to five minutes so bad credentials do not flood MaxMind.

entry="${GEOIPUPDATE_ENTRY_SCRIPT:-/usr/bin/entry.sh}"
delay="${GEOIPUPDATE_RETRY_SECONDS:-15}"
pid=""

trap '[ -n "$pid" ] && kill "$pid" 2>/dev/null && wait "$pid"; exit 143' TERM INT

while true; do
  "$entry" &
  pid=$!
  wait "$pid" && exit 0
  echo "geoipupdate failed; retrying in ${delay}s"
  sleep "$delay" &
  pid=$!
  wait "$pid"
  delay=$((delay * 2))
  if [ "$delay" -gt 300 ]; then delay=300; fi
done
