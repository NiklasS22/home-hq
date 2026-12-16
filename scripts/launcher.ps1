# Small click-to-run window for the Home HQ commands (start, stop, restart, update, setup scripts, open dashboard).
# Every command runs in its own visible PowerShell console, so you see the output and can type into scripts that
# ask for a username, password or token. From .env the launcher reads only the dashboard address and ports, never a secret.
#
#   powershell -WindowStyle Hidden -ExecutionPolicy Bypass -File .\scripts\launcher.ps1
#   powershell -ExecutionPolicy Bypass -File .\scripts\install-launcher.ps1      # adds a desktop shortcut
#
# Works in Windows PowerShell 5.1 and pwsh 7 (Windows). Uses only WinForms, which ships with Windows.
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms, System.Drawing, Microsoft.VisualBasic

$root = Split-Path $PSScriptRoot -Parent
. (Join-Path $PSScriptRoot 'common.ps1')
$cfg = Read-HomeHqEnv $root -Keys 'DASHBOARD_URL', 'KEYCLOAK_PUBLIC_URL', 'DASHBOARD_PORT', 'KEYCLOAK_PORT'
$ports = Get-HomeHqPorts $cfg
# Start-Process runs whatever it is given, so only a web address is used.
$dashboardUrl = "http://localhost:$($ports.Dashboard)"
$u = $cfg['DASHBOARD_URL'] -as [Uri]
if ($u -and $u.IsAbsoluteUri -and $u.Scheme -in 'http', 'https') { $dashboardUrl = $u.AbsoluteUri }
# The console host for commands: the one running the launcher (powershell.exe or pwsh.exe).
$psExe = (Get-Process -Id $PID).Path
if (-not $psExe) { $psExe = 'powershell.exe' }

function Quote([string]$s) { "'" + $s.Replace("'", "''") + "'" }

# Opens a new console in the repo folder that runs $Command and stays open afterwards (-NoExit).
function Start-Console([string]$Title, [string]$Command) {
  $full = "`$Host.UI.RawUI.WindowTitle = $(Quote "Home HQ - $Title"); Set-Location -LiteralPath $(Quote $root); $Command"
  # -EncodedCommand so paths with spaces or quotes survive the trip through the Windows command line.
  $encoded = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($full))
  Start-Process -FilePath $psExe -WorkingDirectory $root -ArgumentList @(
    '-NoExit', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', $encoded)
}

function Run-Script([string]$Title, [string]$RelPath, [string]$ExtraArgs = '') {
  $path = Join-Path $root $RelPath
  if (-not (Test-Path -LiteralPath $path)) {
    [Windows.Forms.MessageBox]::Show("Not found: $RelPath", 'Home HQ', 'OK', 'Warning') | Out-Null
    return
  }
  Start-Console $Title "& $(Quote $path) $ExtraArgs"
}

# .NET listener table instead of Get-NetTCPConnection: no WMI call, so the window doesn't stutter on refresh.
function Test-Port([int]$Port) {
  $listeners = [Net.NetworkInformation.IPGlobalProperties]::GetIPGlobalProperties().GetActiveTcpListeners()
  [bool]($listeners | Where-Object { $_.Port -eq $Port })
}

# --- window ---
[Windows.Forms.Application]::EnableVisualStyles()
$form = New-Object Windows.Forms.Form
$form.Text = 'Home HQ'
$form.FormBorderStyle = 'FixedSingle'
$form.MaximizeBox = $false
$form.StartPosition = 'CenterScreen'
$form.AutoSize = $true
$form.AutoSizeMode = 'GrowAndShrink'
$form.Font = New-Object Drawing.Font('Segoe UI', 9)
try { $form.Icon = [Drawing.Icon]::ExtractAssociatedIcon($psExe) } catch { }

$panel = New-Object Windows.Forms.FlowLayoutPanel
$panel.FlowDirection = 'TopDown'
$panel.WrapContents = $false
$panel.AutoSize = $true
$panel.AutoSizeMode = 'GrowAndShrink'
$panel.Padding = New-Object Windows.Forms.Padding(10)
$form.Controls.Add($panel)

$status = New-Object Windows.Forms.Label
$status.AutoSize = $true
$status.Margin = New-Object Windows.Forms.Padding(3, 0, 3, 8)
$panel.Controls.Add($status)

function Add-Header([string]$Text) {
  $l = New-Object Windows.Forms.Label
  $l.Text = $Text
  $l.AutoSize = $true
  $l.ForeColor = [Drawing.Color]::DimGray
  $l.Margin = New-Object Windows.Forms.Padding(3, 8, 3, 2)
  $panel.Controls.Add($l)
}

function Add-Button([string]$Text, [string]$Tip, [scriptblock]$OnClick) {
  $b = New-Object Windows.Forms.Button
  $b.Text = $Text
  $b.Width = 220
  $b.Height = 28
  $b.Add_Click($OnClick)
  $tips.SetToolTip($b, $Tip)
  $panel.Controls.Add($b)
}

$tips = New-Object Windows.Forms.ToolTip

Add-Header 'Run'
Add-Button 'Open dashboard' $dashboardUrl { Start-Process $dashboardUrl }
Add-Button 'Start' 'start.ps1 -Open: starts what is not running, then opens the dashboard' { Run-Script 'Start' 'start.ps1' '-Open' }
Add-Button 'Stop' 'stop.ps1' { Run-Script 'Stop' 'stop.ps1' }
Add-Button 'Restart' 'stop.ps1, then start.ps1' {
  Start-Console 'Restart' "& $(Quote (Join-Path $root 'stop.ps1')); Start-Sleep -Seconds 2; & $(Quote (Join-Path $root 'start.ps1'))"
}
Add-Button 'Pull and restart' 'scripts\update.ps1: git pull (clean main only), rebuild, restart the dashboard' {
  Run-Script 'Pull and restart' 'scripts\update.ps1'
}

Add-Button 'Diagnose' 'scripts\doctor.ps1: checks every part and says what is wrong and how to fix it' {
  Run-Script 'Diagnose' 'scripts\doctor.ps1'
}

Add-Header 'Setup'
Add-Button 'New setup code' 'scripts\doctor.ps1 -SetupCode: a new one-time code for the first-start page in the browser' {
  Run-Script 'New setup code' 'scripts\doctor.ps1' '-SetupCode'
}
Add-Button 'Create admin (console)' 'scripts\create-admin.ps1, optional: the first start creates the admin in the browser' {
  Run-Script 'Create admin' 'scripts\create-admin.ps1'
}
Add-Button 'Promote user to admin...' 'scripts\create-admin.ps1 -Username <name> -PromoteOnly' {
  $name = [Microsoft.VisualBasic.Interaction]::InputBox('Username of the existing account to make admin:', 'Home HQ', '')
  $name = $name.Trim()
  if (-not $name) { return }
  # Same rule as create-admin.ps1; keeps the name safe to put on a command line.
  if ($name -notmatch '^[a-zA-Z0-9._@-]{1,64}$') {
    [Windows.Forms.MessageBox]::Show('Use only letters, digits and . _ @ - in the username.', 'Home HQ', 'OK', 'Warning') | Out-Null
    return
  }
  Run-Script 'Promote to admin' 'scripts\create-admin.ps1' "-Username $(Quote $name) -PromoteOnly"
}
Add-Button 'Connect GitHub (console)' 'scripts\setup-github.ps1, optional: Setup > GitHub in the dashboard does the same' {
  Run-Script 'Connect GitHub' 'scripts\setup-github.ps1'
}
Add-Button 'Install Claude Code hooks' 'scripts\install-claude-hooks.ps1' {
  Run-Script 'Claude Code hooks' 'scripts\install-claude-hooks.ps1'
}

Add-Header 'Folders'
Add-Button 'Open logs folder' '.local\logs' {
  $logs = Join-Path $root '.local\logs'
  if (Test-Path -LiteralPath $logs) { Start-Process explorer.exe -ArgumentList ('"' + $logs + '"') }
  else { [Windows.Forms.MessageBox]::Show('No logs yet. Start Home HQ first.', 'Home HQ', 'OK', 'Information') | Out-Null }
}
Add-Button 'Open repo folder' $root { Start-Process explorer.exe -ArgumentList ('"' + $root + '"') }

# --- status line (Keycloak and dashboard ports), refreshed every 5 s while the window is open ---
function Update-Status {
  $kc = if (Test-Port $ports.Keycloak) { 'up' } else { 'down' }
  $web = if (Test-Port $ports.Dashboard) { 'up' } else { 'down' }
  $status.Text = if ($kc -eq 'down' -and $web -eq 'down') { 'Home HQ is not running: click Start' }
                 elseif ($kc -eq 'up' -and $web -eq 'up') { "Dashboard: $web    Keycloak: $kc" }
                 else { "Dashboard: $web    Keycloak: $kc    (click Diagnose)" }
  $status.ForeColor = if ($kc -eq 'up' -and $web -eq 'up') { [Drawing.Color]::SeaGreen }
                      elseif ($kc -eq 'down' -and $web -eq 'down') { [Drawing.Color]::Firebrick }
                      else { [Drawing.Color]::DarkOrange }
}
$timer = New-Object Windows.Forms.Timer
$timer.Interval = 5000
$timer.Add_Tick({ Update-Status })
$form.Add_Shown({ Update-Status; $timer.Start() })
$form.Add_FormClosed({ $timer.Stop(); $timer.Dispose() })

[void]$form.ShowDialog()
$form.Dispose()
