# Runs Home HQ on Windows without Docker:
#   Keycloak (portable Java 21, dev mode, file database) on http://localhost:8080
#   Dashboard (Node: API + built web app)              on http://localhost:8088
# Both listen on localhost only unless BIND_ADDRESS (or a LAN address in the URLs) in .env says otherwise.
# Other ports: KEYCLOAK_PUBLIC_URL / DASHBOARD_URL in .env (or KEYCLOAK_PORT / DASHBOARD_PORT behind a proxy).
# Everything it downloads (Java, Keycloak, Node.js if yours is missing or too old) goes into .local\ next to this
# script. Safe to run again at any time: it starts only what is not running, reinstalls dependencies and rebuilds
# the web app when they are missing or out of date, and restarts a Keycloak or API that hangs.
# Stop with .\stop.ps1; when something is wrong, scripts\doctor.ps1 says what and how to fix it.
#   -Open     also opens the dashboard in the browser once Keycloak and the API answer ("Start Home HQ" desktop
#             shortcut); on failure the console waits for Enter so the error stays readable.
#   -Rebuild  rebuilds the web app even when it looks up to date.
param([switch]$Rebuild, [switch]$Open)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$root = $PSScriptRoot
$local = Join-Path $root '.local'
$logs = Join-Path $local 'logs'
$kcVersion = '26.4.7'
. (Join-Path $root 'scripts\common.ps1')
New-Item -ItemType Directory -Force $local, $logs | Out-Null
if ($Open) { $Host.UI.RawUI.WindowTitle = 'Home HQ - Start' }
# Windows PowerShell 5.1 may default to TLS 1.0, which GitHub and nodejs.org refuse.
[Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12

# Hidden starts (logon task, dashboard buttons) leave no console, so the run is also written to a log.
$script:transcript = $false
try { Start-Transcript -Path (Join-Path $logs 'start.log') -Force | Out-Null; $script:transcript = $true } catch { }

# One start at a time per checkout (logon task and a double-click can overlap).
$sha = [Security.Cryptography.SHA256]::Create()
$rootId = [BitConverter]::ToString($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($root.ToLowerInvariant()))).Replace('-', '').Substring(0, 16)
$sha.Dispose()
$script:mutex = New-Object Threading.Mutex($false, "Local\HomeHQ-start-$rootId")
$script:ownsMutex = $false

function Complete-Run {
  if ($script:ownsMutex) { try { $script:mutex.ReleaseMutex() } catch { }; $script:ownsMutex = $false }
  if ($script:transcript) { try { Stop-Transcript | Out-Null } catch { }; $script:transcript = $false }
}

function Exit-WithError([string]$Message, [string]$Fix) {
  Write-Host "`nHome HQ did not start: $Message" -ForegroundColor Red
  if ($Fix) { Write-Host "What to do: $Fix" -ForegroundColor Yellow }
  Write-Host 'For a full check click Diagnose in the Home HQ launcher, or run: powershell -ExecutionPolicy Bypass -File .\scripts\doctor.ps1'
  Write-Host "Logs: $logs"
  Set-HomeHqRunState $root 'failed' $Message
  Complete-Run
  if ($Open) { Read-Host 'Press Enter to close' | Out-Null }
  exit 1
}
trap {
  Write-Host $_.InvocationInfo.PositionMessage -ForegroundColor DarkGray
  Exit-WithError $_.Exception.Message
}

try { $script:ownsMutex = $script:mutex.WaitOne(0) } catch { $script:ownsMutex = $true }  # abandoned = previous run died
if (-not $script:ownsMutex) {
  Write-Host 'Home HQ is already being started from another window; waiting for that to finish...'
  try { $script:ownsMutex = $script:mutex.WaitOne([TimeSpan]::FromMinutes(8)) } catch { $script:ownsMutex = $true }
  if (-not $script:ownsMutex) { Exit-WithError 'another start of Home HQ did not finish within 8 minutes.' 'Close the other Home HQ start window, then start again.' }
}

# --- prerequisites ---
if ($env:OS -ne 'Windows_NT') {
  Exit-WithError 'start.ps1 runs on Windows only.' 'On Linux or macOS run Home HQ with Docker: docker compose up -d --build (see README).'
}
Set-HomeHqRunState $root 'starting' 'start.ps1 is running'

function Save-Download([string]$Url, [string]$File, [string]$What) {
  try { Invoke-WebRequest $Url -OutFile $File -UseBasicParsing }
  catch {
    Remove-Item -LiteralPath $File -Force -ErrorAction SilentlyContinue
    Exit-WithError "could not download $What from $(([Uri]$Url).Host) ($($_.Exception.Message))." `
      'The first start needs internet to download it. Check the connection (and any VPN, proxy or firewall), then start again.'
  }
}

# Unzips into .local via a temporary folder, so an interrupted run never leaves a half-unpacked folder behind.
# An existing target folder is updated in place (Keycloak keeps its database in data\).
function Expand-Download([string]$Zip) {
  $tmp = Join-Path $local ('_unpack-' + [IO.Path]::GetFileNameWithoutExtension($Zip))
  if (Test-Path -LiteralPath $tmp) { Remove-Item -LiteralPath $tmp -Recurse -Force }
  Add-Type -AssemblyName System.IO.Compression.FileSystem
  [IO.Compression.ZipFile]::ExtractToDirectory($Zip, $tmp)
  $inner = @(Get-ChildItem -LiteralPath $tmp -Directory)
  if ($inner.Count -ne 1) { Exit-WithError "unexpected contents in $Zip." 'Delete the file and start again.' }
  $dest = Join-Path $local $inner[0].Name
  if (Test-Path -LiteralPath $dest) { Copy-Item (Join-Path $inner[0].FullName '*') $dest -Recurse -Force }
  else { Move-Item -LiteralPath $inner[0].FullName $dest }
  Remove-Item -LiteralPath $tmp -Recurse -Force
  Remove-Item -LiteralPath $Zip -Force
  $dest
}

function Install-PortableNode([int]$Major) {
  $arch = if ($env:PROCESSOR_ARCHITECTURE -eq 'ARM64' -or $env:PROCESSOR_ARCHITEW6432 -eq 'ARM64') { 'arm64' } else { 'x64' }
  $base = "https://nodejs.org/dist/latest-v$Major.x"
  $sumsFile = Join-Path $local 'node-SHASUMS256.txt'
  Save-Download "$base/SHASUMS256.txt" $sumsFile "the Node.js $Major file list"
  $hash = $null; $name = $null
  foreach ($line in Get-Content -LiteralPath $sumsFile) {
    if ($line -match "^([0-9a-f]{64})\s+(node-v$Major\.\d+\.\d+-win-$arch\.zip)$") { $hash = $Matches[1]; $name = $Matches[2]; break }
  }
  Remove-Item -LiteralPath $sumsFile -Force
  if (-not $name) { Exit-WithError "nodejs.org has no Node.js $Major for Windows $arch." "Install Node.js $Major or newer from https://nodejs.org, then start again." }
  Write-Host "Downloading $($name -replace '\.zip$') (portable, about 35 MB, stays in .local)..."
  $zip = Join-Path $local $name
  Save-Download "$base/$name" $zip "Node.js $Major"
  if ((Get-FileHash -LiteralPath $zip -Algorithm SHA256).Hash -ne $hash) {
    Remove-Item -LiteralPath $zip -Force
    Exit-WithError 'the Node.js download is damaged (checksum mismatch).' 'Start again to download it once more.'
  }
  Expand-Download $zip | Out-Null
}

function Get-Jdk {
  Get-ChildItem -LiteralPath $local -Directory -Filter 'jdk-21*' -ErrorAction SilentlyContinue |
    Where-Object { Test-Path -LiteralPath (Join-Path $_.FullName 'bin\java.exe') } | Select-Object -First 1
}
$kc = Join-Path $local "keycloak-$kcVersion"
function Test-KeycloakInstalled { (Test-Path -LiteralPath "$kc\bin\kc.bat") -and (Test-Path -LiteralPath "$kc\lib\quarkus-run.jar") }

$node = Find-HomeHqNode $root
$jdk = Get-Jdk
$needs = @()
if (-not $node.Exe) { $needs += 'Node.js' }
if (-not $jdk) { $needs += 'Java' }
if (-not (Test-KeycloakInstalled)) { $needs += 'Keycloak' }
foreach ($dir in 'server', 'web') { if (-not (Test-Path -LiteralPath (Join-Path $root "$dir\node_modules"))) { $needs += "$dir packages" } }

# Disk space: the first start downloads and unpacks about 1 GB.
$drive = (Get-Item -LiteralPath $root).PSDrive
if ($drive -and $null -ne $drive.Free) {
  $needMB = if ($needs) { 1500 } else { 300 }
  $freeMB = [math]::Floor($drive.Free / 1MB)
  if ($freeMB -lt $needMB) {
    Exit-WithError "only $freeMB MB free on drive $($drive.Name):." "Free up at least $needMB MB (empty the recycle bin, delete big downloads), then start again."
  }
}
if ($needs) { Write-Host "First start or missing parts: $($needs -join ', ') will be downloaded (needs internet, a few minutes)." }

# --- .env (created once with random passwords) ---
# Random alphanumeric string from a cryptographic RNG (rejection sampling, so no modulo bias).
function New-Secret([int]$Length = 28) {
  $chars = [char[]]'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789'
  $rng = [Security.Cryptography.RandomNumberGenerator]::Create()
  $buf = New-Object byte[] 64
  $sb = New-Object System.Text.StringBuilder
  try {
    while ($sb.Length -lt $Length) {
      $rng.GetBytes($buf)
      foreach ($b in $buf) {
        if ($b -lt 248 -and $sb.Length -lt $Length) { [void]$sb.Append($chars[$b % 62]) }  # 248 = 4 * 62
      }
    }
  } finally { $rng.Dispose() }
  $sb.ToString()
}

# Replaces the KEY=... line in .env (or appends it). Values are never printed.
function Set-EnvValue([string]$File, [string]$Key, [string]$Value) {
  $out = New-Object System.Collections.Generic.List[string]
  $found = $false
  foreach ($line in [IO.File]::ReadAllLines($File)) {
    if ($line -match "^\s*$Key=") {
      if (-not $found) { $out.Add("$Key=$Value") }
      $found = $true
    } else { $out.Add($line) }
  }
  if (-not $found) { $out.Add("$Key=$Value") }
  [IO.File]::WriteAllLines($File, $out.ToArray())  # UTF-8 without BOM
}

$envFile = Join-Path $root '.env'
if (-not (Test-Path -LiteralPath $envFile)) {
  (Get-Content (Join-Path $root '.env.example')) `
    -replace '^KEYCLOAK_ADMIN_PASSWORD=.*', "KEYCLOAK_ADMIN_PASSWORD=$(New-Secret)" `
    -replace '^POSTGRES_PASSWORD=.*', "POSTGRES_PASSWORD=$(New-Secret)" | Set-Content $envFile
  Write-Host 'Created .env with random passwords (Keycloak admin login is in there).'
}
$cfg = Read-HomeHqEnv $root
foreach ($k in 'DASHBOARD_URL', 'KEYCLOAK_PUBLIC_URL') {
  $u = $cfg[$k] -as [Uri]
  if (-not $u -or -not $u.IsAbsoluteUri -or $u.Scheme -notin 'http', 'https') {
    Exit-WithError "$k in .env is not an http(s) address." "Set it to e.g. $(if ($k -eq 'DASHBOARD_URL') { 'http://localhost:8088' } else { 'http://localhost:8080' }) (see .env.example)."
  }
}
if (-not $cfg['KEYCLOAK_ADMIN_USER']) { Set-EnvValue $envFile 'KEYCLOAK_ADMIN_USER' 'admin'; $cfg = Read-HomeHqEnv $root }
if (-not $cfg['KEYCLOAK_ADMIN_PASSWORD']) {
  Set-EnvValue $envFile 'KEYCLOAK_ADMIN_PASSWORD' (New-Secret); $cfg = Read-HomeHqEnv $root
  Write-Host 'Generated KEYCLOAK_ADMIN_PASSWORD in .env.'
}
$bind = Get-BindAddress $cfg
$ports = Get-HomeHqPorts $cfg

# --- token Claude Code hooks send to the dashboard (generated once, never printed) ---
if (-not $cfg['HOME_HQ_HOOK_TOKEN']) {
  Set-EnvValue $envFile 'HOME_HQ_HOOK_TOKEN' (New-Secret 40)
  $cfg = Read-HomeHqEnv $root
  Write-Host 'Generated HOME_HQ_HOOK_TOKEN in .env.'
}

# --- secret of the Keycloak client the dashboard manages user access with (generated once, never printed) ---
if (-not $cfg['HOME_HQ_USERS_CLIENT_SECRET']) {
  Set-EnvValue $envFile 'HOME_HQ_USERS_CLIENT_SECRET' (New-Secret 40)
  $cfg = Read-HomeHqEnv $root
  Write-Host 'Generated HOME_HQ_USERS_CLIENT_SECRET in .env.'
}

$wsSetting = if ($cfg['WORKSPACE_PATH']) { $cfg['WORKSPACE_PATH'] } else { './workspace' }
$workspace = if ([IO.Path]::IsPathRooted($wsSetting)) { $wsSetting } else { Join-Path $root $wsSetting }
if (-not (Test-Path -LiteralPath $workspace -PathType Container)) {
  Exit-WithError "the workspace folder $workspace (WORKSPACE_PATH in .env) does not exist." 'Create that folder, or set WORKSPACE_PATH in .env to an existing folder (default ./workspace).'
}

# A port held by something else is reported by program name, never taken over.
function Assert-PortUsable($Owner, [int]$Port, [string]$Service, [string]$UrlKey) {
  if ($Owner.Kind -like '*-elsewhere') {
    Exit-WithError "port $Port ($Service) is used by Home HQ from another folder ($($Owner.Elsewhere))." `
      "Stop that copy (its stop.ps1), or give this copy other ports: set $UrlKey=http://localhost:<free port> in .env."
  }
  Exit-WithError "port $Port ($Service) is used by $(Format-PortOwner $Owner), which is not Home HQ." `
    "Close that program and start again, or move Home HQ to a free port: set $UrlKey=http://localhost:<free port> in .env."
}

# Checked before any download, so a taken port is reported right away.
$kcOwner = Get-PortOwner $ports.Keycloak $root
if ($kcOwner -and $kcOwner.Kind -ne 'keycloak') { Assert-PortUsable $kcOwner $ports.Keycloak 'Keycloak' 'KEYCLOAK_PUBLIC_URL' }
$apiOwner = Get-PortOwner $ports.Dashboard $root
if ($apiOwner -and $apiOwner.Kind -notin 'api', 'api-legacy') { Assert-PortUsable $apiOwner $ports.Dashboard 'dashboard' 'DASHBOARD_URL' }

# --- Node.js ---
if (-not $node.Exe) {
  if ($node.Installed) { Write-Host "Your Node.js is $($node.Installed); Home HQ needs $($node.Required) or newer." }
  else { Write-Host "Node.js is not installed; Home HQ uses a portable copy instead." }
  Install-PortableNode $node.Required
}
$node = Use-HomeHqNode $root
if (-not $node.Exe) { Exit-WithError "Node.js $($node.Required) could not be set up." "Install Node.js $($node.Required) or newer from https://nodejs.org, then start again." }
if (-not (Get-Command npm.cmd -CommandType Application -ErrorAction SilentlyContinue)) {
  Exit-WithError "npm is missing next to $($node.Exe)." "Reinstall Node.js $($node.Required) from https://nodejs.org (npm is part of it), then start again."
}
Write-Host "Node.js $($node.Version)$(if ($node.Portable) { ' (portable, .local)' })"

# --- Java 21 and Keycloak (downloaded once) ---
if (-not $jdk) {
  Get-ChildItem -LiteralPath $local -Directory -Filter 'jdk-21*' -ErrorAction SilentlyContinue | Remove-Item -Recurse -Force  # half-unpacked
  Write-Host 'Downloading Java 21 (Eclipse Temurin, about 200 MB)...'
  $zip = Join-Path $local 'jdk.zip'
  Save-Download 'https://api.adoptium.net/v3/binary/latest/21/ga/windows/x64/jdk/hotspot/normal/eclipse' $zip 'Java 21'
  Expand-Download $zip | Out-Null
  $jdk = Get-Jdk
  if (-not $jdk) { Exit-WithError 'Java 21 could not be unpacked into .local.' 'Delete the .local\jdk-21* folder and start again.' }
}
if (-not (Test-KeycloakInstalled)) {
  Write-Host "Downloading Keycloak $kcVersion (about 200 MB)..."
  $zip = Join-Path $local 'keycloak.zip'
  Save-Download "https://github.com/keycloak/keycloak/releases/download/$kcVersion/keycloak-$kcVersion.zip" $zip "Keycloak $kcVersion"
  Expand-Download $zip | Out-Null
  if (-not (Test-KeycloakInstalled)) { Exit-WithError "Keycloak could not be unpacked into $kc." 'Start again; if it keeps failing, rename that folder and start again (it holds the user database in data\).' }
}
New-Item -ItemType Directory -Force "$kc\data\import" | Out-Null
Copy-Item (Join-Path $root 'keycloak\realm-home.json') "$kc\data\import\" -Force

$kcBase = Get-LocalBaseUrl $bind $ports.Keycloak
$kcReady = "$kcBase/realms/home"
function Start-Keycloak {
  $env:JAVA_HOME = $jdk.FullName
  $env:JAVA_OPTS_KC_HEAP = '-Xms64m -Xmx512m'
  $env:KC_BOOTSTRAP_ADMIN_USERNAME = $cfg['KEYCLOAK_ADMIN_USER']
  $env:KC_BOOTSTRAP_ADMIN_PASSWORD = $cfg['KEYCLOAK_ADMIN_PASSWORD']
  $env:DASHBOARD_URL = $cfg['DASHBOARD_URL']
  # Behind an HTTPS proxy (e.g. tailscale serve) Keycloak must issue tokens for the public URL the API checks.
  if (Test-LocalUrl $cfg['KEYCLOAK_PUBLIC_URL']) { Remove-Item Env:KC_HOSTNAME -ErrorAction SilentlyContinue }
  else { $env:KC_HOSTNAME = $cfg['KEYCLOAK_PUBLIC_URL'] }
  # Keycloak's event logger writes successful logins at DEBUG by default; INFO puts them in keycloak.log for the Monitoring tab.
  $env:KC_SPI_EVENTS_LISTENER__JBOSS_LOGGING__SUCCESS_LEVEL = 'info'
  Start-Process -FilePath "$kc\bin\kc.bat" -ArgumentList 'start-dev', "--http-port=$($ports.Keycloak)", "--http-host=$bind", '--import-realm' `
    -WorkingDirectory $kc -WindowStyle Hidden `
    -RedirectStandardOutput "$logs\keycloak.log" -RedirectStandardError "$logs\keycloak.err.log"
  $script:kcStarted = Get-Date
  Write-Host "Keycloak starting on port $($ports.Keycloak) (the first start takes up to a minute)..."
}
function Stop-HomeHqProcess([int]$ProcessId) {
  Stop-Process -Id $ProcessId -Force -ErrorAction SilentlyContinue
  $deadline = (Get-Date).AddSeconds(15)
  while ((Get-Process -Id $ProcessId -ErrorAction SilentlyContinue) -and (Get-Date) -lt $deadline) { Start-Sleep -Milliseconds 300 }
}

$kcOwner = Get-PortOwner $ports.Keycloak $root
if ($kcOwner -and $kcOwner.Kind -ne 'keycloak') { Assert-PortUsable $kcOwner $ports.Keycloak 'Keycloak' 'KEYCLOAK_PUBLIC_URL' }
if ($kcOwner) {
  if (Test-HttpOk $kcReady) { Write-Host 'Keycloak is already running.' }
  else { Write-Host 'Keycloak is running but does not answer yet; waiting for it.'; $script:kcStarted = $kcOwner.StartTime }
} else {
  $kcProcs = @(Get-HomeHqProcesses $root 'keycloak')
  $starting = @($kcProcs | Where-Object { $_.StartTime -and $_.StartTime -gt (Get-Date).AddMinutes(-3) })
  if ($starting) {
    Write-Host 'Keycloak is still starting; waiting for it.'
    $script:kcStarted = ($starting | Sort-Object StartTime | Select-Object -First 1).StartTime
  } else {
    foreach ($p in $kcProcs) { Write-Host "Stopping a Keycloak process that hangs (PID $($p.Pid))..."; Stop-HomeHqProcess $p.Pid }
    Start-Keycloak
  }
}

# --- dashboard API: running, hanging or outdated? ---
$apiBase = Get-LocalBaseUrl $bind $ports.Dashboard
$apiHealth = "$apiBase/api/health"
$apiRunning = $null   # process of the healthy running API
$apiOwner = Get-PortOwner $ports.Dashboard $root
if ($apiOwner) {
  # An API from an older start.ps1 is only recognisable by its answer, so only this copy's API is ever restarted.
  if ($apiOwner.Kind -in 'api', 'api-legacy' -and (Test-HttpOk $apiHealth 5)) { $apiRunning = $apiOwner }
  elseif ($apiOwner.Kind -eq 'api') { Write-Host "The dashboard API (PID $($apiOwner.Pid)) does not answer; restarting it."; Stop-HomeHqProcess $apiOwner.Pid }
  else { Assert-PortUsable $apiOwner $ports.Dashboard 'dashboard' 'DASHBOARD_URL' }
}
foreach ($p in @(Get-HomeHqProcesses $root 'api')) {
  if (-not $apiRunning -or $p.Pid -ne $apiRunning.Pid) { Write-Host "Stopping a dashboard API process that does not listen (PID $($p.Pid))."; Stop-HomeHqProcess $p.Pid }
}
if ($apiRunning -and $apiRunning.StartTime) {
  $newer = Get-ChildItem -LiteralPath (Join-Path $root 'server\src') -File -Recurse | Where-Object { $_.LastWriteTime -gt $apiRunning.StartTime } | Select-Object -First 1
  if ($newer) {
    Write-Host 'The server code changed since the dashboard started; restarting it.'
    Stop-HomeHqProcess $apiRunning.Pid; $apiRunning = $null
  }
}

# --- dependencies and web build (when missing or out of date) ---
function Invoke-Npm([string]$Dir, [string[]]$NpmArgs, [string]$What) {
  Push-Location (Join-Path $root $Dir)
  try {
    # 'Continue': Windows PowerShell 5.1 turns redirected native stderr (npm warnings) into terminating errors under 'Stop'.
    # Piping through Out-Host keeps npm's output in the console and in start.log.
    $ErrorActionPreference = 'Continue'
    & npm.cmd @NpmArgs 2>&1 | ForEach-Object { "$_" } | Out-Host
    $code = $LASTEXITCODE
  } finally { Pop-Location }
  if ($code -ne 0) {
    Exit-WithError "$What failed (npm exit code $code)." 'Check the internet connection and start again. npm''s messages are above and in .local\logs\start.log.'
  }
}
$webChanged = $false
foreach ($dir in 'server', 'web') {
  $state = Get-DepsState $root $dir $node
  if ($state -eq 'ok') { continue }
  if ($dir -eq 'server' -and $apiRunning) {
    Write-Host 'Server dependencies changed; restarting the dashboard API.'
    Stop-HomeHqProcess $apiRunning.Pid; $apiRunning = $null
  }
  Write-Host "Installing $dir dependencies ($state)..."
  Invoke-Npm $dir @('ci', '--no-audit', '--no-fund') "Installing the $dir dependencies"
  Save-DepsStamp $root $dir $node
  if ($dir -eq 'web') { $webChanged = $true }
}
$buildState = Get-WebBuildState $root
if ($Rebuild -or $webChanged -or $buildState -ne 'ok') {
  Write-Host "Building the web app$(if ($buildState -ne 'ok') { " ($buildState)" })..."
  Invoke-Npm 'web' @('run', 'build') 'Building the web app'
}

# --- start the dashboard API ---
if ($apiRunning) {
  Write-Host 'The dashboard is already running.'
} else {
  $env:PORT = "$($ports.Dashboard)"
  $env:HOST = $bind
  $env:STATIC_DIR = Join-Path $root 'web\dist'
  $env:WORKSPACE_DIR = (Resolve-Path -LiteralPath $workspace).Path
  $env:DATA_DIR = Join-Path $root 'server\data'
  $env:KEYCLOAK_PUBLIC_URL = $cfg['KEYCLOAK_PUBLIC_URL']
  $env:KEYCLOAK_INTERNAL_URL = $cfg['KEYCLOAK_PUBLIC_URL']
  # Taken only from .env (an empty value removes the variable, so a GITHUB_TOKEN from your own shell is not used).
  # The optional integrations below may all be empty: the dashboard then shows them as not set up.
  $env:HOME_HQ_HOOK_TOKEN = $cfg['HOME_HQ_HOOK_TOKEN']
  $env:HOME_HQ_USERS_CLIENT_SECRET = $cfg['HOME_HQ_USERS_CLIENT_SECRET']
  $env:GITHUB_TOKEN = $cfg['GITHUB_TOKEN']
  $env:GITHUB_REPO = $cfg['GITHUB_REPO']
  $env:DEMO_DATA = $cfg['DEMO_DATA']
  # Enables the admin-only "Update and restart" button (runs scripts\update.ps1).
  $env:HOME_HQ_ROOT = $root
  $env:ZIGBEE2MQTT_URL = $cfg['ZIGBEE2MQTT_URL']
  $env:ZIGBEE2MQTT_TOKEN = $cfg['ZIGBEE2MQTT_TOKEN']
  $env:ROUTER_IP = $cfg['ROUTER_IP']
  $env:ROUTER_SYSLOG_PORT = $cfg['ROUTER_SYSLOG_PORT']
  $env:ROUTER_SYSLOG_BIND = $cfg['ROUTER_SYSLOG_BIND']
  $env:ROUTER_SNMP_COMMUNITY = $cfg['ROUTER_SNMP_COMMUNITY']
  $env:ROUTER_SNMP_INTERVAL = $cfg['ROUTER_SNMP_INTERVAL']
  $env:ROUTER_WAN_IF = $cfg['ROUTER_WAN_IF']
  # Absolute script path: lets stop.ps1 and doctor.ps1 tell this copy's API from other node processes.
  Start-Process -FilePath $node.Exe -ArgumentList ('"' + (Join-Path $root 'server\src\index.js') + '"') `
    -WorkingDirectory (Join-Path $root 'server') -WindowStyle Hidden `
    -RedirectStandardOutput "$logs\api.log" -RedirectStandardError "$logs\api.err.log"
  Write-Host "Dashboard API starting on port $($ports.Dashboard)..."
}

# --- wait until Keycloak answers; a Keycloak that hangs is restarted once ---
Write-Host 'Waiting for Keycloak...'
$restarted = $false
while ($true) {
  $since = if ($script:kcStarted) { $script:kcStarted } else { Get-Date }
  $deadline = $since.AddMinutes(3)
  if ($deadline -lt (Get-Date).AddSeconds(30)) { $deadline = (Get-Date).AddSeconds(30) }
  $ok = $false
  do {
    if (Test-HttpOk $kcReady) { $ok = $true; break }
    if (-not (Get-HomeHqProcesses $root 'keycloak') -and $script:kcStarted -and ((Get-Date) - $script:kcStarted).TotalSeconds -gt 15) { break }  # it exited
    Start-Sleep -Seconds 3
  } until ((Get-Date) -gt $deadline)
  if ($ok) { break }
  $procs = @(Get-HomeHqProcesses $root 'keycloak')
  if (-not $procs) {
    Exit-WithError 'Keycloak stopped right after starting.' 'Look at the last lines of .local\logs\keycloak.log and keycloak.err.log, or click Diagnose in the launcher.'
  }
  if ($restarted) { Exit-WithError 'Keycloak does not answer, even after a restart.' 'Restart the PC and start again; if it persists, click Diagnose in the launcher.' }
  Write-Host 'Keycloak hangs; restarting it once.'
  foreach ($p in $procs) { Stop-HomeHqProcess $p.Pid }
  Start-Keycloak
  $restarted = $true
}

# --- Keycloak client for Setup > Maintenance > Users: create or repair it when Keycloak refuses the secret ---
$tokenUrl = "$($cfg['KEYCLOAK_PUBLIC_URL'])/realms/home/protocol/openid-connect/token"
$form = @{ grant_type = 'client_credentials'; client_id = 'home-hq-users'; client_secret = $cfg['HOME_HQ_USERS_CLIENT_SECRET'] }
try { $null = Invoke-RestMethod $tokenUrl -Method Post -Body $form -TimeoutSec 10; $usersClient = $true } catch { $usersClient = $false }
$form = $null
if (-not $usersClient) {
  Write-Host 'Setting up the Keycloak client for user management in the dashboard...'
  & (Join-Path $root 'scripts\setup-users-client.ps1') -Server $cfg['KEYCLOAK_PUBLIC_URL']
  if ($LASTEXITCODE -ne 0) { Write-Host 'User management in the dashboard stays off; use scripts\create-admin.ps1 instead.' }
}

# --- wait until the API answers ---
Write-Host 'Waiting for the dashboard API...'
$deadline = (Get-Date).AddMinutes(1)
do {
  $ok = Test-HttpOk $apiHealth
  if (-not $ok) { Start-Sleep -Seconds 2 }
} until ($ok -or (Get-Date) -gt $deadline)
if (-not $ok) {
  if (-not (Get-PortOwner $ports.Dashboard $root)) {
    Exit-WithError 'the dashboard API stopped right after starting.' 'Look at the last lines of .local\logs\api.err.log, or click Diagnose in the launcher.'
  }
  Exit-WithError 'the dashboard API does not answer.' 'Look at .local\logs\api.err.log, or click Diagnose in the launcher.'
}

# Claude Code reads the hook token from the user environment (see scripts\install-claude-hooks.ps1). The hooks post to
# port 8088, so another copy on other ports (a test clone) never replaces the token of the copy they report to.
$userToken = [Environment]::GetEnvironmentVariable('HOME_HQ_HOOK_TOKEN', 'User')
if ($userToken -ne $cfg['HOME_HQ_HOOK_TOKEN']) {
  if (-not $userToken -or $ports.Dashboard -eq 8088) {
    [Environment]::SetEnvironmentVariable('HOME_HQ_HOOK_TOKEN', $cfg['HOME_HQ_HOOK_TOKEN'], 'User')
    Write-Host 'Saved HOME_HQ_HOOK_TOKEN as a user environment variable. Restart Claude Code (and open terminals) to pick it up.'
  } else {
    Write-Host "Left the HOME_HQ_HOOK_TOKEN user variable alone: Claude Code hooks report to port 8088, this copy runs on $($ports.Dashboard)."
  }
}
$userToken = $null

# A fresh install without an admin gets a one-time setup code for the welcome page.
$setupCode = New-HomeHqSetupCode $root $apiBase $node.Exe

Write-Host "`nReady: open $($cfg['DASHBOARD_URL'])  (logs in .local\logs)" -ForegroundColor Green
Set-HomeHqRunState $root 'running' "Started; dashboard at $($cfg['DASHBOARD_URL'])"
Complete-Run
# Shown only after the transcript (start.log) has stopped, so the code is never written to a log file.
if ($setupCode) { Write-HomeHqSetupCode $setupCode $cfg['DASHBOARD_URL'] }
if ($Open) {
  # Start-Process runs whatever it is given, so only hand it a web address.
  $url = $cfg['DASHBOARD_URL'] -as [Uri]
  # The code travels in the fragment, which the browser never sends to a server; the page removes it from the address.
  $target = if ($setupCode) { "$($url.AbsoluteUri.Split('#')[0])#setup-code=$setupCode" } else { $url.AbsoluteUri }
  Start-Process $target
  if ($setupCode) { Read-Host 'Press Enter to close this window' | Out-Null }
}
exit 0
