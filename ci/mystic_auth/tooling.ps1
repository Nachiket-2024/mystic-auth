$ErrorActionPreference = "Stop"

$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot "../..")).Path
& (Join-Path $repoRoot "tests/scripts/mystic_auth/env-tools/test-setup-env.ps1")
if ($LASTEXITCODE -ne 0) {
    exit $LASTEXITCODE
}

& (Join-Path $repoRoot "tests/scripts/mystic_auth/env-tools/test-env-field-tools.ps1")
if (-not $?) {
    exit 1
}

& (Join-Path $repoRoot "tests/scripts/mystic_auth/docker/test-geoip-profile.ps1")
if (-not $?) {
    exit 1
}
exit 0
