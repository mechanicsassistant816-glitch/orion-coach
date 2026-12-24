# Rebuild every coach client + deploy the runtime to abliterated, in one command.
#
#   powershell -NoProfile -ExecutionPolicy Bypass -File sync_coach_all.ps1
#   powershell -NoProfile -ExecutionPolicy Bypass -File sync_coach_all.ps1 -SkipApk -SkipDesktop
#
# Canonical coach: repo-root coach_v8.js only — do not edit orion_native_decode/assets/orion/coach_v8.js.
# Steps: root coach_v8.js -> site/dist (priors embedded) -> APK assets -> desktop
# bundle -> robocopy/copy runtime subset to abliterated -> restart + health check.
# Anything that still needs a human (extension reload, APK install, Pages push)
# is printed at the end.
param(
    [switch]$SkipApk,
    [switch]$SkipDesktop,
    [switch]$RecompileInjector,
    [switch]$SkipDeploy
)
$ErrorActionPreference = 'Stop'
$Root = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $Root
$script:steps = @()

function Step($name, [scriptblock]$body) {
    Write-Host ""
    Write-Host "=== $name" -ForegroundColor Cyan
    $t0 = Get-Date
    try {
        & $body
        $dt = ((Get-Date) - $t0).TotalSeconds
        $script:steps += [pscustomobject]@{ Step = $name; Result = 'ok'; Seconds = [math]::Round($dt, 1) }
        Write-Host "--- $name ok ($([math]::Round($dt,1))s)" -ForegroundColor Green
    } catch {
        $script:steps += [pscustomobject]@{ Step = $name; Result = "FAILED: $($_.Exception.Message)"; Seconds = 0 }
        Write-Host "--- $name FAILED: $($_.Exception.Message)" -ForegroundColor Red
    }
}

if (-not $SkipApk) {
    Step 'APK assets (+ injector smali)' {
        $args = @('build_coach_native_apk.py')
        if ($RecompileInjector) { $args += '--recompile-injector' }
        & python @args
        if ($LASTEXITCODE -ne 0) { throw "build_coach_native_apk.py exit $LASTEXITCODE" }
    }
} else {
    Write-Host "=== APK skipped" -ForegroundColor DarkGray
}

if (-not $SkipDesktop) {
    Step 'desktop bundle' {
        & python desktop\orion-coach-desktop\prepare_desktop.py
        $pkg = 'desktop\orion-coach-desktop\package.json'
        if ((Test-Path $pkg) -and (Get-Command npm.cmd -ErrorAction SilentlyContinue)) {
            Push-Location 'desktop\orion-coach-desktop'
            try {
                $nodeModules = Join-Path (Get-Location) 'node_modules'
                if (-not (Test-Path $nodeModules)) { & npm.cmd install --no-audit --no-fund }
                & npm.cmd run dist
                if ($LASTEXITCODE -ne 0) { throw "npm run dist exit $LASTEXITCODE" }
            } finally {
                Pop-Location
            }
        } else {
            Write-Host "  npm not found - desktop scripts copied, EXE not rebuilt" -ForegroundColor Yellow
        }
    }
} else {
    Write-Host "=== desktop skipped" -ForegroundColor DarkGray
}

# build_site.py COPIES the freshly built APK and EXE into site/dist, so it has to
# run AFTER those two are rebuilt. Running it first shipped the previous APK:
# 2026-12-23 the dist APK was still the 12-22 build while the root APK had the
# ratchet fix, so an adb install of site/dist/OrionCoach.apk installed the old
# coach and the fix looked missing on-device.
Step 'build_site.py (dist + priors embed)' {
    & python build_site.py
    if ($LASTEXITCODE -ne 0) { throw "build_site.py exit $LASTEXITCODE" }
}

if (-not $SkipDeploy) {
    Step 'deploy to abliterated' {
        & powershell.exe -NoProfile -ExecutionPolicy Bypass -File (Join-Path $Root 'deploy_abliterated.ps1') -Full
    }
} else {
    Write-Host "=== deploy skipped" -ForegroundColor DarkGray
}

Step 'audit_coach_sources.py (drift check)' {
    & python (Join-Path $Root 'audit_coach_sources.py')
    if ($LASTEXITCODE -ne 0) { throw "coach source drift detected (see output)" }
}

Write-Host ""
Write-Host "=== summary" -ForegroundColor Cyan
$script:steps | Format-Table -AutoSize | Out-String | Write-Host

Write-Host "Manual steps still required:" -ForegroundColor Cyan
Write-Host "  1. Chrome extension: chrome://extensions -> reload the unpacked extension (inject.js changed)."
Write-Host "  2. Android: install site\dist\OrionCoach.apk with adb, then check __orionBoot.hubStatus()."
Write-Host "  3. GitHub Pages: push site\dist if the public bookmarklet path should also learn."
Write-Host "  4. abliterated: run install_coach_abliterated.ps1 once if tasks/tailscale serve are missing."
