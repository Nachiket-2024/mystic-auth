param(
    [string]$RepoRoot = (Join-Path $PSScriptRoot "../../../..")
)

$ErrorActionPreference = "Stop"
$RepoRoot = (Resolve-Path $RepoRoot).Path
$TempRoot = Join-Path ([System.IO.Path]::GetTempPath()) "mystic-auth-setup-env-$PID"

function Assert-Equal([string]$Expected, [string]$Actual, [string]$Message) {
    if ($Expected -cne $Actual) {
        throw "$Message. Expected '$Expected', got '$Actual'."
    }
}

try {
    New-Item -ItemType Directory -Path $TempRoot -Force | Out-Null
    New-Item -ItemType Directory -Path (Join-Path $TempRoot "env/mystic_auth") -Force | Out-Null
    New-Item -ItemType Directory -Path (Join-Path $TempRoot "env/app") -Force | Out-Null
    Copy-Item (Join-Path $RepoRoot "env/mystic_auth/*.example") (Join-Path $TempRoot "env/mystic_auth")
    Copy-Item (Join-Path $RepoRoot "env/app/*.example") (Join-Path $TempRoot "env/app")
    New-Item -ItemType Directory -Path (Join-Path $TempRoot "frontend") -Force | Out-Null
    Copy-Item (Join-Path $RepoRoot "frontend/.env.example") (Join-Path $TempRoot "frontend/.env.example")
    $SetupScript = Join-Path $TempRoot "scripts/mystic_auth/env-tools/setup-env/setup-env.ps1"
    New-Item -ItemType Directory -Path (Split-Path $SetupScript) -Force | Out-Null
    Copy-Item (Join-Path $RepoRoot "scripts/mystic_auth/env-tools/setup-env/setup-env.ps1") $SetupScript

    # setup-env.ps1 intentionally changes its working directory to the
    # temporary repository copy. Restore the caller's location in a finally
    # block before cleanup, including when setup itself fails.
    $CallerLocation = (Get-Location).Path
    try {
        & $SetupScript -NonInteractive
    }
    finally {
        Set-Location -LiteralPath $CallerLocation
    }

    $MysticAuthFiles = Get-ChildItem (Join-Path $TempRoot "env/mystic_auth") -Filter ".env*.example" |
        ForEach-Object { Join-Path $TempRoot ("env/mystic_auth/" + $_.Name.Substring(0, $_.Name.Length - ".example".Length)) }
    foreach ($File in $MysticAuthFiles) {
        if (-not (Test-Path $File)) { throw "setup-env.ps1 did not create $File" }
        $Brand = (Get-Content $File | Where-Object { $_ -match '^BRAND_COLOR=' }) -replace '^BRAND_COLOR=', ''
        Assert-Equal "#b5533c" $Brand "$File has the wrong BRAND_COLOR"

        # The database-name rewrite must only touch the last path segment.
        foreach ($Line in (Get-Content $File | Where-Object { $_ -match '^(DATABASE_URL|APP_DATABASE_URL)=' })) {
            if ($Line -notmatch '^(DATABASE_URL|APP_DATABASE_URL)=postgresql\+asyncpg://[^:/@]+:[^@/]+@[^:/]+:\d+/[^/\s]+$') {
                throw "$File has a malformed database URL line: $($Line.Split('=')[0])"
            }
            if ($Line -match 'change_me_in_production') {
                throw "$File still has a placeholder database password: $($Line.Split('=')[0])"
            }
        }
    }

    $FrontendEnv = Join-Path $TempRoot "frontend/.env"
    $ViteBrand = (Get-Content $FrontendEnv | Where-Object { $_ -match '^VITE_BRAND_COLOR=' }) -replace '^VITE_BRAND_COLOR=', ''
    Assert-Equal "#b5533c" $ViteBrand "frontend/.env has the wrong VITE_BRAND_COLOR"
    Write-Host "PASS: setup-env.ps1 creates canonical default brand colors"

    # A non-ASCII app name with "$" must come out unchanged, as UTF-8.
    $SpecialName = "Caf" + [char]0xE9 + ' $1 & co | a\b'
    $DevEnv = Join-Path $TempRoot "env/mystic_auth/.env.dev"
    Remove-Item -LiteralPath $DevEnv
    $CallerLocation = (Get-Location).Path
    try { & $SetupScript -NonInteractive -AppName $SpecialName }
    finally { Set-Location -LiteralPath $CallerLocation }
    $NameLine = [IO.File]::ReadAllLines($DevEnv) | Where-Object { $_ -match '^APP_NAME=' }
    Assert-Equal "APP_NAME=$SpecialName" $NameLine "setup-env.ps1 changed a special app name"
    Write-Host "PASS: setup-env.ps1 keeps special characters as UTF-8"

    # Windows line endings must not hide a production placeholder secret.
    $CheckScript = Join-Path $TempRoot "scripts/mystic_auth/env-tools/check-env/check-env.ps1"
    New-Item -ItemType Directory -Path (Split-Path $CheckScript) -Force | Out-Null
    Copy-Item (Join-Path $RepoRoot "scripts/mystic_auth/env-tools/check-env/check-env.ps1") $CheckScript
    $CrlfEnv = Join-Path $TempRoot "crlf.env"
    [IO.File]::WriteAllText($CrlfEnv, "ENVIRONMENT=production`r`nSECRET_KEY=change_me_in_production_generate_your_own_random_32plus_char_key`r`n")
    if (Get-Command chmod -ErrorAction SilentlyContinue) { chmod 600 $CrlfEnv }
    $CallerLocation = (Get-Location).Path
    try { & $CheckScript $CrlfEnv | Out-Null; $CheckStatus = $LASTEXITCODE }
    finally { Set-Location -LiteralPath $CallerLocation }
    Assert-Equal "1" "$CheckStatus" "check-env.ps1 accepted a placeholder secret in a CRLF file"
    Write-Host "PASS: check-env.ps1 finds placeholder secrets despite Windows line endings"
    # That expected failure must not become this test's own exit code.
    $global:LASTEXITCODE = 0
}
finally {
    if (Test-Path $TempRoot) {
        [GC]::Collect()
        [GC]::WaitForPendingFinalizers()
        for ($Attempt = 1; $Attempt -le 5; $Attempt++) {
            try {
                Remove-Item $TempRoot -Recurse -Force -ErrorAction Stop
                break
            }
            catch {
                if ($Attempt -eq 5) { throw }
                Start-Sleep -Milliseconds 200
            }
        }
    }
}
