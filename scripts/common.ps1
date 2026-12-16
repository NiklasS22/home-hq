# Shared helpers, dot-sourced by start.ps1, stop.ps1 and scripts\doctor.ps1, update.ps1, launcher.ps1.
# Defines functions only. Nothing here prints a setting's value.
# Works in Windows PowerShell 5.1 and pwsh 7 (Windows).

$script:HomeHqTaskName = 'Home HQ start'   # scheduled task created by scripts\install-launcher.ps1

# Settings from .env as a hashtable (empty when there is no .env). -Keys limits it to the named settings.
function Read-HomeHqEnv([string]$Root, [string[]]$Keys) {
  $c = @{}
  $file = Join-Path $Root '.env'
  if (-not (Test-Path -LiteralPath $file)) { return $c }
  foreach ($line in [IO.File]::ReadAllLines($file)) {
    if ($line -match '^\s*([A-Z0-9_]+)=(.*)$') {
      if (-not $Keys -or $Keys -contains $Matches[1]) { $c[$Matches[1]] = $Matches[2].Trim() }
    }
  }
  $c
}

# True for an empty URL, localhost or a loopback IP.
function Test-LocalUrl([string]$Url) {
  if (-not $Url) { return $true }
  try { $h = ([Uri]$Url).Host.Trim('[', ']') } catch { return $true }
  if ($h -eq 'localhost') { return $true }
  $ip = $null
  ([Net.IPAddress]::TryParse($h, [ref]$ip)) -and [Net.IPAddress]::IsLoopback($ip)
}

# Ports Keycloak and the dashboard listen on: KEYCLOAK_PORT / DASHBOARD_PORT, else the port of a localhost
# KEYCLOAK_PUBLIC_URL / DASHBOARD_URL, else 8080 / 8088. Behind a proxy the public URL's port is the proxy's, not ours.
function Get-HomeHqPorts([hashtable]$Cfg) {
  function Pick([string]$Explicit, [string]$Url, [int]$Default) {
    $p = 0
    if ($Explicit -and [int]::TryParse($Explicit, [ref]$p) -and $p -gt 0 -and $p -lt 65536) { return $p }
    if ($Url -and (Test-LocalUrl $Url)) {
      try { $u = [Uri]$Url; if (-not $u.IsDefaultPort) { return $u.Port } } catch { }
    }
    $Default
  }
  [pscustomobject]@{
    Keycloak  = Pick $Cfg['KEYCLOAK_PORT'] $Cfg['KEYCLOAK_PUBLIC_URL'] 8080
    Dashboard = Pick $Cfg['DASHBOARD_PORT'] $Cfg['DASHBOARD_URL'] 8088
  }
}

# Interface to listen on: BIND_ADDRESS, else 127.0.0.1, or 0.0.0.0 when .env points the URLs at a LAN address.
function Get-BindAddress([hashtable]$Cfg) {
  if ($Cfg['BIND_ADDRESS']) { return $Cfg['BIND_ADDRESS'] }
  if ((Test-LocalUrl $Cfg['DASHBOARD_URL']) -and (Test-LocalUrl $Cfg['KEYCLOAK_PUBLIC_URL'])) { '127.0.0.1' } else { '0.0.0.0' }
}

# Base URL this PC reaches a local service at, for health checks.
function Get-LocalBaseUrl([string]$Bind, [int]$Port) {
  $h = if (-not $Bind -or $Bind -eq '0.0.0.0' -or $Bind -eq '::') { '127.0.0.1' } elseif ($Bind -match ':') { "[$Bind]" } else { $Bind }
  "http://${h}:$Port"
}

function Test-HttpOk([string]$Url, [int]$TimeoutSec = 3) {
  try { (Invoke-WebRequest $Url -UseBasicParsing -TimeoutSec $TimeoutSec).StatusCode -eq 200 } catch { $false }
}

# What a process is to this checkout: keycloak / api (ours), keycloak-elsewhere / api-elsewhere (Home HQ from
# another folder), api-legacy (an API started by an older start.ps1, with a relative path) or other.
function Get-HomeHqProcessKind($Proc, [string]$Root) {
  $cl = [string]$Proc.CommandLine
  $name = [string]$Proc.Name
  $has = { param($s) $cl.IndexOf($s, [StringComparison]::OrdinalIgnoreCase) -ge 0 }
  if ($name -eq 'java.exe' -and $cl -match '\\\.local\\keycloak-') {
    if (& $has (Join-Path $Root '.local\keycloak-')) { 'keycloak' } else { 'keycloak-elsewhere' }
  } elseif ($name -eq 'node.exe' -and $cl -match 'server[\\/]src[\\/]index\.js') {
    if (& $has (Join-Path $Root 'server\src\index.js')) { 'api' } else { 'api-elsewhere' }
  } elseif ($name -eq 'node.exe' -and $cl -match '(^|[\s"])src[\\/]index\.js') {
    'api-legacy'
  } else { 'other' }
}

# Folder of the Home HQ copy a *-elsewhere process belongs to (for messages), or ''.
function Get-HomeHqProcessRoot($Proc) {
  $cl = [string]$Proc.CommandLine
  if ($cl -match '([A-Za-z]:\\[^"*?<>|]*?)\\\.local\\keycloak-') { return $Matches[1] }
  if ($cl -match '([A-Za-z]:\\[^"*?<>|]*?)\\server\\src\\index\.js') { return $Matches[1] }
  ''
}

# Process listening on a TCP port: Pid, Name, Kind (see Get-HomeHqProcessKind), StartTime. $null when the port is free.
# The command line is used to recognise Home HQ but is never returned or printed (other programs may have secrets in it).
function Get-PortOwner([int]$Port, [string]$Root) {
  $conn = Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1
  if (-not $conn) { return $null }
  $procId = [int]$conn.OwningProcess
  $cim = Get-CimInstance Win32_Process -Filter "ProcessId = $procId" -ErrorAction SilentlyContinue
  $p = Get-Process -Id $procId -ErrorAction SilentlyContinue
  $name = if ($cim) { $cim.Name } elseif ($p) { "$($p.ProcessName).exe" } else { "PID $procId" }
  $kind = if ($cim) { Get-HomeHqProcessKind $cim $Root } else { 'other' }
  [pscustomobject]@{
    Pid = $procId; Name = $name; Kind = $kind
    Elsewhere = if ($cim -and $kind -like '*-elsewhere') { Get-HomeHqProcessRoot $cim } else { '' }
    StartTime = if ($p) { try { $p.StartTime } catch { $null } } else { $null }
  }
}

# This checkout's Keycloak (java) and API (node) processes, listening or not.
function Get-HomeHqProcesses([string]$Root, [string]$Kind) {
  Get-CimInstance Win32_Process -Filter "Name = 'java.exe' OR Name = 'node.exe'" -ErrorAction SilentlyContinue |
    Where-Object { (Get-HomeHqProcessKind $_ $Root) -eq $Kind } |
    ForEach-Object {
      $p = Get-Process -Id $_.ProcessId -ErrorAction SilentlyContinue
      [pscustomobject]@{ Pid = [int]$_.ProcessId; Name = $_.Name; StartTime = if ($p) { $p.StartTime } else { $null } }
    }
}

# One line describing who holds a port, e.g. "Skype.exe (PID 4321)".
function Format-PortOwner($Owner) { "$($Owner.Name) (PID $($Owner.Pid))" }

# --- Node.js ---

# Major Node version the repo needs (.nvmrc), e.g. 26.
function Get-RequiredNodeMajor([string]$Root) {
  $f = Join-Path $Root '.nvmrc'
  if ((Test-Path -LiteralPath $f) -and ((Get-Content -LiteralPath $f -TotalCount 1) -match '(\d+)')) { return [int]$Matches[1] }
  20
}

function Get-NodeVersion([string]$Exe) {
  try { $v = & $Exe --version 2>$null } catch { return $null }
  if ("$v" -match '^v?(\d+)\.(\d+)\.(\d+)') { return [version]"$($Matches[1]).$($Matches[2]).$($Matches[3])" }
  $null
}

# Node.js to use: the installed one when it is new enough, else the portable copy start.ps1 keeps in .local.
# Returns Exe, Dir, Version, Portable, Required, and Installed (the installed Node's version, if any), or Exe = $null.
function Find-HomeHqNode([string]$Root) {
  $required = Get-RequiredNodeMajor $Root
  $installed = $null
  $cmd = Get-Command node.exe -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
  $local = Join-Path $Root '.local'
  if ($cmd -and -not $cmd.Source.StartsWith($local, [StringComparison]::OrdinalIgnoreCase)) {
    $installed = Get-NodeVersion $cmd.Source
    if ($installed -and $installed.Major -ge $required) {
      return [pscustomobject]@{ Exe = $cmd.Source; Dir = Split-Path $cmd.Source; Version = $installed; Portable = $false; Required = $required; Installed = $installed }
    }
  }
  $portable = Get-ChildItem -LiteralPath $local -Directory -Filter "node-v$required.*-win-*" -ErrorAction SilentlyContinue |
    Where-Object { Test-Path -LiteralPath (Join-Path $_.FullName 'node.exe') } |
    Sort-Object { Get-NodeVersion (Join-Path $_.FullName 'node.exe') } -Descending | Select-Object -First 1
  if ($portable) {
    $exe = Join-Path $portable.FullName 'node.exe'
    return [pscustomobject]@{ Exe = $exe; Dir = $portable.FullName; Version = Get-NodeVersion $exe; Portable = $true; Required = $required; Installed = $installed }
  }
  [pscustomobject]@{ Exe = $null; Dir = $null; Version = $null; Portable = $false; Required = $required; Installed = $installed }
}

# Finds Node (see Find-HomeHqNode) and puts it first on PATH for this process and the programs it starts.
function Use-HomeHqNode([string]$Root) {
  $n = Find-HomeHqNode $Root
  if ($n.Exe -and $n.Portable -and -not ($env:PATH -split ';' -contains $n.Dir)) { $env:PATH = "$($n.Dir);$env:PATH" }
  $n
}

# --- dependencies and web build ---

function Get-DepsStampFile([string]$Root, [string]$Dir) { Join-Path $Root ".local\state\$Dir-deps.txt" }

# Hash of package-lock.json plus the Node major version: what node_modules was installed for.
function Get-DepsFingerprint([string]$Root, [string]$Dir, $Node) {
  $lock = Join-Path $Root "$Dir\package-lock.json"
  $h = if (Test-Path -LiteralPath $lock) { (Get-FileHash -LiteralPath $lock -Algorithm SHA256).Hash } else { 'no-lock' }
  "$h node$(if ($Node -and $Node.Version) { $Node.Version.Major })"
}

# 'ok', 'missing' or 'stale' for server\node_modules or web\node_modules.
function Get-DepsState([string]$Root, [string]$Dir, $Node) {
  $modules = Join-Path $Root "$Dir\node_modules"
  if (-not (Test-Path -LiteralPath $modules)) { return 'missing' }
  $stamp = Get-DepsStampFile $Root $Dir
  if (Test-Path -LiteralPath $stamp) {
    if ((Get-Content -LiteralPath $stamp -TotalCount 1) -eq (Get-DepsFingerprint $Root $Dir $Node)) { return 'ok' }
    return 'stale'
  }
  # Installed before stamps existed: npm's own record of the install must not be older than the lock file.
  $npmRecord = Join-Path $modules '.package-lock.json'
  $lock = Join-Path $Root "$Dir\package-lock.json"
  if (-not (Test-Path -LiteralPath $npmRecord)) { return 'stale' }
  if ((Test-Path -LiteralPath $lock) -and (Get-Item -LiteralPath $lock).LastWriteTimeUtc -gt (Get-Item -LiteralPath $npmRecord).LastWriteTimeUtc) { return 'stale' }
  'ok'
}

function Save-DepsStamp([string]$Root, [string]$Dir, $Node) {
  $stamp = Get-DepsStampFile $Root $Dir
  New-Item -ItemType Directory -Force (Split-Path $stamp) | Out-Null
  [IO.File]::WriteAllText($stamp, (Get-DepsFingerprint $Root $Dir $Node))
}

# 'ok', 'missing' or 'stale' (a source file of the web app is newer than web\dist).
function Get-WebBuildState([string]$Root) {
  $index = Join-Path $Root 'web\dist\index.html'
  if (-not (Test-Path -LiteralPath $index)) { return 'missing' }
  $built = (Get-Item -LiteralPath $index).LastWriteTimeUtc
  $web = Join-Path $Root 'web'
  # The build also imports ..\docs\guides.
  $sources = @(Get-ChildItem -LiteralPath $web -File -ErrorAction SilentlyContinue) +
    @(foreach ($d in (Join-Path $web 'src'), (Join-Path $web 'public'), (Join-Path $Root 'docs\guides')) {
      Get-ChildItem -LiteralPath $d -File -Recurse -ErrorAction SilentlyContinue
    })
  foreach ($f in $sources) { if ($f.LastWriteTimeUtc -gt $built) { return 'stale' } }
  'ok'
}

# --- run state (.local\logs\start-status.json, written by start.ps1 and stop.ps1, read by doctor.ps1) ---

function Set-HomeHqRunState([string]$Root, [string]$State, [string]$Message) {
  $logs = Join-Path $Root '.local\logs'
  New-Item -ItemType Directory -Force $logs | Out-Null
  $s = [ordered]@{ state = $State; message = $Message; at = (Get-Date).ToUniversalTime().ToString('o') }
  try { [IO.File]::WriteAllText((Join-Path $logs 'start-status.json'), ($s | ConvertTo-Json -Compress)) } catch { }
}

function Get-HomeHqRunState([string]$Root) {
  $f = Join-Path $Root '.local\logs\start-status.json'
  if (-not (Test-Path -LiteralPath $f)) { return $null }
  try {
    $s = [IO.File]::ReadAllText($f) | ConvertFrom-Json
    # pwsh 7 already turns ISO dates in JSON into DateTime; Windows PowerShell 5.1 leaves a string.
    $at = $s.at
    if ($at -isnot [datetime]) { $at = [datetime]::Parse($at, [Globalization.CultureInfo]::InvariantCulture, [Globalization.DateTimeStyles]::RoundtripKind) }
    $s | Add-Member -NotePropertyName When -NotePropertyValue $at.ToLocalTime() -PassThru
  } catch { $null }
}

# --- first run (no admin account yet) ---

# State of the first-run page from the running API: needed / done / unavailable, or $null when the API does not answer
# or predates it.
function Get-HomeHqFirstRun([string]$ApiBase) {
  try { Invoke-RestMethod "$ApiBase/api/setup/first-run" -TimeoutSec 15 } catch { $null }
}

# Issues a new one-time setup code (server\src\cli\setup-code.js; only its hash is stored) when the first-run page is
# open, and returns it; $null otherwise. Callers show it to the owner only: never in a transcript or log.
function New-HomeHqSetupCode([string]$Root, [string]$ApiBase, [string]$NodeExe) {
  $st = Get-HomeHqFirstRun $ApiBase
  if (-not $st -or $st.state -ne 'needed' -or -not $NodeExe) { return $null }
  $ErrorActionPreference = 'Continue'
  $env:DATA_DIR = Join-Path $Root 'server\data'
  $out = & $NodeExe (Join-Path $Root 'server\src\cli\setup-code.js') 2>$null
  if ($LASTEXITCODE -ne 0) { return $null }
  $code = "$out".Trim()
  if ($code -notmatch '^[0-9A-Z]{5}(-[0-9A-Z]{5}){3}$') { return $null }
  $code
}

# Prints a setup code in a box, with where to enter it.
function Write-HomeHqSetupCode([string]$Code, [string]$DashboardUrl) {
  Write-Host ''
  Write-Host '  +---------------------------------------------------------------+' -ForegroundColor Cyan
  Write-Host '  |  First start: create your admin account in the browser        |' -ForegroundColor Cyan
  Write-Host "  |  Open $($DashboardUrl.PadRight(56))|" -ForegroundColor Cyan
  Write-Host '  |  and enter this one-time setup code:                          |' -ForegroundColor Cyan
  Write-Host "  |      $($Code.PadRight(57))|" -ForegroundColor Yellow
  Write-Host '  +---------------------------------------------------------------+' -ForegroundColor Cyan
  Write-Host '  Lost it? "New setup code" in the Home HQ launcher makes a new one.' -ForegroundColor DarkGray
}
