# Optional: Setup > Router in the app does the same with live checks and needs no script. This script is the
# terminal alternative and writes to .env, which then wins over the app's settings.
# Connects Home HQ to the router without its web UI login: SNMP v2c read-only for traffic and uptime, remote
# syslog for the router log. Writes ROUTER_* settings to .env, adds a Windows Firewall rule for the syslog port
# and prints the steps for the TP-Link router UI (German). Community strings are never printed.
#   powershell -ExecutionPolicy Bypass -File .\scripts\setup-router.ps1
# -FirewallOnly is used by the script itself to add the firewall rule in an elevated window.
param(
  [string]$RouterIp,
  [int]$SyslogPort = 0,
  [switch]$FirewallOnly
)
$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent
$envFile = Join-Path $root '.env'
$ruleName = 'Home HQ router syslog'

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

function Set-EnvValue([string]$File, [string]$Key, [string]$Value) {
  $out = New-Object System.Collections.Generic.List[string]
  $found = $false
  foreach ($line in [IO.File]::ReadAllLines($File)) {
    if ($line -match "^\s*#?\s*$Key=") {
      # Replaces the active line or the commented placeholder from .env.example.
      if (-not $found) { $out.Add("$Key=$Value") }
      $found = $true
    } else { $out.Add($line) }
  }
  if (-not $found) { $out.Add("$Key=$Value") }
  [IO.File]::WriteAllLines($File, $out.ToArray())  # UTF-8 without BOM
}

function Get-EnvValue([string]$File, [string]$Key) {
  foreach ($line in [IO.File]::ReadAllLines($File)) {
    if ($line -match "^\s*$Key=(.*)$") { return $Matches[1].Trim() }
  }
  return ''
}

function Test-Admin {
  ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
}

function Read-YesNo([string]$Question, [bool]$Default = $true) {
  $hint = if ($Default) { '[Y/n]' } else { '[y/N]' }
  $a = (Read-Host "$Question $hint").Trim().ToLower()
  if (-not $a) { return $Default }
  return $a.StartsWith('y') -or $a.StartsWith('j')
}

function Add-SyslogFirewallRule([string]$Ip, [int]$Port) {
  Get-NetFirewallRule -DisplayName $ruleName -ErrorAction SilentlyContinue | Remove-NetFirewallRule
  # All profiles: the PC's network may be set to "Public", which would otherwise not match.
  New-NetFirewallRule -DisplayName $ruleName -Description 'Lets the router send its log to Home HQ (UDP, from the router only).' `
    -Direction Inbound -Action Allow -Protocol UDP -LocalPort $Port -RemoteAddress $Ip -Profile Any | Out-Null
  Write-Host "Firewall rule '$ruleName' added: UDP $Port inbound, only from $Ip."
  # Block rules win over allow rules; Windows creates one for node.exe when its first "allow access" prompt was cancelled.
  $blocks = Get-NetFirewallRule -Direction Inbound -Action Block -Enabled True -ErrorAction SilentlyContinue |
    Where-Object { ($_ | Get-NetFirewallApplicationFilter).Program -like '*node.exe' }
  if ($blocks) {
    Write-Host ''
    Write-Host 'Warning: these firewall rules block node.exe and override the new rule:' -ForegroundColor Yellow
    $blocks | ForEach-Object { Write-Host "  - $($_.DisplayName)" }
    Write-Host '  Disable or delete them in "Windows Defender Firewall with Advanced Security" (wf.msc) > Inbound Rules.'
  }
}

if ($FirewallOnly) {
  if (-not (Test-Admin)) { Write-Host 'The firewall rule needs administrator rights.'; exit 1 }
  Add-SyslogFirewallRule $RouterIp $SyslogPort
  Read-Host 'Press Enter to close this window'
  exit 0
}

# --- .env ---
if (-not (Test-Path $envFile)) {
  # Same as start.ps1's first run, so the Keycloak/DB passwords are random, not the example values.
  (Get-Content (Join-Path $root '.env.example')) `
    -replace '^KEYCLOAK_ADMIN_PASSWORD=.*', "KEYCLOAK_ADMIN_PASSWORD=$(New-Secret)" `
    -replace '^POSTGRES_PASSWORD=.*', "POSTGRES_PASSWORD=$(New-Secret)" | Set-Content $envFile
  Write-Host 'Created .env from .env.example with random passwords.'
}

# --- router address ---
$savedIp = Get-EnvValue $envFile 'ROUTER_IP'
if (-not $savedIp) { $savedIp = '192.168.1.1' }
if (-not $RouterIp) {
  $RouterIp = (Read-Host "Router IP address [$savedIp]").Trim()
  if (-not $RouterIp) { $RouterIp = $savedIp }
}
$parsed = $null
if (-not [Net.IPAddress]::TryParse($RouterIp, [ref]$parsed) -or $parsed.AddressFamily -ne 'InterNetwork') {
  Write-Host "Not an IPv4 address: $RouterIp"; exit 1
}
Set-EnvValue $envFile 'ROUTER_IP' $RouterIp

# --- this PC's address in the router's network ---
function ConvertTo-UInt32([string]$Ip) {
  $b = ([Net.IPAddress]::Parse($Ip)).GetAddressBytes()
  [uint32]$b[0] * 16777216 + [uint32]$b[1] * 65536 + [uint32]$b[2] * 256 + [uint32]$b[3]
}
$pcIp = $null; $pcMac = $null; $pcAdapter = $null
$routerInt = ConvertTo-UInt32 $RouterIp
foreach ($a in Get-NetIPAddress -AddressFamily IPv4 -ErrorAction SilentlyContinue) {
  if ($a.IPAddress -like '127.*' -or $a.PrefixLength -lt 8 -or $a.PrefixLength -gt 30) { continue }
  $size = [math]::Pow(2, 32 - $a.PrefixLength)
  if ([math]::Floor((ConvertTo-UInt32 $a.IPAddress) / $size) -eq [math]::Floor($routerInt / $size)) {
    $pcIp = $a.IPAddress
    $pcAdapter = Get-NetAdapter -InterfaceIndex $a.InterfaceIndex -ErrorAction SilentlyContinue
    if ($pcAdapter) { $pcMac = $pcAdapter.MacAddress }
    break
  }
}
if (-not $pcIp) {
  Write-Host "This PC has no address in the router's network ($RouterIp). Connect it to the router's LAN and run the script again."
  exit 1
}
Write-Host "This PC: $pcIp$(if ($pcAdapter) { " ($($pcAdapter.Name))" })"

# --- syslog port ---
if (-not $SyslogPort) {
  $saved = Get-EnvValue $envFile 'ROUTER_SYSLOG_PORT'
  $SyslogPort = if ($saved) { [int]$saved } else { 514 }
}
if ($SyslogPort -lt 1 -or $SyslogPort -gt 65535) { Write-Host "Invalid port: $SyslogPort"; exit 1 }
$inUse = Get-NetUDPEndpoint -LocalPort $SyslogPort -ErrorAction SilentlyContinue |
  Where-Object { (Get-Process -Id $_.OwningProcess -ErrorAction SilentlyContinue).ProcessName -ne 'node' }
if ($inUse) {
  Write-Host "UDP port $SyslogPort is used by another program ($((Get-Process -Id $inUse[0].OwningProcess).ProcessName))." -ForegroundColor Yellow
  Write-Host 'Run the script again with -SyslogPort 5514 if the router lets you choose the port.'
}
Set-EnvValue $envFile 'ROUTER_SYSLOG_PORT' $SyslogPort

# --- SNMP read-only community ---
$community = Get-EnvValue $envFile 'ROUTER_SNMP_COMMUNITY'
$newCommunity = $true
if ($community) { $newCommunity = Read-YesNo 'An SNMP community is already saved. Generate a new one?' $false }
if ($newCommunity) {
  $community = New-Secret 24
  Set-EnvValue $envFile 'ROUTER_SNMP_COMMUNITY' $community
  Write-Host 'Generated a random SNMP read-only community and saved it in .env (ROUTER_SNMP_COMMUNITY).'
}
Write-Host 'Saved ROUTER_IP and ROUTER_SYSLOG_PORT in .env.'

# --- firewall ---
Write-Host ''
if (Test-Admin) {
  Add-SyslogFirewallRule $RouterIp $SyslogPort
} else {
  Write-Host 'The firewall rule for the router log needs administrator rights (this window does not have them).'
  if (Read-YesNo 'Open an administrator window that adds only this rule?') {
    $exe = (Get-Process -Id $PID).Path
    $argList = @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', "`"$PSCommandPath`"", '-FirewallOnly', '-RouterIp', $RouterIp, '-SyslogPort', $SyslogPort)
    try {
      Start-Process -FilePath $exe -Verb RunAs -ArgumentList $argList -Wait
    } catch {
      Write-Host 'Cancelled. Add the rule later from an administrator PowerShell:'
      Write-Host "  .\scripts\setup-router.ps1 -FirewallOnly -RouterIp $RouterIp -SyslogPort $SyslogPort"
    }
  } else {
    Write-Host 'Add it later from an administrator PowerShell:'
    Write-Host "  .\scripts\setup-router.ps1 -FirewallOnly -RouterIp $RouterIp -SyslogPort $SyslogPort"
  }
}

# --- router UI steps ---
function Copy-Once([string]$Value, [string]$What) {
  if (Read-YesNo "Copy the $What to the clipboard now?") {
    Set-Clipboard -Value $Value
    Read-Host "Paste it into the router UI, then press Enter here to clear the clipboard"
    Set-Clipboard -Value ' '
    Write-Host '  Clipboard cleared.'
  } else {
    Write-Host "  The $What is in .env; open it to copy the value."
  }
}

Write-Host ''
Write-Host "Now open the router UI (http://$RouterIp) and log in. Menu names are those of the German TP-Link UI." -ForegroundColor Cyan
Write-Host ''
Write-Host '1) Erweitert > Systemtools > SNMP-Einstellungen' -ForegroundColor Cyan
Write-Host '   - SNMP-Agent: einschalten'
Write-Host '   - SNMP-Agent fuer WAN: aus (never answer SNMP from the internet)'
Write-Host '   - Read-Only-Community: paste the community from .env (see below)'
Write-Host '   - Write-Community: replace the default ("private") with a different random value; Home HQ never writes'
Write-Host '   - Systemname / -beschreibung / -standort / -kontakt: optional'
Write-Host '   - Trap-Manager-IP-Adresse: leave empty (Home HQ does not use traps)'
Write-Host '   - Speichern'
Copy-Once $community 'read-only community (ROUTER_SNMP_COMMUNITY)'
if (Read-YesNo 'Copy a random write community (not saved anywhere) to the clipboard?') {
  Set-Clipboard -Value (New-Secret 24)
  Read-Host 'Paste it into "Write-Community", then press Enter here to clear the clipboard'
  Set-Clipboard -Value ' '
  Write-Host '  Clipboard cleared.'
}
Write-Host ''
Write-Host '2) Erweitert > Systemtools > Systemprotokoll > Protokolleinstellungen' -ForegroundColor Cyan
Write-Host '   - turn on sending the log to a remote/syslog server (label may read "Remote speichern" or similar)'
Write-Host "   - Server-IP: $pcIp"
Write-Host "   - Server-Port: $SyslogPort (if the dialog has no port field, the router uses 514)"
Write-Host '   - Ebene / level: Information. "Debug" sends a PPP keep-alive line every 10 seconds.'
Write-Host '   - Speichern'
Write-Host ''
Write-Host '3) Recommended: give this PC a fixed address, so the router keeps sending the log to the right place.' -ForegroundColor Cyan
Write-Host '   Erweitert > Netz > DHCP-Server (or LAN-Einstellungen) > Adressreservierung > Hinzufuegen'
if ($pcMac) { Write-Host "   - MAC-Adresse: $pcMac" }
Write-Host "   - Reservierte IP-Adresse: $pcIp"
Write-Host ''
Write-Host 'Then restart Home HQ:  .\stop.ps1  then  .\start.ps1'
Write-Host 'Monitoring > Router shows traffic after two polls (about a minute) and log lines as soon as the router sends them.'
