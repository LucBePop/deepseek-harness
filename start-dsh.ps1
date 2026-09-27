[CmdletBinding()]
param(
  [int]$Port = 3080,
  [int]$IdleCount = 60,
  [int]$StartupGrace = 60,
  [int]$BootPatience = 180,
  [switch]$WatchOnly,
  [int]$ServerPid = 0,
  [switch]$OpenBrowser
)

$ErrorActionPreference = 'Stop'

# Clash 的 ALL_PROXY 是 socks5://，而 DSH 0.1.3+ 只支持 http(s) 代理，启动时会报
# "all_proxy names a SOCKS proxy, which is not supported"。启动前清掉它；
# HTTP_PROXY / HTTPS_PROXY 仍是 http://127.0.0.1:7897，出站请求照常走代理。
Remove-Item Env:ALL_PROXY -ErrorAction SilentlyContinue

$projectDir = 'D:\deepseek-harness'
$logDir = 'C:\Users\lucfe\.dsh\logs'
$outLog = Join-Path $logDir 'dsh-web.out.log'
$errLog = Join-Path $logDir 'dsh-web.err.log'

New-Item -ItemType Directory -Force -Path $logDir | Out-Null

function Get-DshNodeProcesses {
  Get-CimInstance Win32_Process -Filter "Name = 'node.exe'" -ErrorAction SilentlyContinue |
    Where-Object { $_.CommandLine -match '(?i)apps[\\/]cli[\\/]src[\\/]bin\.ts.*\bweb\b' }
}

function Test-DshPort {
  $listener = Get-NetTCPConnection -LocalAddress '127.0.0.1' -LocalPort $Port -State Listen -ErrorAction SilentlyContinue
  return $null -ne $listener
}

function Get-DshAccessUrl {
  if (-not (Test-Path -LiteralPath $outLog)) { return $null }
  $pattern = 'http://127\.0\.0\.1:' + [regex]::Escape([string]$Port) + '/\?token=[^\s\r\n]+'
  $latestUrl = $null
  foreach ($line in (Get-Content -LiteralPath $outLog -Tail 40 -ErrorAction SilentlyContinue)) {
    $match = [regex]::Match([string]$line, $pattern)
    if ($match.Success) { $latestUrl = $match.Value }
  }
  return $latestUrl
}

function Stop-DshServer {
  $targets = @(Get-DshNodeProcesses)
  foreach ($target in $targets) {
    Stop-Process -Id ([int]$target.ProcessId) -Force -ErrorAction SilentlyContinue
  }
}

function Ensure-DshBuild {
  $required = @(
    'packages/context/session-reference/lib/typert.host.js',
    'packages/client/ui-renderer/lib/client.js',
    'packages/client/ui-brand-official/lib/client.js',
    'packages/client/ui-attachment/lib/client.js',
    'packages/client/ui-reference/lib/client.js'
  )
  $missing = @($required | Where-Object { -not (Test-Path (Join-Path $projectDir $_)) })
  if ($missing.Count -eq 0) { return }

  Write-Host 'Required build artifacts are missing; running pnpm run build...'
  Push-Location $projectDir
  try {
    & pnpm run build
    if ($LASTEXITCODE -ne 0) { throw "pnpm run build exited with code $LASTEXITCODE" }
  } finally {
    Pop-Location
  }
}

if ($WatchOnly) {
  $deadline = (Get-Date).AddSeconds($StartupGrace)
  while ((Get-Date) -lt $deadline) {
    if (Test-DshPort) { break }
    Start-Sleep -Seconds 1
  }

  $idle = 0
  while ($true) {
    $server = @(Get-DshNodeProcesses)
    if ($server.Count -eq 0 -and -not (Test-DshPort)) { exit 0 }

    $connections = @(Get-NetTCPConnection -LocalPort $Port -State Established -ErrorAction SilentlyContinue)
    if ($connections.Count -eq 0) { $idle++ } else { $idle = 0 }

    if ($idle -ge $IdleCount) {
      Stop-DshServer
      exit 0
    }
    Start-Sleep -Seconds 1
  }
}

if (Test-DshPort) {
  $accessUrl = Get-DshAccessUrl
  if ($accessUrl) {
    try {
      $health = Invoke-WebRequest -UseBasicParsing -Uri $accessUrl -TimeoutSec 10
      if ($health.StatusCode -eq 200) {
        if ($OpenBrowser) { Start-Process $accessUrl }
        Write-Host "DSH already running on $accessUrl (HTTP $($health.StatusCode))."
        exit 0
      }
    } catch {
      # The log may belong to a previous server generation; try the live
      # process identity below before declaring the port unusable.
    }
  }
  try {
    $health = Invoke-WebRequest -UseBasicParsing -Uri "http://127.0.0.1:$Port/" -TimeoutSec 10
    if ($health.StatusCode -eq 200) {
      if ($OpenBrowser) { Start-Process "http://127.0.0.1:$Port/" }
      Write-Host "DSH already running on http://127.0.0.1:$Port (HTTP $($health.StatusCode))."
      exit 0
    }
  } catch {
    $status = if ($_.Exception.Response) { [int]$_.Exception.Response.StatusCode } else { 0 }
    if ($status -eq 401 -and @(Get-DshNodeProcesses).Count -gt 0) {
      $accessUrl = Get-DshAccessUrl
      if ($OpenBrowser -and $accessUrl) { Start-Process $accessUrl }
      Write-Host "DSH already running on port $Port (HTTP 401 without access token)."
      exit 0
    }
  }
  Write-Warning "Port $Port is occupied but the DSH page is not responding."
  exit 1
}

Ensure-DshBuild

$nodeExe = (Get-Command node.exe).Source
$server = Start-Process `
  -FilePath $nodeExe `
  -ArgumentList '--import', 'tsx/esm', 'apps/cli/src/bin.ts', 'web', '--no-open' `
  -WorkingDirectory $projectDir `
  -WindowStyle Hidden `
  -RedirectStandardOutput $outLog `
  -RedirectStandardError $errLog `
  -PassThru

Write-Host "DSH server starting (launcher PID $($server.Id)). Logs: $logDir"

$deadline = (Get-Date).AddSeconds($BootPatience)
while ((Get-Date) -lt $deadline) {
  if (Test-DshPort) { break }
  Start-Sleep -Seconds 1
}

if (-not (Test-DshPort)) {
  Write-Error "DSH did not start listening on port $Port within $BootPatience seconds. See $errLog"
  exit 1
}

# Poll until the homepage responds 200 (or BootPatience elapses). Each probe
# uses a short timeout so a slow boot does not fail fast, and a healthy boot
# returns immediately instead of waiting out a long hard timeout.
$healthy = $false
$accessUrl = Get-DshAccessUrl
$healthDeadline = (Get-Date).AddSeconds($BootPatience)
while ((Get-Date) -lt $healthDeadline) {
  if ($accessUrl -eq $null) { $accessUrl = Get-DshAccessUrl }
  $probeUrl = if ($accessUrl) { $accessUrl } else { "http://127.0.0.1:$Port/" }
  try {
    $health = Invoke-WebRequest -UseBasicParsing -Uri $probeUrl -TimeoutSec 5
    if ($health.StatusCode -eq 200) { $healthy = $true; break }
  } catch {
    $status = if ($_.Exception.Response) { [int]$_.Exception.Response.StatusCode } else { 0 }
    if ($accessUrl -eq $null -and $status -eq 401 -and @(Get-DshNodeProcesses).Count -gt 0) {
      $healthy = $true
      break
    }
  }
  Start-Sleep -Seconds 3
}

if (-not $healthy) {
  Write-Error "DSH is listening but the homepage did not become healthy within $BootPatience seconds. See $errLog"
  exit 1
}

# The server can become healthy before it flushes the tokenized access URL.
# Keep polling long enough for the CLI to write the URL; otherwise the launcher
# reports the unauthenticated base URL and never opens the browser.
if ($accessUrl -eq $null) {
  $urlDeadline = (Get-Date).AddSeconds([Math]::Min($BootPatience, 60))
  while ($accessUrl -eq $null -and (Get-Date) -lt $urlDeadline) {
    $accessUrl = Get-DshAccessUrl
    if ($accessUrl -eq $null) { Start-Sleep -Milliseconds 250 }
  }
}

$watcher = Start-Process `
  -FilePath 'pwsh.exe' `
  -ArgumentList '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', $PSCommandPath, '-WatchOnly', '-Port', $Port, '-IdleCount', $IdleCount, '-StartupGrace', $StartupGrace `
  -WorkingDirectory $projectDir `
  -WindowStyle Hidden `
  -PassThru

Write-Host "Idle watcher starting (PID $($watcher.Id))."
Write-Host ''
if ($OpenBrowser -and $accessUrl) { Start-Process $accessUrl }
if ($accessUrl) {
  Write-Host "Open $accessUrl in your browser."
} else {
  Write-Warning "DSH is listening on http://127.0.0.1:$Port, but no access URL appeared in $outLog; the browser was not opened."
}
Write-Host "With no browser connection for about $IdleCount seconds, the service stops automatically."
