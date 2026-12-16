# Adds a "Home HQ" shortcut for scripts\launcher.ps1 to the desktop and the Start menu, a "Start Home HQ" desktop
# shortcut (start.ps1 -Open: starts Home HQ if needed and opens the dashboard), and optionally starts
# Home HQ (start.ps1, hidden) when you log on to Windows, so the launcher is rarely needed.
#   powershell -ExecutionPolicy Bypass -File .\scripts\install-launcher.ps1                    # asks about logon start
#   powershell -ExecutionPolicy Bypass -File .\scripts\install-launcher.ps1 -StartAtLogon      # shortcuts + logon start
#   powershell -ExecutionPolicy Bypass -File .\scripts\install-launcher.ps1 -NoStartAtLogon    # shortcuts, logon start off
#   powershell -ExecutionPolicy Bypass -File .\scripts\install-launcher.ps1 -Uninstall         # removes all of it
# Safe to run again (the shortcuts and the task are overwritten). Pin it to the taskbar from the Start menu if you like.
# Logon start is a scheduled task for your own account only ("Home HQ start"), which needs no admin rights.
param([switch]$Uninstall, [switch]$StartAtLogon, [switch]$NoStartAtLogon)
$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent
$launcher = Join-Path $PSScriptRoot 'launcher.ps1'
$psExe = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
$taskName = 'Home HQ start'   # also read by the dashboard (Setup > Maintenance)

$targets = @(
  (Join-Path ([Environment]::GetFolderPath('Desktop')) 'Home HQ.lnk'),
  (Join-Path ([Environment]::GetFolderPath('Programs')) 'Home HQ.lnk')
)
$startTarget = Join-Path ([Environment]::GetFolderPath('Desktop')) 'Start Home HQ.lnk'

function Remove-LogonTask {
  if (Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue) {
    Unregister-ScheduledTask -TaskName $taskName -Confirm:$false
    Write-Host "Removed scheduled task '$taskName'."
  }
}

function Install-LogonTask {
  $user = [Security.Principal.WindowsIdentity]::GetCurrent().Name
  $action = New-ScheduledTaskAction -Execute $psExe -WorkingDirectory $root `
    -Argument "-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$(Join-Path $root 'start.ps1')`""
  # Only your own logon; the delay lets the network come up first.
  $trigger = New-ScheduledTaskTrigger -AtLogOn -User $user
  $trigger.Delay = 'PT30S'
  # Interactive + Limited: runs as you, only while you are logged on, without elevation and without a stored password.
  $principal = New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Limited
  $settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable `
    -ExecutionTimeLimit (New-TimeSpan -Minutes 15) -MultipleInstances IgnoreNew
  $task = New-ScheduledTask -Action $action -Trigger $trigger -Principal $principal -Settings $settings `
    -Description 'Starts Home HQ (Keycloak and the dashboard) when you log on. Remove with scripts\install-launcher.ps1 -NoStartAtLogon.'
  try {
    Register-ScheduledTask -TaskName $taskName -InputObject $task -Force | Out-Null
    Write-Host "Home HQ now starts when you log on (scheduled task '$taskName')."
  } catch {
    Write-Host "Could not create the scheduled task: $($_.Exception.Message)"
    Write-Host 'Home HQ will not start at logon; use the launcher or start.ps1 instead.'
  }
}

if ($Uninstall) {
  foreach ($t in $targets + $startTarget) {
    if (Test-Path -LiteralPath $t) { Remove-Item -LiteralPath $t; Write-Host "Removed $t" }
  }
  Remove-LogonTask
  exit 0
}

$shell = New-Object -ComObject WScript.Shell
foreach ($t in $targets) {
  $lnk = $shell.CreateShortcut($t)
  $lnk.TargetPath = $psExe
  # -WindowStyle Hidden hides the launcher's own console; the commands it runs open their own visible consoles.
  $lnk.Arguments = "-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$launcher`""
  $lnk.WorkingDirectory = $root
  $lnk.IconLocation = "$psExe,0"
  $lnk.Description = 'Start, stop and set up Home HQ'
  $lnk.Save()
  Write-Host "Created $t"
}

# Visible console: shows progress, closes on success and stays open with the error on failure.
$lnk = $shell.CreateShortcut($startTarget)
$lnk.TargetPath = $psExe
$lnk.Arguments = "-NoProfile -ExecutionPolicy Bypass -File `"$(Join-Path $root 'start.ps1')`" -Open"
$lnk.WorkingDirectory = $root
$lnk.IconLocation = "$psExe,0"
$lnk.Description = 'Start Home HQ and open the dashboard'
$lnk.Save()
Write-Host "Created $startTarget"

if (-not $StartAtLogon -and -not $NoStartAtLogon) {
  $answer = Read-Host 'Start Home HQ automatically when you log on to Windows? [y/N]'
  $StartAtLogon = $answer.Trim() -match '^(y|yes|j|ja)$'
}
if ($StartAtLogon) { Install-LogonTask } else { Remove-LogonTask }

Write-Host "`nDouble-click 'Start Home HQ' on the desktop to start Home HQ and open the dashboard,"
Write-Host "or 'Home HQ' (desktop or Start menu) for the launcher with all commands."
