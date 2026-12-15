# Updates and restarts the Home HQ dashboard (started by the "Update and restart" button, or by hand).
#   1. git pull --ff-only, only when the checkout is on a clean main branch (skip with -NoPull)
#   2. npm ci where a package-lock.json changed, then rebuild the web app
#   3. stop the dashboard on :8088 and start it again with start.ps1 (Keycloak keeps running)
# -BuildOnly skips the pull and the restart: the running API serves the new web\dist right away.
# If the pull, install or build fails, the running dashboard is left alone.
# Progress goes to .local\logs\update.log, the result to .local\logs\update-status.json.
param([switch]$NoPull, [switch]$BuildOnly)
if ($BuildOnly) { $NoPull = $true }
$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent
$logs = Join-Path $root '.local\logs'
New-Item -ItemType Directory -Force $logs | Out-Null
$statusFile = Join-Path $logs 'update-status.json'
$startedAt = (Get-Date).ToUniversalTime().ToString('o')

function Set-Status([string]$State, [string]$Message, [string]$From = '', [string]$To = '') {
  $s = [ordered]@{ state = $State; message = $Message; from = $From; to = $To; startedAt = $startedAt }
  if ($State -ne 'running') { $s.finishedAt = (Get-Date).ToUniversalTime().ToString('o') }
  [IO.File]::WriteAllText($statusFile, ($s | ConvertTo-Json -Compress))
  Write-Host "[$State] $Message"
}

function Invoke-Native([string]$What, [scriptblock]$Cmd) {
  # 'Continue' here because Windows PowerShell 5.1 turns native stderr (git progress, npm warnings) into
  # terminating errors under 'Stop' when redirected. Output goes through the host so the transcript gets it.
  $ErrorActionPreference = 'Continue'
  & $Cmd 2>&1 | ForEach-Object { "$_" } | Out-Host
  if ($LASTEXITCODE -ne 0) { throw "$What failed (exit code $LASTEXITCODE)" }
}

Start-Transcript -Path (Join-Path $logs 'update.log') -Force | Out-Null
Set-Location $root
$from = ''; $to = ''
try {
  Set-Status 'running' 'Starting update'
  Start-Sleep -Seconds 2  # let the API answer the request that started us

  $isGit = (Test-Path (Join-Path $root '.git')) -and (Get-Command git -ErrorAction SilentlyContinue)
  if ($isGit) { $from = (git rev-parse --short HEAD).Trim() }
  $changed = @()
  if ($NoPull) {
    Write-Host 'Pull skipped (-NoPull).'
  } elseif (-not $isGit) {
    Write-Host 'Not a git checkout (or git missing), pull skipped.'
  } else {
    $branch = (git rev-parse --abbrev-ref HEAD).Trim()
    $dirty = git status --porcelain --untracked-files=no
    if ($branch -ne 'main') { Write-Host "On branch '$branch', not main: pull skipped." }
    elseif ($dirty) { Write-Host 'Local changes to tracked files: pull skipped.'; $dirty | Write-Host }
    else {
      Set-Status 'running' 'Pulling main from GitHub' $from
      Invoke-Native 'git pull' { git pull --ff-only origin main }
      $to = (git rev-parse --short HEAD).Trim()
      if ($to -ne $from) { $changed = @(git diff --name-only $from $to) }
    }
  }
  if (-not $to -and $from) { $to = $from }

  foreach ($dir in 'server', 'web') {
    if (($changed -contains "$dir/package-lock.json") -or -not (Test-Path (Join-Path $root "$dir\node_modules"))) {
      Set-Status 'running' "Installing $dir dependencies" $from $to
      Push-Location (Join-Path $root $dir)
      try { Invoke-Native "npm ci ($dir)" { npm ci --no-audit --no-fund } } finally { Pop-Location }
    }
  }

  Set-Status 'running' 'Building web app' $from $to
  Push-Location (Join-Path $root 'web')
  try { Invoke-Native 'web build' { npm run build } } finally { Pop-Location }

  if ($BuildOnly) {
    Set-Status 'done' "Rebuilt the web app at $to (no restart)" $from $to
    return
  }

  Set-Status 'running' 'Restarting dashboard' $from $to
  Get-NetTCPConnection -LocalPort 8088 -State Listen -ErrorAction SilentlyContinue |
    Select-Object -ExpandProperty OwningProcess -Unique |
    ForEach-Object { Stop-Process -Id $_ -Force -ErrorAction SilentlyContinue; Write-Host "Stopped dashboard process $_" }
  $deadline = (Get-Date).AddSeconds(15)
  while ((Get-NetTCPConnection -LocalPort 8088 -State Listen -ErrorAction SilentlyContinue) -and (Get-Date) -lt $deadline) { Start-Sleep -Milliseconds 500 }

  & (Join-Path $root 'start.ps1')
  if ($from -and $to -and $from -ne $to) { Set-Status 'done' "Updated $from -> $to and restarted" $from $to }
  else { Set-Status 'done' 'Restarted (no new commits)' $from $to }
} catch {
  Set-Status 'failed' "$($_.Exception.Message). See .local\logs\update.log" $from $to
  exit 1
} finally {
  Stop-Transcript | Out-Null
}
