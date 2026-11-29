# Sourced by the *-up.sh scripts: decides whether to add the geoip Compose profile.

# Usage: geoip_profile_state <env file>...   (same order as the --env-file flags)
# Prints "on", "off" or "missing-credentials". As in Compose, the last file to
# set a key wins, even when it sets it to nothing.
geoip_profile_state() {
  awk '
    { sub(/\r$/, "") }
    /^(GEOIP_DB_PATH|GEOIPUPDATE_ACCOUNT_ID|GEOIPUPDATE_LICENSE_KEY)=/ {
      key = substr($0, 1, index($0, "=") - 1)
      value = substr($0, index($0, "=") + 1)
      gsub(/^["\047]+|["\047]+$/, "", value)
      set[key] = value
    }
    END {
      if (set["GEOIP_DB_PATH"] == "") print "off"
      else if (set["GEOIPUPDATE_ACCOUNT_ID"] == "" || set["GEOIPUPDATE_LICENSE_KEY"] == "") print "missing-credentials"
      else print "on"
    }
  ' "$@"
}
