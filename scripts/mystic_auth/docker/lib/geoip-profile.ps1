# Dot-sourced by the *-up.ps1 scripts: decides whether to add the geoip Compose profile.

# Pass the env files in the same order as the --env-file flags. Returns "on",
# "off" or "missing-credentials". As in Compose, the last file to set a key
# wins, even when it sets it to nothing.
function Get-GeoIpProfileState {
    param([string[]]$EnvFiles)

    $values = @{ GEOIP_DB_PATH = ""; GEOIPUPDATE_ACCOUNT_ID = ""; GEOIPUPDATE_LICENSE_KEY = "" }
    foreach ($line in (Get-Content -LiteralPath $EnvFiles -Encoding UTF8)) {
        if ($line -match '^(GEOIP_DB_PATH|GEOIPUPDATE_ACCOUNT_ID|GEOIPUPDATE_LICENSE_KEY)=(.*)$') {
            $values[$Matches[1]] = $Matches[2].Trim([char[]]@('"', "'"))
        }
    }
    if (-not $values.GEOIP_DB_PATH) { return "off" }
    if (-not $values.GEOIPUPDATE_ACCOUNT_ID -or -not $values.GEOIPUPDATE_LICENSE_KEY) { return "missing-credentials" }
    return "on"
}
