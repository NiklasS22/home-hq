# Runs Home HQ on Windows without Docker:
#   Keycloak (portable Java 21, dev mode, file database) on http://localhost:8080
#   Dashboard (Node: API + built web app)              on http://localhost:8088
# Both listen on localhost only unless BIND_ADDRESS (or a LAN address in the URLs) in .env says otherwise.
# Everything it downloads goes into .local\ next to this script. Stop with .\stop.ps1
#   -Open  also opens the dashboard in the browser once Keycloak and the API answer ("Start Home HQ" desktop shortcut);
#          on failure the console waits for Enter so the error stays readable.
param([switch]$Rebuild, [switch]$Open)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$root = $PSScriptRoot
$local = Join-Path $root '.local'
$logs = Join-Path $local 'logs'
$kcVersion = '26.4.7'
New-Item -ItemType Directory -Force $local, $logs | Out-Null
if ($Open) { $Host.UI.RawUI.WindowTitle = 'Home HQ - Start' }

function Exit-WithError([string]$Message) {
  Write-Host "`n$Message" -ForegroundColor Red
  if ($Open) {
    Write-Host "Logs: $logs"
    Read-Host 'Press Enter to close' | Out-Null
  }
  exit 1
}
# Without -Open, errors keep PowerShell's default output (break rethrows).
trap {
  if (-not $Open) { break }
  Exit-WithError "Home HQ did not start: $($_.Exception.Message)"
}

function Test-Port($port) { [bool](Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue) }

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

# --- .env (created once with random passwords) ---
$envFile = Join-Path $root '.env'
if (-not (Test-Path $envFile)) {
  (Get-Content (Join-Path $root '.env.example')) `
    -replace '^KEYCLOAK_ADMIN_PASSWORD=.*', "KEYCLOAK_ADMIN_PASSWORD=$(New-Secret)" `
    -replace '^POSTGRES_PASSWORD=.*', "POSTGRES_PASSWORD=$(New-Secret)" | Set-Content $envFile
  Write-Host 'Created .env with random passwords (Keycloak admin login is in there).'
}
function Read-EnvFile {
  $c = @{}
  Get-Content $envFile | Where-Object { $_ -match '^\s*([A-Z_]+)=(.*)$' } | ForEach-Object { $c[$Matches[1]] = $Matches[2].Trim() }
  $c
}
$cfg = Read-EnvFile

# --- network interface for Keycloak and the dashboard ---
# BIND_ADDRESS from .env; otherwise localhost only, unless .env already points the URLs at a LAN address.
function Test-LocalUrl([string]$Url) {
  if (-not $Url) { return $true }
  try { $h = ([Uri]$Url).Host } catch { return $true }
  ($h -eq 'localhost') -or (([Net.IPAddress]::TryParse($h.Trim('[', ']'), [ref]$null)) -and [Net.IPAddress]::IsLoopback([Net.IPAddress]::Parse($h.Trim('[', ']'))))
}
$bind = $cfg['BIND_ADDRESS']
if (-not $bind) {
  if ((Test-LocalUrl $cfg['DASHBOARD_URL']) -and (Test-LocalUrl $cfg['KEYCLOAK_PUBLIC_URL'])) { $bind = '127.0.0.1' }
  else { $bind = '0.0.0.0' }
}

# --- token Claude Code hooks send to the dashboard (generated once, never printed) ---
if (-not $cfg['HOME_HQ_HOOK_TOKEN']) {
  Set-EnvValue $envFile 'HOME_HQ_HOOK_TOKEN' (New-Secret 40)
  $cfg = Read-EnvFile
  Write-Host 'Generated HOME_HQ_HOOK_TOKEN in .env.'
}
# Claude Code reads it from the user environment (see scripts\install-claude-hooks.ps1).
if ([Environment]::GetEnvironmentVariable('HOME_HQ_HOOK_TOKEN', 'User') -ne $cfg['HOME_HQ_HOOK_TOKEN']) {
  [Environment]::SetEnvironmentVariable('HOME_HQ_HOOK_TOKEN', $cfg['HOME_HQ_HOOK_TOKEN'], 'User')
  Write-Host 'Saved HOME_HQ_HOOK_TOKEN as a user environment variable. Restart Claude Code (and open terminals) to pick it up.'
}

# --- secret of the Keycloak client the dashboard manages user access with (generated once, never printed) ---
if (-not $cfg['HOME_HQ_USERS_CLIENT_SECRET']) {
  Set-EnvValue $envFile 'HOME_HQ_USERS_CLIENT_SECRET' (New-Secret 40)
  $cfg = Read-EnvFile
  Write-Host 'Generated HOME_HQ_USERS_CLIENT_SECRET in .env.'
}

# --- portable Java 21 ---
$jdk = Get-ChildItem $local -Directory -Filter 'jdk-21*' -ErrorAction SilentlyContinue | Select-Object -First 1
if (-not $jdk) {
  Write-Host 'Downloading Java 21 (Eclipse Temurin)...'
  $zip = Join-Path $local 'jdk.zip'
  Invoke-WebRequest 'https://api.adoptium.net/v3/binary/latest/21/ga/windows/x64/jdk/hotspot/normal/eclipse' -OutFile $zip
  Expand-Archive $zip $local -Force; Remove-Item $zip
  $jdk = Get-ChildItem $local -Directory -Filter 'jdk-21*' | Select-Object -First 1
}

# --- Keycloak ---
$kc = Join-Path $local "keycloak-$kcVersion"
if (-not (Test-Path $kc)) {
  Write-Host "Downloading Keycloak $kcVersion..."
  $zip = Join-Path $local 'keycloak.zip'
  Invoke-WebRequest "https://github.com/keycloak/keycloak/releases/download/$kcVersion/keycloak-$kcVersion.zip" -OutFile $zip
  Expand-Archive $zip $local -Force; Remove-Item $zip
}
New-Item -ItemType Directory -Force "$kc\data\import" | Out-Null
Copy-Item (Join-Path $root 'keycloak\realm-home.json') "$kc\data\import\" -Force

if (Test-Port 8080) {
  Write-Host 'Port 8080 already in use, assuming Keycloak is running.'
} else {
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
  Start-Process -FilePath "$kc\bin\kc.bat" -ArgumentList 'start-dev', '--http-port=8080', "--http-host=$bind", '--import-realm' `
    -WorkingDirectory $kc -WindowStyle Hidden `
    -RedirectStandardOutput "$logs\keycloak.log" -RedirectStandardError "$logs\keycloak.err.log"
  Write-Host 'Keycloak starting (first start takes up to a minute)...'
}

# --- dashboard (API + web) ---
foreach ($dir in 'server', 'web') {
  if (-not (Test-Path (Join-Path $root "$dir\node_modules"))) {
    Write-Host "Installing $dir dependencies..."
    Push-Location (Join-Path $root $dir); npm ci --no-audit --no-fund; Pop-Location
  }
}
if ($Rebuild -or -not (Test-Path (Join-Path $root 'web\dist\index.html'))) {
  Write-Host 'Building web app...'
  Push-Location (Join-Path $root 'web'); npm run build; Pop-Location
}

if (Test-Port 8088) {
  Write-Host 'Port 8088 already in use, assuming the dashboard is running.'
} else {
  $env:PORT = '8088'
  $env:HOST = $bind
  $env:STATIC_DIR = Join-Path $root 'web\dist'
  $env:WORKSPACE_DIR = (Resolve-Path (Join-Path $root $cfg['WORKSPACE_PATH'])).Path
  $env:DATA_DIR = Join-Path $root 'server\data'
  $env:KEYCLOAK_PUBLIC_URL = $cfg['KEYCLOAK_PUBLIC_URL']
  $env:KEYCLOAK_INTERNAL_URL = $cfg['KEYCLOAK_PUBLIC_URL']
  # Taken only from .env (an empty value removes the variable, so a GITHUB_TOKEN from your own shell is not used).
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
  Start-Process -FilePath 'node' -ArgumentList 'src/index.js' -WorkingDirectory (Join-Path $root 'server') `
    -WindowStyle Hidden -RedirectStandardOutput "$logs\api.log" -RedirectStandardError "$logs\api.err.log"
}

# --- wait until Keycloak answers ---
Write-Host 'Waiting for Keycloak...'
$deadline = (Get-Date).AddMinutes(3)
do {
  Start-Sleep -Seconds 3
  try { $ok = (Invoke-WebRequest "$($cfg['KEYCLOAK_PUBLIC_URL'])/realms/home" -UseBasicParsing -TimeoutSec 3).StatusCode -eq 200 } catch { $ok = $false }
} until ($ok -or (Get-Date) -gt $deadline)

if (-not $ok) { Exit-WithError 'Keycloak did not come up in time, see .local\logs\keycloak.log' }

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
  try { $ok = (Invoke-WebRequest "$($cfg['DASHBOARD_URL'])/api/health" -UseBasicParsing -TimeoutSec 3).StatusCode -eq 200 } catch { $ok = $false }
  if (-not $ok) { Start-Sleep -Seconds 2 }
} until ($ok -or (Get-Date) -gt $deadline)
if (-not $ok) { Exit-WithError 'The dashboard API did not come up in time, see .local\logs\api.err.log' }

Write-Host "`nReady: open $($cfg['DASHBOARD_URL'])  (logs in .local\logs)"
if ($Open) {
  # Start-Process runs whatever it is given, so only hand it a web address.
  $url = $cfg['DASHBOARD_URL'] -as [Uri]
  if (-not $url -or $url.Scheme -notin 'http', 'https') { Exit-WithError "DASHBOARD_URL in .env is not an http(s) address." }
  Start-Process $url.AbsoluteUri
}
