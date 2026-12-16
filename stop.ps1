# Stops Home HQ started with start.ps1: this copy's Keycloak and dashboard API, also ones that hang while starting.
# A program of someone else on the Home HQ ports is named and left alone.
$ErrorActionPreference = 'Stop'
$root = $PSScriptRoot
. (Join-Path $root 'scripts\common.ps1')
$cfg = Read-HomeHqEnv $root -Keys 'DASHBOARD_URL', 'KEYCLOAK_PUBLIC_URL', 'DASHBOARD_PORT', 'KEYCLOAK_PORT'
$ports = Get-HomeHqPorts $cfg

$stopped = @()
foreach ($svc in @(@{ Name = 'Keycloak'; Port = $ports.Keycloak; Kinds = @('keycloak') },
                   @{ Name = 'dashboard'; Port = $ports.Dashboard; Kinds = @('api', 'api-legacy') })) {
  $owner = Get-PortOwner $svc.Port $root
  if (-not $owner) { continue }
  if ($svc.Kinds -contains $owner.Kind) {
    Stop-Process -Id $owner.Pid -Force -ErrorAction SilentlyContinue
    Write-Host "Stopped $($svc.Name) (PID $($owner.Pid))."
    $stopped += $owner.Pid
  } elseif ($owner.Kind -like '*-elsewhere') {
    Write-Host "Port $($svc.Port) is used by Home HQ from another folder ($($owner.Elsewhere)); left running. Use that folder's stop.ps1."
  } else {
    Write-Host "Port $($svc.Port) is used by $(Format-PortOwner $owner), not Home HQ; left running."
  }
}
foreach ($kind in 'keycloak', 'api') {
  foreach ($p in @(Get-HomeHqProcesses $root $kind)) {
    if ($stopped -contains $p.Pid) { continue }
    Stop-Process -Id $p.Pid -Force -ErrorAction SilentlyContinue
    Write-Host "Stopped a $kind process that was not listening (PID $($p.Pid))."
    $stopped += $p.Pid
  }
}

# Wait for the ports to close, so a start right after this one does not find them taken.
$deadline = (Get-Date).AddSeconds(15)
while ((Get-Date) -lt $deadline -and ($stopped | Where-Object { Get-Process -Id $_ -ErrorAction SilentlyContinue })) { Start-Sleep -Milliseconds 300 }

if ($stopped) {
  Set-HomeHqRunState $root 'stopped' 'Stopped with stop.ps1'
  Write-Host 'Home HQ is stopped. Start it again with "Start Home HQ" on the desktop, the launcher or start.ps1.'
} else {
  Write-Host 'Home HQ was not running.'
}
