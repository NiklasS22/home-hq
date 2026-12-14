<#
.SYNOPSIS
  Connects Claude Code on this PC to the Home HQ dashboard (Agent HQ card).

.DESCRIPTION
  Adds "http" hooks to your user-level Claude Code settings
  (%USERPROFILE%\.claude\settings.json) that POST each hook event to Home HQ at
  http://localhost:8088/api/agent-events. Each request carries
  "Authorization: Bearer $HOME_HQ_HOOK_TOKEN"; Claude Code fills in the token from the
  HOME_HQ_HOOK_TOKEN environment variable at run time, so the token itself is never
  written into settings.json (start.ps1 generates it).

  Safe to run again: existing settings and hooks are kept, a timestamped backup is made
  before every change, and our entries (url containing /api/agent-events) are replaced,
  never duplicated.

  Note: SessionStart is not hooked because Claude Code only allows command hooks there;
  a session shows up on the dashboard with its first prompt.

.PARAMETER Url
  Where to send events. Default: http://localhost:8088/api/agent-events

.PARAMETER Uninstall
  Remove the Home HQ hooks again (everything else is left untouched).

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File scripts\install-claude-hooks.ps1
.EXAMPLE
  powershell -ExecutionPolicy Bypass -File scripts\install-claude-hooks.ps1 -Uninstall
#>
[CmdletBinding()]
param(
  [string]$Url = 'http://localhost:8088/api/agent-events',
  [switch]$Uninstall
)

$ErrorActionPreference = 'Stop'

$Marker = '/api/agent-events'
$Events = @(
  'UserPromptSubmit', 'PreToolUse', 'PostToolUse', 'PostToolUseFailure', 'Notification',
  'SubagentStart', 'SubagentStop', 'Stop', 'StopFailure', 'Interrupt', 'SessionEnd'
)
# Only tool events take a tool-name matcher; the others get no matcher (= all).
$ToolEvents = @('PreToolUse', 'PostToolUse', 'PostToolUseFailure')

$claudeDir = Join-Path $env:USERPROFILE '.claude'
$settingsPath = Join-Path $claudeDir 'settings.json'

# Windows PowerShell 5.1 serializes some arrays as {"value":[...],"Count":n} unless this
# type data is removed (only affects this PowerShell session).
if ($PSVersionTable.PSVersion.Major -lt 6) {
  Remove-TypeData -TypeName System.Array -ErrorAction SilentlyContinue
}

if (-not $Url.Contains($Marker)) {
  Write-Host "The -Url must contain '$Marker' (that is how this script recognises its own hooks)." -ForegroundColor Red
  exit 1
}

if (-not $Uninstall) {
  # Only check that the variable exists; never read it into a variable or print it.
  if ($null -eq [Environment]::GetEnvironmentVariable('HOME_HQ_HOOK_TOKEN', 'User')) {
    Write-Host 'HOME_HQ_HOOK_TOKEN is not set for your Windows user yet.' -ForegroundColor Yellow
    Write-Host 'Run .\start.ps1 first (it generates the token), then run this script again.' -ForegroundColor Yellow
    exit 1
  }
}

function Test-HomeHqHook($hook) {
  if ($null -eq $hook -or $null -eq $hook.PSObject) { return $false }
  $p = $hook.PSObject.Properties['url']
  if ($null -eq $p -or $null -eq $p.Value) { return $false }
  return ([string]$p.Value).Contains($Marker)
}

# ---------------------------------------------------------------- read settings
$settings = $null
$exists = Test-Path -LiteralPath $settingsPath
if ($exists) {
  $raw = [IO.File]::ReadAllText($settingsPath)
  if ($raw.Trim().Length -gt 0) {
    try {
      $settings = ConvertFrom-Json -InputObject $raw
    } catch {
      Write-Host "Could not parse $settingsPath as JSON. Fix or move it, then run again." -ForegroundColor Red
      exit 1
    }
    if ($null -eq $settings -or -not ($settings -is [System.Management.Automation.PSCustomObject])) {
      Write-Host "$settingsPath does not contain a JSON object. Fix or move it, then run again." -ForegroundColor Red
      exit 1
    }
  }
}
if ($Uninstall -and -not $exists) {
  Write-Host "No $settingsPath found: nothing to remove."
  exit 0
}
if ($null -eq $settings) { $settings = New-Object PSObject }

if ($null -eq $settings.PSObject.Properties['hooks'] -or $null -eq $settings.hooks) {
  $settings | Add-Member -NotePropertyName 'hooks' -NotePropertyValue (New-Object PSObject) -Force
}
$hooks = $settings.hooks

# ------------------------------------------------- remove our existing entries
$removed = 0
foreach ($prop in @($hooks.PSObject.Properties)) {
  $kept = @()
  foreach ($group in @($prop.Value)) {
    if ($null -eq $group) { continue }
    if ($null -eq $group.PSObject.Properties['hooks']) { $kept += $group; continue }
    $inner = @($group.hooks)
    $mine = @($inner | Where-Object { Test-HomeHqHook $_ })
    if ($mine.Count -eq 0) { $kept += $group; continue }
    $removed += $mine.Count
    $others = @($inner | Where-Object { -not (Test-HomeHqHook $_) })
    if ($others.Count -gt 0) {
      $group.hooks = $others
      $kept += $group
    }
  }
  if ($kept.Count -eq 0) {
    $hooks.PSObject.Properties.Remove($prop.Name)
  } else {
    $hooks.($prop.Name) = $kept
  }
}

# ------------------------------------------------------------ add our entries
$added = 0
if (-not $Uninstall) {
  foreach ($ev in $Events) {
    $hook = [pscustomobject][ordered]@{
      type           = 'http'
      url            = $Url
      timeout        = 3
      # Single quotes: Claude Code expands $HOME_HQ_HOOK_TOKEN itself when it sends the event.
      headers        = [pscustomobject][ordered]@{ Authorization = 'Bearer $HOME_HQ_HOOK_TOKEN' }
      allowedEnvVars = @('HOME_HQ_HOOK_TOKEN')
    }
    $group = [ordered]@{}
    if ($ToolEvents -contains $ev) { $group['matcher'] = '*' }
    $group['hooks'] = @($hook)
    $group = New-Object PSObject -Property $group

    if ($null -ne $hooks.PSObject.Properties[$ev]) {
      $hooks.$ev = @($hooks.$ev) + @($group)
    } else {
      $hooks | Add-Member -NotePropertyName $ev -NotePropertyValue @($group)
    }
    $added++
  }
}

if ($Uninstall -and $removed -eq 0) {
  Write-Host 'No Home HQ hooks found in your Claude Code settings: nothing to remove.'
  exit 0
}

# Drop an empty "hooks" object we may have left behind.
if (@($hooks.PSObject.Properties).Count -eq 0) {
  $settings.PSObject.Properties.Remove('hooks')
}

# ------------------------------------------------------------- backup + write
if ($exists) {
  $stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
  $backup = "$settingsPath.bak-$stamp"
  Copy-Item -LiteralPath $settingsPath -Destination $backup
  Write-Host "Backup: $backup"
} else {
  New-Item -ItemType Directory -Force -Path $claudeDir | Out-Null
}

$json = ConvertTo-Json -InputObject $settings -Depth 20
[IO.File]::WriteAllText($settingsPath, $json, (New-Object Text.UTF8Encoding $false))

if ($Uninstall) {
  Write-Host "Removed $removed Home HQ hook(s) from $settingsPath." -ForegroundColor Green
} else {
  if ($removed -gt 0) { Write-Host "Replaced $removed existing Home HQ hook(s)." }
  Write-Host "Added $added Home HQ hooks to $settingsPath :" -ForegroundColor Green
  Write-Host ('  ' + ($Events -join ', '))
  Write-Host "  -> $Url"
}
Write-Host ''
Write-Host 'Restart Claude Code (close all running sessions and open a new terminal) for this to take effect.' -ForegroundColor Yellow
