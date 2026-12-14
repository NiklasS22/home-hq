# Adds a "Home HQ" shortcut for scripts\launcher.ps1 to the desktop and the Start menu.
#   powershell -ExecutionPolicy Bypass -File .\scripts\install-launcher.ps1
#   powershell -ExecutionPolicy Bypass -File .\scripts\install-launcher.ps1 -Uninstall
# Safe to run again (the shortcuts are overwritten). Pin it to the taskbar from the Start menu if you like.
param([switch]$Uninstall)
$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent
$launcher = Join-Path $PSScriptRoot 'launcher.ps1'
$psExe = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'

$targets = @(
  (Join-Path ([Environment]::GetFolderPath('Desktop')) 'Home HQ.lnk'),
  (Join-Path ([Environment]::GetFolderPath('Programs')) 'Home HQ.lnk')
)

if ($Uninstall) {
  foreach ($t in $targets) {
    if (Test-Path -LiteralPath $t) { Remove-Item -LiteralPath $t; Write-Host "Removed $t" }
  }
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
Write-Host "`nDouble-click 'Home HQ' on the desktop (or find it in the Start menu)."
