# set-env-field, copy-env-values and rotate-secrets must keep non-ASCII and
# special characters, and write UTF-8 without a byte order mark.
param(
    [string]$RepoRoot = (Join-Path $PSScriptRoot "../../../..")
)

$ErrorActionPreference = "Stop"
$RepoRoot = (Resolve-Path $RepoRoot).Path
$TempRoot = Join-Path ([System.IO.Path]::GetTempPath()) "mystic-auth-env-fields-$PID"
$Utf8 = New-Object Text.UTF8Encoding $false
$Special = "Caf" + [char]0xE9 + ' $1 $$ & a|b c\n\\d'

function Assert-File([string]$File, [string[]]$Expected, [string]$Message) {
    $bytes = [IO.File]::ReadAllBytes($File)
    if ($bytes[0] -eq 0xEF) { throw "$Message added a byte order mark" }
    $lines = [IO.File]::ReadAllLines($File, $Utf8)
    foreach ($line in $Expected) {
        if ($lines -cnotcontains $line) { throw "$Message did not keep: $line" }
    }
}

function Invoke-Tool([string]$Name, [object[]]$Arguments) {
    $folder = Join-Path $TempRoot "scripts/mystic_auth/env-tools/$Name"
    New-Item -ItemType Directory -Path $folder -Force | Out-Null
    Copy-Item (Join-Path $RepoRoot "scripts/mystic_auth/env-tools/$Name/$Name.ps1") $folder
    $caller = (Get-Location).Path
    try { & (Join-Path $folder "$Name.ps1") @Arguments | Out-Null }
    finally { Set-Location -LiteralPath $caller }
}

try {
    New-Item -ItemType Directory -Path $TempRoot -Force | Out-Null
    $Untouched = "OTHER=" + $Special

    $Target = Join-Path $TempRoot "target.env"
    [IO.File]::WriteAllText($Target, "SUPPORT_EMAIL=old`n$Untouched`n", $Utf8)
    Invoke-Tool "set-env-field" @("SUPPORT_EMAIL=$Special", $Target)
    Assert-File $Target @("SUPPORT_EMAIL=$Special", $Untouched) "set-env-field.ps1"
    Write-Host "PASS: set-env-field.ps1 keeps special characters"

    $Old = Join-Path $TempRoot "old.env"
    $New = Join-Path $TempRoot "new.env"
    [IO.File]::WriteAllText($Old, "SUPPORT_EMAIL=$Special`n", $Utf8)
    [IO.File]::WriteAllText($New, "SUPPORT_EMAIL=`n$Untouched`n", $Utf8)
    Invoke-Tool "copy-env-values" @($Old, $New)
    Assert-File $New @("SUPPORT_EMAIL=$Special", $Untouched) "copy-env-values.ps1"
    Write-Host "PASS: copy-env-values.ps1 keeps special characters"

    # rotate-secrets takes paths relative to its repository root.
    [IO.File]::WriteAllText((Join-Path $TempRoot "rotate.env"), "SECRET_KEY=old`n$Untouched`n", $Utf8)
    Invoke-Tool "rotate-secrets" @("rotate.env")
    $Rotated = Join-Path $TempRoot "rotate.env"
    Assert-File $Rotated @($Untouched) "rotate-secrets.ps1"
    if ([IO.File]::ReadAllLines($Rotated, $Utf8) -ccontains "SECRET_KEY=old") { throw "rotate-secrets.ps1 did not rotate" }
    Write-Host "PASS: rotate-secrets.ps1 rotates and keeps other lines"
}
finally {
    if (Test-Path $TempRoot) { Remove-Item $TempRoot -Recurse -Force }
}
