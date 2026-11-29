Set-StrictMode -Version Latest
$ErrorActionPreference = "Continue"

# PowerShell counterpart to local-prod-tailscale-up.sh. Always passes
# --env-file env/mystic_auth/.env.local-prod-tailscale, so this stack never accidentally
# reads dev's env/mystic_auth/.env.dev.
#
# Usage: .\scripts\mystic_auth\docker\local-prod-tailscale\local-prod-tailscale-up.ps1 up -d --build
#        .\scripts\mystic_auth\docker\local-prod-tailscale\local-prod-tailscale-up.ps1 logs -f frontend
# With no arguments, defaults to `up -d --build`.

$RepoRoot = Split-Path -Parent (Split-Path -Parent (Split-Path -Parent (Split-Path -Parent $PSScriptRoot)))
Set-Location $RepoRoot

$ComposeArgs = if ($args.Count -eq 0) { @("up", "-d", "--build") } else { $args }

& "$RepoRoot/scripts/mystic_auth/env-tools/check-env/check-env.ps1" `
  "env/mystic_auth/.env.local-prod-tailscale" `
  "env/app/.env.local-prod-tailscale"
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

# GeoIP is opt-in. When the env files request it, add the Compose profile so
# the updater provides the database: without it /health/ready reports "error".
. "scripts/mystic_auth/docker/lib/geoip-profile.ps1"
$GeoIpState = Get-GeoIpProfileState "env/mystic_auth/.env.local-prod-tailscale", "env/app/.env.local-prod-tailscale"
if ($GeoIpState -eq "missing-credentials") {
    Write-Error "GEOIP_DB_PATH is set for local-prod-tailscale, but GEOIPUPDATE_ACCOUNT_ID and GEOIPUPDATE_LICENSE_KEY are both required for the GeoIP updater. Set both MaxMind credentials or clear GEOIP_DB_PATH before running this script."
    exit 1
}
$ProfileArgs = @()
if ($GeoIpState -eq "on") { $ProfileArgs = @("--profile", "geoip") }

docker compose `
  @ProfileArgs `
  -f docker/mystic_auth/compose/docker-compose.local-prod-tailscale.yml `
  -f docker/app/compose/docker-compose.local-prod-tailscale.yml `
  --env-file env/mystic_auth/.env.local-prod-tailscale `
  --env-file env/app/.env.local-prod-tailscale `
  @ComposeArgs
exit $LASTEXITCODE
