# Checks every part of Home HQ (Windows setup with start.ps1) and says what is wrong and how to fix it:
# Node.js, dependencies and web build, Java, Keycloak, the dashboard API, ports, the last start or stop, logon start,
# the desktop shortcut, the first-run state and the latest errors in .local\logs. Changes nothing.
#   powershell -ExecutionPolicy Bypass -File .\scripts\doctor.ps1      (or "Diagnose" in the launcher)
#   ... doctor.ps1 -SetupCode   only makes a new one-time setup code for the first-run page (while no admin exists;
#                               "New setup code" in the launcher). Earlier codes stop working.
# Exit code 0 when Home HQ runs and nothing is wrong, 1 otherwise. Never prints a secret: setting values are not
# shown, and secrets in log lines are masked.
param([switch]$SetupCode)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$root = Split-Path $PSScriptRoot -Parent
. (Join-Path $PSScriptRoot 'common.ps1')
$local = Join-Path $root '.local'
$logs = Join-Path $local 'logs'

$problems = New-Object System.Collections.Generic.List[object]
# AUTO: missing or outdated, and the next start.ps1 run fixes it by itself. INFO with a fix: an optional tip.
function Write-Check([string]$Status, [string]$Text, [string]$Fix) {
  $color = @{ OK = 'Green'; WARN = 'Yellow'; FAIL = 'Red'; AUTO = 'Yellow'; INFO = 'Gray' }[$Status]
  $tag = @{ OK = '[ OK ]'; WARN = '[WARN]'; FAIL = '[FAIL]'; AUTO = '[AUTO]'; INFO = '[ -- ]' }[$Status]
  Write-Host "  $tag " -ForegroundColor $color -NoNewline
  Write-Host $Text
  if ($Fix) { Write-Host "         -> $Fix" -ForegroundColor DarkGray }
  if ($Status -in 'WARN', 'FAIL', 'AUTO') { $problems.Add([pscustomobject]@{ Status = $Status; Text = $Text; Fix = $Fix }) }
}
function Write-Section([string]$Title) { Write-Host "`n$Title" -ForegroundColor Cyan }
function Format-When($Date) { if ($Date) { $Date.ToString('ddd dd MMM yyyy HH:mm') } else { 'unknown time' } }

$startScript = Join-Path $root 'start.ps1'
$lnkPath = Join-Path ([Environment]::GetFolderPath('Desktop')) 'Start Home HQ.lnk'
$lnkArgs = $null
if (Test-Path -LiteralPath $lnkPath) {
  $lnkArgs = ''
  try { $lnkArgs = [string](New-Object -ComObject WScript.Shell).CreateShortcut($lnkPath).Arguments } catch { }
}
$iconHere = $null -ne $lnkArgs -and $lnkArgs.IndexOf($startScript, [StringComparison]::OrdinalIgnoreCase) -ge 0
$startHint = if ($iconHere) { 'double-click "Start Home HQ" on the desktop (or Start in the launcher)' }
             else { 'run powershell -ExecutionPolicy Bypass -File .\start.ps1 -Open in this folder (or Start in the launcher)' }
$autoFix = 'Fixed by the next start.'

Write-Host "Home HQ doctor - $root - $(Format-When (Get-Date))" -ForegroundColor Cyan

# --- system ---
Write-Section 'System'
$psName = if ($PSVersionTable.PSEdition -eq 'Core') { 'PowerShell' } else { 'Windows PowerShell' }
Write-Check INFO "$psName $($PSVersionTable.PSVersion) on $([Environment]::OSVersion.VersionString)"
if ($env:OS -ne 'Windows_NT') { Write-Check FAIL 'Not Windows: start.ps1 only runs on Windows.' 'Use Docker on this machine: docker compose up -d --build (see README).' }
$node = Use-HomeHqNode $root
$jdk = Get-ChildItem -LiteralPath $local -Directory -Filter 'jdk-21*' -ErrorAction SilentlyContinue |
  Where-Object { Test-Path -LiteralPath (Join-Path $_.FullName 'bin\java.exe') } | Select-Object -First 1
$kcDir = Get-ChildItem -LiteralPath $local -Directory -Filter 'keycloak-*' -ErrorAction SilentlyContinue |
  Where-Object { Test-Path -LiteralPath (Join-Path $_.FullName 'lib\quarkus-run.jar') } | Select-Object -First 1
$downloads = (-not $node.Exe) -or (-not $jdk) -or (-not $kcDir)
$drive = (Get-Item -LiteralPath $root).PSDrive
if ($drive -and $null -ne $drive.Free) {
  $freeMB = [math]::Floor($drive.Free / 1MB)
  $needMB = if ($downloads) { 1500 } else { 300 }
  if ($freeMB -lt $needMB) { Write-Check FAIL "Only $freeMB MB free on drive $($drive.Name):" "Free up at least $needMB MB (recycle bin, big downloads)." }
  else { Write-Check OK "$([math]::Round($freeMB / 1024, 1)) GB free on drive $($drive.Name):" }
}
if ($downloads) {
  if (Test-HttpOk 'https://github.com' 8) { Write-Check OK 'Internet works (needed for the downloads on the next start)' }
  else { Write-Check WARN 'No internet: the next start has to download missing parts' 'Check the connection (VPN, proxy, firewall) before starting.' }
}

# --- settings ---
Write-Section 'Settings (.env)'
$cfg = Read-HomeHqEnv $root
$envFile = Join-Path $root '.env'
if (-not (Test-Path -LiteralPath $envFile)) {
  Write-Check AUTO '.env does not exist yet (created with random passwords on the first start)' $autoFix
} else {
  Write-Check OK '.env exists'
  $missing = @('KEYCLOAK_ADMIN_PASSWORD', 'HOME_HQ_HOOK_TOKEN', 'HOME_HQ_USERS_CLIENT_SECRET') | Where-Object { -not $cfg[$_] }
  if ($missing) { Write-Check AUTO "Not generated yet: $($missing -join ', ')" $autoFix }
  else { Write-Check OK 'Generated secrets are set (values not shown)' }
  foreach ($k in 'DASHBOARD_URL', 'KEYCLOAK_PUBLIC_URL') {
    $u = $cfg[$k] -as [Uri]
    if (-not $u -or -not $u.IsAbsoluteUri -or $u.Scheme -notin 'http', 'https') {
      Write-Check FAIL "$k is not an http(s) address" 'Set it in .env, e.g. DASHBOARD_URL=http://localhost:8088 and KEYCLOAK_PUBLIC_URL=http://localhost:8080.'
    }
  }
}
$ports = Get-HomeHqPorts $cfg
$bind = Get-BindAddress $cfg
$dashboardUrl = if ($cfg['DASHBOARD_URL']) { $cfg['DASHBOARD_URL'] } else { "http://localhost:$($ports.Dashboard)" }
$apiBase = Get-LocalBaseUrl $bind $ports.Dashboard

if ($SetupCode) {
  $state = Get-HomeHqFirstRun $apiBase
  if (-not $state) { Write-Host 'Home HQ is not running (or too old for setup codes). Start it first; the start window shows a setup code.' -ForegroundColor Red; exit 1 }
  if ($state.state -eq 'done') { Write-Host 'Home HQ already has an admin account: sign in instead. No setup code is needed any more.' -ForegroundColor Green; exit 0 }
  if ($state.state -ne 'needed') { Write-Host "Cannot make a setup code now: $($state.message)" -ForegroundColor Red; exit 1 }
  $nodeForCode = Use-HomeHqNode $root
  $code = New-HomeHqSetupCode $root $apiBase $nodeForCode.Exe
  if (-not $code) { Write-Host 'Making a setup code failed. Run Diagnose for details.' -ForegroundColor Red; exit 1 }
  Write-HomeHqSetupCode $code $dashboardUrl
  exit 0
}
Write-Check INFO "Dashboard $dashboardUrl (port $($ports.Dashboard)), Keycloak port $($ports.Keycloak), listening on $bind"
$wsSetting = if ($cfg['WORKSPACE_PATH']) { $cfg['WORKSPACE_PATH'] } else { './workspace' }
$workspace = [IO.Path]::GetFullPath($(if ([IO.Path]::IsPathRooted($wsSetting)) { $wsSetting } else { Join-Path $root $wsSetting }))
if (Test-Path -LiteralPath $workspace -PathType Container) { Write-Check OK "Workspace folder $workspace" }
else { Write-Check FAIL "Workspace folder $workspace (WORKSPACE_PATH) does not exist" 'Create it, or set WORKSPACE_PATH in .env to an existing folder (default ./workspace).' }

# --- programs ---
Write-Section 'Programs'
if ($node.Exe) {
  Write-Check OK "Node.js $($node.Version)$(if ($node.Portable) { ' (portable copy in .local)' } else { '' })"
} elseif ($node.Installed) {
  Write-Check AUTO "Node.js $($node.Installed) is too old (Home HQ needs $($node.Required)+); start.ps1 downloads a portable copy" $autoFix
} else {
  Write-Check AUTO "Node.js is not installed; start.ps1 downloads a portable Node.js $($node.Required)" $autoFix
}
foreach ($dir in 'server', 'web') {
  $s = Get-DepsState $root $dir $node
  if ($s -eq 'ok') { Write-Check OK "$dir dependencies installed" }
  else { Write-Check AUTO "$dir dependencies $s" $autoFix }
}
$b = Get-WebBuildState $root
if ($b -eq 'ok') { Write-Check OK 'Web app built and up to date' }
else { Write-Check AUTO "Web app build $b" "$autoFix Or Rebuild web in Setup > Maintenance." }
if ($jdk) { Write-Check OK "Java: $($jdk.Name)" } else { Write-Check AUTO 'Java 21 not downloaded yet' $autoFix }
if ($kcDir) { Write-Check OK "Keycloak: $($kcDir.Name)" } else { Write-Check AUTO 'Keycloak not downloaded yet' $autoFix }

# --- running services ---
Write-Section 'Running'
$running = @{}
foreach ($svc in @(
    @{ Key = 'keycloak'; Name = 'Keycloak'; Port = $ports.Keycloak; Kinds = @('keycloak'); Url = "$(Get-LocalBaseUrl $bind $ports.Keycloak)/realms/home"; UrlKey = 'KEYCLOAK_PUBLIC_URL'; Log = 'keycloak.log' },
    @{ Key = 'api'; Name = 'Dashboard API'; Port = $ports.Dashboard; Kinds = @('api', 'api-legacy'); Url = "$(Get-LocalBaseUrl $bind $ports.Dashboard)/api/health"; UrlKey = 'DASHBOARD_URL'; Log = 'api.err.log' })) {
  $owner = Get-PortOwner $svc.Port $root
  $procs = @(Get-HomeHqProcesses $root $svc.Key)
  $running[$svc.Key] = $false
  if (-not $owner) {
    $young = @($procs | Where-Object { $_.StartTime -and $_.StartTime -gt (Get-Date).AddMinutes(-3) })
    if ($young) { Write-Check WARN "$($svc.Name) is still starting (PID $($young[0].Pid))" 'Wait a minute and check again.' }
    elseif ($procs) { Write-Check FAIL "$($svc.Name) process hangs without listening on port $($svc.Port) (PID $($procs[0].Pid))" "Click Restart in the launcher (or run stop.ps1, then start.ps1)." }
    else { Write-Check FAIL "$($svc.Name) is not running (port $($svc.Port) is free)" "Start Home HQ: $startHint." }
    continue
  }
  if ($svc.Kinds -contains $owner.Kind) {
    $since = if ($owner.StartTime) { ", since $(Format-When $owner.StartTime)" } else { '' }
    if (Test-HttpOk $svc.Url 5) {
      Write-Check OK "$($svc.Name) runs on port $($svc.Port) and answers (PID $($owner.Pid)$since)"
      $running[$svc.Key] = $true
    } elseif ($owner.StartTime -and $owner.StartTime -gt (Get-Date).AddMinutes(-3)) {
      Write-Check WARN "$($svc.Name) is starting on port $($svc.Port) but does not answer yet" 'Wait a minute and check again.'
    } else {
      Write-Check FAIL "$($svc.Name) listens on port $($svc.Port) but does not answer (PID $($owner.Pid)$since)" "Click Restart in the launcher; start.ps1 restarts a $($svc.Name) that hangs. Details: .local\logs\$($svc.Log)."
    }
  } elseif ($owner.Kind -like '*-elsewhere') {
    Write-Check FAIL "Port $($svc.Port) is used by Home HQ from another folder ($($owner.Elsewhere))" "Use that copy, or stop it (its stop.ps1) before starting this one. Or set $($svc.UrlKey) in .env to another port."
  } else {
    Write-Check FAIL "Port $($svc.Port) ($($svc.Name)) is used by another program: $(Format-PortOwner $owner)" "Close that program, or set $($svc.UrlKey)=http://localhost:<free port> in .env and start again."
  }
}
if ($running['api']) {
  $firstRun = Get-HomeHqFirstRun $apiBase
  if ($firstRun.state -eq 'needed') {
    Write-Check WARN 'No admin account yet: the first start is not finished' "Open $dashboardUrl and create it with the setup code from the start window. Lost the code? Click New setup code in the launcher (or run scripts\doctor.ps1 -SetupCode)."
  } elseif ($firstRun.state -eq 'unavailable') {
    Write-Check WARN "Cannot check for an admin account: $($firstRun.message)" 'Click Restart in the launcher.'
  } elseif ($firstRun.state -eq 'done') {
    Write-Check OK 'An admin account exists'
  }
}
$notRunning = -not $running['keycloak'] -and -not $running['api'] -and
  -not (Get-PortOwner $ports.Keycloak $root) -and -not (Get-PortOwner $ports.Dashboard $root) -and
  -not (Get-HomeHqProcesses $root 'keycloak') -and -not (Get-HomeHqProcesses $root 'api')

# --- why it is (not) running ---
Write-Section 'Last start and stop'
$run = Get-HomeHqRunState $root
$boot = $null
try { $boot = (Get-CimInstance Win32_OperatingSystem).LastBootUpTime } catch { }
$reason = ''
if (-not $run) {
  Write-Check INFO 'No start recorded yet (or Home HQ was started by an older start.ps1)'
} else {
  switch ($run.state) {
    'running' {
      Write-Check INFO "Last start succeeded on $(Format-When $run.When)"
      if ($notRunning) {
        if ($boot -and $boot -gt $run.When) { $reason = "The PC restarted on $(Format-When $boot) and Home HQ was not started again." }
        else { $reason = 'It was started, then stopped without stop.ps1 (closed, crashed or killed).' }
      }
    }
    'stopped' {
      Write-Check INFO "Stopped on $(Format-When $run.When) (stop.ps1, the Stop button or Stop Home HQ in the dashboard)"
      if ($notRunning) { $reason = "Home HQ was stopped on $(Format-When $run.When) and nobody has started it since." }
    }
    'failed' {
      Write-Check FAIL "Last start failed on $(Format-When $run.When): $($run.message)" 'Start again; if it fails again, read the message in the start window or .local\logs\start.log.'
      if ($notRunning) { $reason = "The last start failed: $($run.message)" }
    }
    'starting' {
      if ($run.When -gt (Get-Date).AddMinutes(-8)) { Write-Check WARN "A start is running right now (since $(Format-When $run.When))" 'Wait until it finishes, then check again.' }
      else { Write-Check WARN "The start on $(Format-When $run.When) did not finish (window closed or PC turned off)" "Start again: $startHint." }
    }
  }
}
if ($boot) { Write-Check INFO "PC last started on $(Format-When $boot)" }

# --- logon start and shortcuts ---
Write-Section 'Automatic start and shortcuts'
$task = Get-ScheduledTask -TaskName $script:HomeHqTaskName -ErrorAction SilentlyContinue
if (-not $task) {
  Write-Check INFO 'Home HQ does not start by itself when you log on to Windows' 'Optional: powershell -ExecutionPolicy Bypass -File .\scripts\install-launcher.ps1 -StartAtLogon'
} else {
  $args0 = [string]($task.Actions | Select-Object -First 1).Arguments
  if ($args0.IndexOf($startScript, [StringComparison]::OrdinalIgnoreCase) -lt 0) {
    Write-Check WARN "Logon start ('$($script:HomeHqTaskName)') starts another folder, not this one" 'Run scripts\install-launcher.ps1 -StartAtLogon from this folder to point it here.'
  } elseif ($task.State -eq 'Disabled') {
    Write-Check WARN "Logon start ('$($script:HomeHqTaskName)') is disabled" 'Enable it in Task Scheduler, or run scripts\install-launcher.ps1 -StartAtLogon.'
  } else {
    $info = Get-ScheduledTaskInfo -TaskName $script:HomeHqTaskName -ErrorAction SilentlyContinue
    $code = if ($info) { [int64]$info.LastTaskResult } else { 0 }
    # 0x41301 = still running, 0x41303 = has not run yet (Task Scheduler result codes).
    if (-not $info -or $code -in 0, 0x41301, 0x41303) { Write-Check OK "Starts at logon ('$($script:HomeHqTaskName)')$(if ($info -and $info.LastRunTime -and $info.LastRunTime.Year -gt 2000) { ", last run $(Format-When $info.LastRunTime)" })" }
    else { Write-Check WARN "Logon start last ran on $(Format-When $info.LastRunTime) and failed (code 0x$('{0:X}' -f $code))" 'Read .local\logs\start.log for the reason, then start Home HQ by hand.' }
  }
}
if ($null -eq $lnkArgs) {
  Write-Check WARN 'No "Start Home HQ" icon on the desktop' 'Create it: powershell -ExecutionPolicy Bypass -File .\scripts\install-launcher.ps1'
} elseif ($iconHere) { Write-Check OK '"Start Home HQ" icon on the desktop points here' }
else { Write-Check WARN '"Start Home HQ" icon on the desktop starts another folder' 'Run scripts\install-launcher.ps1 from this folder to point it here.' }

# --- recent errors in the logs ---
Write-Section 'Latest errors in .local\logs (last 7 days, secrets masked)'
$secretValues = @($cfg.Keys | Where-Object { $_ -match 'PASSWORD|TOKEN|SECRET|COMMUNITY' } | ForEach-Object { $cfg[$_] } | Where-Object { $_ -and $_.Length -ge 6 })
function Protect-Line([string]$Line) {
  foreach ($v in $secretValues) { $Line = $Line.Replace($v, '***') }
  $Line = $Line -replace '(?i)\b(password|passwd|secret|token|authorization|bearer|community|client_secret)(\W{1,3})[^\s"'',;&]+', '$1$2***'
  $Line = $Line -replace 'eyJ[\w-]+\.[\w-]+\.[\w-]*', '***'
  $Line = $Line -replace '\b(gh[pousr]_\w{20,}|github_pat_\w{20,})', '***'
  if ($Line.Length -gt 240) { $Line = $Line.Substring(0, 240) + '...' }
  $Line
}
$found = $false
foreach ($l in @(
    @{ File = 'start.log'; Pattern = 'did not start|What to do' },
    @{ File = 'api.err.log'; Pattern = '\S' },
    @{ File = 'keycloak.log'; Pattern = '\s(ERROR|FATAL)\s' },
    @{ File = 'keycloak.err.log'; Pattern = '(?i)error|exception' },
    @{ File = 'update.log'; Pattern = '\[failed\]' })) {
  $f = Join-Path $logs $l.File
  if (-not (Test-Path -LiteralPath $f)) { continue }
  $item = Get-Item -LiteralPath $f
  if ($item.LastWriteTime -lt (Get-Date).AddDays(-7)) { continue }
  $lines = @(Get-Content -LiteralPath $f -Tail 2000 -ErrorAction SilentlyContinue | Where-Object { $_ -match $l.Pattern } | Select-Object -Last 3)
  if (-not $lines) { continue }
  $found = $true
  Write-Host "  $($l.File) (changed $(Format-When $item.LastWriteTime)):" -ForegroundColor Yellow
  foreach ($line in $lines) { Write-Host "    $(Protect-Line $line)" }
}
if (-not $found) { Write-Check OK 'No errors' }

# --- verdict ---
Write-Section 'Result'
$fails = @($problems | Where-Object Status -eq 'FAIL')
if ($running['keycloak'] -and $running['api'] -and -not $fails) {
  Write-Host "  Home HQ is running: open $dashboardUrl" -ForegroundColor Green
} elseif ($notRunning) {
  Write-Host '  Home HQ is not running.' -ForegroundColor Red
  if ($reason) { Write-Host "  $reason" }
  Write-Host "  -> To start it, $startHint." -ForegroundColor Yellow
}
$todo = @($problems | Where-Object { $_.Status -ne 'AUTO' -and -not ($notRunning -and $_.Text -like '* is not running*') })
$auto = @($problems | Where-Object Status -eq 'AUTO')
if ($todo -or $auto) {
  Write-Host "`n  To do:"
  $i = 0
  foreach ($p in $todo) { $i++; Write-Host "  $i. $($p.Text)" -ForegroundColor $(if ($p.Status -eq 'FAIL') { 'Red' } else { 'Yellow' }); Write-Host "     -> $($p.Fix)" }
  if ($auto) {
    $i++
    $names = ($auto | ForEach-Object { ($_.Text -split ' \(|;')[0] }) -join '; '
    Write-Host "  $i. Missing or outdated, the next start sets it up by itself: $names" -ForegroundColor Yellow
    Write-Host "     -> $(if ($running['keycloak'] -and $running['api']) { 'Click Restart in the launcher.' } else { "To start Home HQ, $startHint." })"
  }
}
Write-Host ''
if ($fails) { exit 1 }
exit 0
