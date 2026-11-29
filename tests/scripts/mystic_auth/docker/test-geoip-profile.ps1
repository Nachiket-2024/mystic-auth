# PowerShell counterpart of the helper cases in test-geoip-profile.sh.
Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot "../../../..")).Path
. (Join-Path $repoRoot "scripts/mystic_auth/docker/lib/geoip-profile.ps1")

$work = Join-Path ([IO.Path]::GetTempPath()) ("geoip-" + [guid]::NewGuid())
New-Item -ItemType Directory -Path $work | Out-Null

function Assert-State {
    param([string]$Expected, [string]$Name, [string]$First, [string]$Second)
    $files = (Join-Path $work "first"), (Join-Path $work "second")
    [IO.File]::WriteAllText($files[0], $First)
    [IO.File]::WriteAllText($files[1], $Second)
    $got = Get-GeoIpProfileState $files
    if ($got -ne $Expected) { throw "FAIL: ${Name}: expected $Expected, got $got" }
}

try {
    $all = "GEOIP_DB_PATH=/db.mmdb`nGEOIPUPDATE_ACCOUNT_ID=1`nGEOIPUPDATE_LICENSE_KEY=a=b`n"
    Assert-State "off" "nothing set" "" ""
    Assert-State "off" "empty and quoted-empty path" "GEOIP_DB_PATH=`"`"`n" ""
    Assert-State "on" "set in the first file" $all ""
    Assert-State "on" "set only in the second file" "" $all
    Assert-State "on" "CRLF line endings" ($all -replace "`n", "`r`n") ""
    Assert-State "off" "second file clears the path" $all "GEOIP_DB_PATH=`n"
    Assert-State "missing-credentials" "no credentials" "GEOIP_DB_PATH=/db`n" ""
    Assert-State "missing-credentials" "blank CRLF credential" $all "GEOIPUPDATE_LICENSE_KEY=`r`n"
}
finally {
    Remove-Item -Recurse -Force $work
}

Write-Host "PASS: PowerShell geoip profile selection."
